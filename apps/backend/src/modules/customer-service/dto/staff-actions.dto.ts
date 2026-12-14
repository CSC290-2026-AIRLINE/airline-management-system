import { Transform, Type } from 'class-transformer'
import { IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, ValidateIf } from 'class-validator'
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

/** `GET /staff/complaints` search: a case number or contact email, so a case past the list limit can still be opened. */
export class StaffComplaintListQueryDto {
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

/** `GET /staff/complaints/delivery-log` filters. Applied in the database, so the row cap applies after filtering. */
export class DeliveryLogQueryDto {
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
