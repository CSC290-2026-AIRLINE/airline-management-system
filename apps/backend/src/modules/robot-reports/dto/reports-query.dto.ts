import { Transform, Type } from 'class-transformer'
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator'
import { REPORT_PERIODS, type ReportPeriod } from '../report-period'

/** Anything the client leaves empty (`?search=`) counts as not sent. */
const blankToUndefined = ({ value }: { value: unknown }) => (value === '' ? undefined : value)

export const SESSION_STATUSES = ['completed', 'in_progress'] as const
export const QA_ANSWER_FILTERS = ['all', 'answered', 'unanswered'] as const

export class OverviewQueryDto {
  @IsIn(REPORT_PERIODS, { message: `period must be one of: ${REPORT_PERIODS.join(', ')}` })
  period!: ReportPeriod
}

class PagedQueryDto {
  /** Default 50, at most 200. */
  @IsOptional()
  @Transform(blankToUndefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number

  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(300)
  cursor?: string

  @IsOptional()
  @Transform(blankToUndefined)
  @IsString()
  @MaxLength(100)
  search?: string
}

export class SessionsQueryDto extends PagedQueryDto {
  @IsOptional()
  @Transform(blankToUndefined)
  @IsIn(REPORT_PERIODS, { message: `period must be one of: ${REPORT_PERIODS.join(', ')}` })
  period?: ReportPeriod

  @IsOptional()
  @Transform(blankToUndefined)
  @IsIn(SESSION_STATUSES, { message: `status must be one of: ${SESSION_STATUSES.join(', ')}` })
  status?: (typeof SESSION_STATUSES)[number]
}

export class QaLogsQueryDto extends PagedQueryDto {
  @IsOptional()
  @Transform(blankToUndefined)
  @Type(() => Number)
  @IsInt({ message: 'session_no must be a whole number' })
  @Min(1)
  session_no?: number

  @IsOptional()
  @Transform(blankToUndefined)
  @IsIn(QA_ANSWER_FILTERS, { message: `answer must be one of: ${QA_ANSWER_FILTERS.join(', ')}` })
  answer?: (typeof QA_ANSWER_FILTERS)[number]
}
