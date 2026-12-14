import { Controller, Get, Inject } from '@nestjs/common'
import { PRICING_PORT, type AwardTaxes, type PricingPort } from '../contracts'

// Shown before a miles booking is held, so the customer sees the cash still due on each seat.
@Controller('bookings/quotes')
export class AwardTaxesController {
  constructor(@Inject(PRICING_PORT) private readonly pricing: PricingPort) {}

  @Get('award-taxes')
  awardTaxes(): Promise<AwardTaxes> {
    return this.pricing.awardTaxes()
  }
}
