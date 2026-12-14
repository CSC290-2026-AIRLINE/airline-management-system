import { Inject, Injectable } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { AuditService, type AuditActor } from '@backend/modules/admin-console/audit/audit.service'
import { ExpenseService } from '@backend/modules/pricing/finance/expense/expense.service'
import { AUDIT_SOURCE_FEATURE } from './common/baggage.constants'
import { bangkokDate } from './common/bangkok-date.util'
import { FOUND_BAG_ERROR_CODES, FoundBagError } from './common/found-bag.errors'
import { FOUND_BAG_CLOCK, type FoundBagClock } from './common/found-bag.ports'
import { BAG_COST_KINDS, MAX_COST_AMOUNT, type BagCost, type BagCostKind, type BagCostSummary } from './common/lost-report.types'
import { UUID_PATTERN, prismaErrorCode } from './common/patterns'

const KIND_LABELS: Record<BagCostKind, string> = {
  forwarding: 'Forwarding',
  delivery: 'Delivery',
  storage: 'Storage',
  other: 'Other',
}

/** audit_log.entity_type of a recovery cost. */
export const BAG_COST_ENTITY = 'bag_cost'

export interface AddBagCostInput {
  staffId: string
  /** Who is signed in, for the audit row. */
  actor: AuditActor
  reportId: string
  kind: BagCostKind
  amount: number
  note?: string | null
}

interface CostRow {
  id: string
  report_id: string
  expense_id: string
  kind: string
  created_at: Date
  expense: { amount: { toString(): string }; description: string; incurred_on: Date; created_by: string }
}

const COST_SELECT = {
  id: true,
  report_id: true,
  expense_id: true,
  kind: true,
  created_at: true,
  expense: { select: { amount: true, description: true, incurred_on: true, created_by: true } },
} as const

function toCents(amount: { toString(): string }): number {
  return Math.round(Number(amount.toString()) * 100)
}

function formatCents(cents: number): string {
  return (cents / 100).toFixed(2)
}

function toBagCost(row: CostRow): BagCost {
  return {
    id: row.id,
    reportId: row.report_id,
    expenseId: row.expense_id,
    kind: row.kind as BagCostKind,
    amount: formatCents(toCents(row.expense.amount)),
    description: row.expense.description,
    incurredOn: row.expense.incurred_on.toISOString().slice(0, 10),
    createdBy: row.expense.created_by,
    createdAt: row.created_at,
  }
}

function reportNotFound(): FoundBagError {
  return new FoundBagError(FOUND_BAG_ERROR_CODES.REPORT_NOT_FOUND, 'Lost bag report not found')
}

function invalid(message: string): FoundBagError {
  return new FoundBagError(FOUND_BAG_ERROR_CODES.INVALID_COST, message)
}

/**
 * Recovery and delivery costs of a lost bag case. Each cost is a Feature 4 expense (category 'other') tied to the case by
 * a bag_cost row, so finance counts it and the amount is stored only once. Feature 4's ExpenseService writes the expense
 * (and its own audit row) inside this service's transaction, so the cost and its expense are saved together. Removing a
 * cost soft-deletes its expense.
 */
