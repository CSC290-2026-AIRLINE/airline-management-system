import { Body, Controller, Get, Param, Put, UseGuards, UsePipes } from '@nestjs/common'
import { PricingStaffGuard } from '../pricing.guard'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { UpdateSettingDto } from './dto/update-setting.dto'
import { SettingService } from './setting.service'
import { pricingValidationPipe } from '../pricing.pipes'

@Controller('staff/settings')
@UseGuards(PricingStaffGuard)
@UsePipes(pricingValidationPipe)
export class SettingController {
  constructor(private readonly settingService: SettingService) {}

  // Every pricing page reads the base currency from here, so any of the five screens opens it.
  @Get()
  @RequireScreen('f04.fare_setup', 'f04.pricing_rules', 'f04.taxes_promos', 'f04.expenses_payments', 'f04.monthly_report')
  findAll() {
    return this.settingService.findAll()
  }

  // The settings themselves are edited on the Taxes, Currency & Promos page.
  @Put(':key')
  @RequireScreen('f04.taxes_promos')
  update(@Param('key') key: string, @Body() dto: UpdateSettingDto, @CurrentUser() user: AuthenticatedUser) {
    return this.settingService.update(key, dto.value, user.id)
  }
}
