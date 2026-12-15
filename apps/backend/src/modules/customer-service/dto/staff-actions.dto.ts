import { Transform, Type } from 'class-transformer'
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator'
import { CASE_STATUSES, type CaseStatus } from '../customer-service.constants'

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

export class AssignCaseOwnerDto {
  @IsUUID()
  @IsNotEmpty()
  staffId!: string
}

/** The staff record of the person an employee complaint is about. `null` removes the link. */
export class LinkStaffDto {
  @ValidateIf((dto: LinkStaffDto) => dto.staffId !== null)
  @IsUUID()
  staffId!: string | null
}

export class UpdateCaseStatusDto {
  @IsIn(CASE_STATUSES)
  status!: CaseStatus

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  resolutionNote?: string

  /** With `resolved`: the case this one repeats. The charts then leave this case out. */
  @IsOptional()
  @IsUUID()
  duplicateOfCaseId?: string
}

export class AddCaseNoteDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  note!: string
}

export class DecideCompensationDto {
  @IsIn(['voucher', 'refund'] as const)
  type!: 'voucher' | 'refund'

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  amount!: number

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason!: string
}

/** Which page of a staff list to return. */
export class PageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number
}

/** `GET /staff/complaints` filters. The search matches a case number or contact email. */
export class StaffComplaintListQueryDto extends PageQueryDto {
  @IsOptional()
  @IsIn(['employee', 'flight', 'food'] as const)
  type?: 'employee' | 'flight' | 'food'

  /** `open` is waiting for an owner or assigned. Without it, every case. */
  @IsOptional()
  @IsIn(['open', 'resolved', 'closed', 'all'] as const)
  status?: 'open' | 'resolved' | 'closed' | 'all'

  /** The owner's staff id, or `unassigned`. */
  @IsOptional()
  @Matches(/^(unassigned|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i)
  owner?: string

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  search?: string
}

export class ChartsQueryDto {
  /** `2026-11`: only complaints opened in that month, Bangkok time. Without it the charts cover all time. */
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string
}

/** `GET /staff/complaints/delivery-log` filters, applied in the database before the page is cut. */
export class DeliveryLogQueryDto extends PageQueryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(200)
  search?: string

  @IsOptional()
  @IsIn(['sent', 'failed', 'queued'] as const)
  status?: 'sent' | 'failed' | 'queued'

  @IsOptional()
  @IsIn(['email', 'sms', 'push'] as const)
  channel?: 'email' | 'sms' | 'push'

  /** A notification type code. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  type?: string
}

export class UpdateNotificationTemplateDto {
  @IsIn(['email', 'sms', 'push'] as const)
  channel!: 'email' | 'sms' | 'push'

  @IsOptional()
  @IsBoolean()
  isActive?: boolean

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  subjectTemplate?: string

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(4000)
  bodyTemplate?: string
}
