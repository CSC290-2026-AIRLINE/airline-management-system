import { Expose, Transform, Type } from 'class-transformer'
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator'

export const AIRCRAFT_STATUS_VALUES = ['in_service', 'grounded'] as const
export type AircraftStatusValue = (typeof AIRCRAFT_STATUS_VALUES)[number]

export const MAINTENANCE_TYPE_VALUES = ['a_check', 'b_check', 'c_check', 'd_check', 'unscheduled'] as const
export type MaintenanceTypeValue = (typeof MAINTENANCE_TYPE_VALUES)[number]

export const MAINTENANCE_STATUS_VALUES = ['planned', 'in_progress', 'completed', 'cancelled'] as const
export type MaintenanceStatusValue = (typeof MAINTENANCE_STATUS_VALUES)[number]

export class CreateAircraftDto {
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  tail_number!: string

  @IsUUID()
  aircraft_type_id!: string

  @IsString()
  @Matches(/^[A-Za-z]{3}$/, { message: 'base_airport_code must be a 3-letter IATA code' })
  base_airport_code!: string

  @IsDateString()
  entry_into_service_date!: string
}

export class UpdateAircraftDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  tail_number?: string

  /** The type can change only while no flight uses the aircraft; the backend answers 409 otherwise. */
  @IsOptional()
  @IsUUID()
  aircraft_type_id?: string

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3}$/, { message: 'base_airport_code must be a 3-letter IATA code' })
  base_airport_code?: string

  @IsOptional()
  @IsDateString()
  retired_on?: string | null
}

/**
 * `in_maintenance` is not accepted here: an aircraft enters maintenance through a maintenance
 * window, which creates the matching status period.
 *
 * When `status` is `grounded`, `reason` is mandatory: the doc specifies the status is set
 * "with reason", and Feature 2's availability message has nothing to show without it.
 */
export class CreateAircraftStatusDto {
  @IsIn(AIRCRAFT_STATUS_VALUES)
  status!: AircraftStatusValue

  /**
   * Required when status is 'grounded'; optional for 'in_service'.
   * Without a reason a grounded aircraft's availability message is uninformative.
   * The text is trimmed, and a missing, null or blank reason are treated the same: dropped on an in_service change, and
   * reported with the single "required" message on a grounded one. `@Expose` makes the transform run when the key is absent.
   */
  @Expose()
  @Transform(({ value, obj }: { value: unknown; obj: { status?: unknown } }) => {
    const text = typeof value === 'string' ? value.trim() : (value ?? '')
    return text === '' && obj.status !== 'grounded' ? undefined : text
  })
  @ValidateIf((o: CreateAircraftStatusDto) => o.status === 'grounded' || o.reason !== undefined)
  @IsString()
  @IsNotEmpty({ message: 'reason is required when status is grounded' })
  @MaxLength(255)
  reason?: string

  @IsDateString()
  start_date!: string

  @IsOptional()
  @IsDateString()
  end_date?: string | null
}

export class CreateAircraftMaintenanceDto {
  @IsIn(MAINTENANCE_TYPE_VALUES)
  maintenance_type!: MaintenanceTypeValue

  @IsDateString()
  planned_start_date!: string

  @IsDateString()
  planned_end_date!: string
}

export class DecideAircraftMaintenanceDto {
  @IsIn(['confirm', 'reject'])
  decision!: 'confirm' | 'reject'
}

/** `in_progress` is derived from the simulation clock and `planned` is the starting state, so staff can only complete or cancel. */
export const MAINTENANCE_ACTION_STATUSES = ['completed', 'cancelled'] as const

export class UpdateAircraftMaintenanceDto {
  @IsOptional()
  @IsIn(MAINTENANCE_ACTION_STATUSES)
  status?: (typeof MAINTENANCE_ACTION_STATUSES)[number]

  @IsOptional()
  @IsDateString()
  planned_start_date?: string

  @IsOptional()
  @IsDateString()
  planned_end_date?: string

  @IsOptional()
  @IsDateString()
  actual_end_date?: string | null
}

export class SetOperatingDaysDto {
  @IsArray()
  @ArrayMinSize(0)
  @ArrayMaxSize(7)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[]
}

export class AvailabilityQueryDto {
  @IsOptional()
  @IsUUID()
  type?: string

  @IsOptional()
  @IsDateString()
  from?: string

  @IsOptional()
  @IsDateString()
  to?: string

  @IsOptional()
  @IsDateString()
  dep_date?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  distance_km?: number
}

export class AircraftListQueryDto {
  @IsOptional()
  @IsUUID()
  type?: string

  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3}$/, { message: 'base must be a 3-letter IATA code' })
  base?: string

  @IsOptional()
  @IsIn(AIRCRAFT_STATUS_VALUES)
  status?: AircraftStatusValue
}

export class StatusChangesQueryDto {
  @IsOptional()
  @IsDateString()
  since?: string
}
