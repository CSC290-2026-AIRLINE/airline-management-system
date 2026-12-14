import { Body, Controller, Get, Param, Put, UseGuards, UsePipes } from '@nestjs/common'
import { PricingStaffGuard } from '../pricing.guard'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { ParseCurrencyCodePipe } from './currency-code.pipe'
import { CurrencyRateService } from './currency-rate.service'
import { UpdateCurrencyRateDto } from './dto/update-currency-rate.dto'
import { pricingValidationPipe } from '../pricing.pipes'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'

// No DELETE: the table has no deleted_at, and staff change a rate instead of removing it.
@Controller('staff/currency-rates')
@RequireScreen('f04.taxes_promos')
@UseGuards(PricingStaffGuard)
@UsePipes(pricingValidationPipe)
export class CurrencyRateController {
  constructor(private readonly currencyRateService: CurrencyRateService) {}

  @Get()
  findAll() {
    return this.currencyRateService.findAll()
  }

  @Get(':code')
  findOne(@Param('code', ParseCurrencyCodePipe) code: string) {
    return this.currencyRateService.findOne(code)
  }

  // Create or update: the code in the URL is the key.
  @Put(':code')
  set(@Param('code', ParseCurrencyCodePipe) code: string, @Body() dto: UpdateCurrencyRateDto, @CurrentUser() user: AuthenticatedUser) {
    return this.currencyRateService.upsert(code, dto, user.id)
  }
}
