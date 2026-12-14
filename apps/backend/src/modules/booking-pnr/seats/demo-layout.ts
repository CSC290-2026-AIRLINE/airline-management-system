import type { Cabin, SeatDefinition, SeatMapCabin, SeatRow, SeatType } from '../contracts'

const COLUMNS = ['A', 'B', 'C', 'D', 'E', 'F']

export interface DemoCabin {
  cabin: Cabin
  rows: { from: number; to: number }
  columns: string[]
  seatTypes?: Record<number, SeatType>
  blockedColumns?: string[]
}

export const DEMO_CABINS: DemoCabin[] = [
  { cabin: 'first', rows: { from: 1, to: 1 }, columns: COLUMNS, blockedColumns: ['E', 'F'] },
  { cabin: 'business', rows: { from: 2, to: 4 }, columns: COLUMNS },
  {
    cabin: 'premium_economy',
    rows: { from: 5, to: 7 },
    columns: COLUMNS,
    seatTypes: { 5: 'extra_legroom', 6: 'extra_legroom' },
  },
  {
    cabin: 'economy',
    rows: { from: 8, to: 30 },
    columns: COLUMNS,
    seatTypes: { 8: 'extra_legroom', 9: 'extra_legroom', 10: 'extra_legroom', 12: 'exit' },
  },
]

export const DEMO_ROW_COUNT = Math.max(...DEMO_CABINS.map((cabin) => cabin.rows.to))

export function buildDemoRows(): SeatRow[] {
  return DEMO_CABINS.flatMap((cabin) =>
    Array.from({ length: cabin.rows.to - cabin.rows.from + 1 }, (_, index) => {
      const row = cabin.rows.from + index
      const type = cabin.seatTypes?.[row] ?? 'standard'
      const seats = cabin.columns.map((column): SeatDefinition => ({
        seatCode: `${row}${column}`,
        row,
        column,
        cabin: cabin.cabin,
        type,
        blocked: cabin.blockedColumns?.includes(column) ?? false,
      }))
      return { row, seats }
    }),
  ).sort((a, b) => a.row - b.row)
}

export function demoCabinCapacity(cabin: Cabin): number {
  const definition = DEMO_CABINS.find((item) => item.cabin === cabin)
  if (!definition) throw new Error(`No demo layout is defined for cabin ${cabin}`)

  const rowCount = definition.rows.to - definition.rows.from + 1
  return rowCount * (definition.columns.length - (definition.blockedColumns?.length ?? 0))
}

export function demoAwardLimit(cabin: Cabin): number {
  return cabin === 'economy' ? 10 : 0
}

export function demoCabinSummaries(): SeatMapCabin[] {
  return DEMO_CABINS.map(({ cabin }) => ({ cabin, capacity: demoCabinCapacity(cabin) }))
}

// Feature 9's row type names for the seat types of the demo.
const ROW_TYPE: Partial<Record<SeatType, string>> = { extra_legroom: 'extra_legroom', exit: 'exit_row' }

/**
 * The demo layout in Feature 9's `aircraft_type.layout` format (cabin_class, first_row, last_row, row_types,
 * blocked_seats), the one Feature 6 check-in and Feature 9's seat map read. Feature 3's adapter reads it too.
 */
export function demoAircraftLayout() {
  return {
    cabins: DEMO_CABINS.map(({ cabin, rows, columns, seatTypes, blockedColumns }) => {
      const rowTypes: Record<string, number[]> = {}
      for (const [row, type] of Object.entries(seatTypes ?? {})) {
        const name = ROW_TYPE[type]
        if (name) (rowTypes[name] ??= []).push(Number(row))
      }
      const blockedSeats = Array.from({ length: rows.to - rows.from + 1 }, (_, i) => rows.from + i).flatMap((row) =>
        (blockedColumns ?? []).map((column) => `${row}${column}`),
      )
      return {
        cabin_class: cabin,
        first_row: rows.from,
        last_row: rows.to,
        columns,
        aisle_after: [columns[Math.ceil(columns.length / 2) - 1]],
        row_types: rowTypes,
        blocked_seats: blockedSeats,
      }
    }),
  }
}
