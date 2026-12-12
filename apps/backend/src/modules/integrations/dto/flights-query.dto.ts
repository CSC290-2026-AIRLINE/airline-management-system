import { Transform } from 'class-transformer'
import { IsDateString, IsOptional, Matches } from 'class-validator'

const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/\s+/g, '').toUpperCase() : value)

/** Query of `GET /api/integrations/flights`. `flight_number`, or `origin` and `destination` together, is checked by the service. */
export class FlightsQueryDto {
  /** Spoken numbers arrive as "FY 101", so spaces are dropped and the case is folded before the check. */
  @IsOptional()
  @Transform(upper)
  @Matches(/^[A-Z0-9]{2}\d{1,4}$/, { message: 'flight_number must be a 2-character airline code followed by 1 to 4 digits' })
  flight_number?: string

  @IsOptional()
  @Transform(upper)
  @Matches(/^[A-Z]{3}$/, { message: 'origin must be a 3-letter IATA code' })
  origin?: string

  @IsOptional()
  @Transform(upper)
  @Matches(/^[A-Z]{3}$/, { message: 'destination must be a 3-letter IATA code' })
  destination?: string

  /** YYYY-MM-DD, the origin-local service date. Defaults to today in Asia/Bangkok. */
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'service_date must be YYYY-MM-DD' })
  @IsDateString({ strict: true }, { message: 'service_date must be a real date' })
  service_date?: string
}