@Injectable()
export class BagCostService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    @Inject(FOUND_BAG_CLOCK) private readonly clock: FoundBagClock,
    private readonly expenses: ExpenseService,
  ) {}

  async add(input: AddBagCostInput): Promise<BagCost> {
    const staffId = input.staffId?.trim()
    const note = input.note?.trim() || null

    // Feature 4 records the expense as the signed-in user's staff member.
    if (!staffId || !UUID_PATTERN.test(staffId) || !input.actor.id) {
      throw invalid('Recording staff member is required')
    }
    const userId = input.actor.id

    if (!BAG_COST_KINDS.some((kind) => kind === input.kind)) {
      throw invalid('Invalid cost kind')
    }

    // Whole cents only, so the amount is stored exactly as entered. Comparing with the 2-decimal rounding stays exact up to
    // MAX_COST_AMOUNT, where a fixed tolerance on amount * 100 does not.
    if (
      !Number.isFinite(input.amount) ||
      input.amount < 0.01 ||
      Number(input.amount.toFixed(2)) !== input.amount ||
      input.amount > MAX_COST_AMOUNT
    ) {
      throw invalid('Amount must be more than 0 with at most 2 decimal places')
    }

    const cents = Math.round(input.amount * 100)

    const report = await this.findReport(input.reportId)

    if (report.status === 'cancelled') {
      throw new FoundBagError(FOUND_BAG_ERROR_CODES.INVALID_STATUS, 'A cancelled case cannot have costs')
    }

    // incurred_on decides the finance month, so it follows the simulation clock like other business dates. It is the
    // Bangkok day: before 07:00 Bangkok time the UTC date is still the previous day.
    const incurredOn = bangkokDate(this.clock.now())
    const description = `${KIND_LABELS[input.kind]} cost for lost bag case ${report.case_number}${note ? `: ${note}` : ''}`

    try {
      const row = await this.db.$transaction(async (tx) => {
        const expense = await this.expenses.create(
          { category: 'other', description, amount: cents / 100, incurred_on: incurredOn },
          userId,
          tx,
        )

        const cost = await tx.bag_cost.create({
          data: { report_id: report.id, expense_id: expense.id, kind: input.kind },
          select: COST_SELECT,
        })

        await this.audit.write(
          {
            actor: input.actor,
            sourceFeature: AUDIT_SOURCE_FEATURE,
            action: 'create',
            entityType: BAG_COST_ENTITY,
            entityId: cost.id,
            summary: `${KIND_LABELS[input.kind]} cost of ${formatCents(cents)} added to lost bag case ${report.case_number}`,
            after: { reportId: report.id, expenseId: expense.id, kind: input.kind, amount: formatCents(cents), staffId },
          },
          tx,
        )

        return cost
      })

      return toBagCost(row)
    } catch (e) {
      if (prismaErrorCode(e) === 'P2003') {
        throw invalid('Unknown staff member')
      }

      throw e
    }
  }

  /** The case's costs that are not removed, oldest first, with their total. */
  async list(reportId: string): Promise<BagCostSummary> {
    const report = await this.findReport(reportId)

    const rows = await this.db.bag_cost.findMany({
      where: { report_id: report.id, expense: { deleted_at: null } },
      select: COST_SELECT,
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    })

    const costs = rows.map(toBagCost)
    const total = rows.reduce((sum, row) => sum + toCents(row.expense.amount), 0)

    return { reportId: report.id, caseNumber: report.case_number, total: formatCents(total), costs }
  }

  /**
   * A cost entered by mistake. Its expense is soft-deleted, so finance stops counting it and the row stays; who removed it
   * is written to audit_log in the same transaction.
   */
  async remove(reportId: string, costId: string, actor: AuditActor): Promise<void> {
    const cost =
      UUID_PATTERN.test(reportId) && UUID_PATTERN.test(costId)
        ? await this.db.bag_cost.findFirst({
            where: { id: costId, report_id: reportId, expense: { deleted_at: null } },
            select: {
              id: true,
              expense_id: true,
              kind: true,
              expense: { select: { amount: true } },
              lost_bag_report: { select: { case_number: true } },
            },
          })
        : null

    if (!cost) {
      throw new FoundBagError(FOUND_BAG_ERROR_CODES.COST_NOT_FOUND, 'Cost not found')
    }

    const now = new Date()
    const amount = formatCents(toCents(cost.expense.amount))

    await this.db.$transaction(async (tx) => {
      // Only a cost still counted is removed, so two desks removing it at once write one audit row.
      const { count } = await tx.expense.updateMany({
        where: { id: cost.expense_id, deleted_at: null },
        data: { deleted_at: now, updated_at: now },
      })

      if (count !== 1) {
        throw new FoundBagError(FOUND_BAG_ERROR_CODES.COST_NOT_FOUND, 'Cost not found')
      }

      await this.audit.write(
        {
          actor,
          sourceFeature: AUDIT_SOURCE_FEATURE,
          action: 'delete',
          entityType: BAG_COST_ENTITY,
          entityId: cost.id,
          summary: `${KIND_LABELS[cost.kind as BagCostKind] ?? cost.kind} cost of ${amount} removed from lost bag case ${cost.lost_bag_report.case_number}`,
          before: { reportId, expenseId: cost.expense_id, kind: cost.kind, amount },
        },
        tx,
      )
    })
  }

  private async findReport(reportId: string): Promise<{ id: string; case_number: string; status: string }> {
    const report = UUID_PATTERN.test(reportId)
      ? await this.db.lost_bag_report.findUnique({ where: { id: reportId }, select: { id: true, case_number: true, status: true } })
      : null

    if (!report) {
      throw reportNotFound()
    }

    return report
  }
}
