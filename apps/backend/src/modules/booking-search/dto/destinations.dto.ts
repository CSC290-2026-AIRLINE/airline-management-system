import { Matches } from 'class-validator'

export class DestinationsQueryDto {
  @Matches(/^[A-Z]{3}$/)
  origin!: string
}
