import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards, UsePipes } from '@nestjs/common'
import { PricingStaffGuard } from '../pricing.guard'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { CreatePromoCodeDto } from './dto/create-promo-code.dto'
import { PromoQuotesDto } from './dto/promo-quotes.dto'
import { RedeemPromoDto } from './dto/redeem-promo.dto'
import { UpdatePromoCodeDto } from './dto/update-promo-code.dto'
import { PromoCodeService } from './promo-code.service'
import { pricingValidationPipe } from '../pricing.pipes'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'

@Controller('staff/promo-codes')
@RequireScreen('f04.taxes_promos')
@UseGuards(PricingStaffGuard)
@UsePipes(pricingValidationPipe)
export class PromoCodeController {
  constructor(private readonly promoCodeService: PromoCodeService) {}

  @Get()
  @RequireScreen('f04.taxes_promos', 'f04.pricing_rules')
  findAll(@Query('include_inactive') includeInactive?: string) {
    return this.promoCodeService.findAll(includeInactive === 'true')
  }

  // Declared before :id, or Nest would read "quotes" as an id.
  @Get('quotes')
  findQuotes(@Query() query: PromoQuotesDto) {
    return this.promoCodeService.findQuotes(query.code)
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.promoCodeService.findOne(id)
  }

  @Post()
  create(@Body() dto: CreatePromoCodeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.promoCodeService.create(dto, user.id)
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePromoCodeDto, @CurrentUser() user: AuthenticatedUser) {
    return this.promoCodeService.update(id, dto, user.id)
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.promoCodeService.remove(id, user.id)
  }
}

// Staff only. Feature 3b and 5a count a use when a booking is paid, and release it on a refund or a failed payment, by calling
// PromoCodeService directly (not over HTTP). Retrying either is safe.
@Controller('promo-codes')
@RequireScreen('f04.taxes_promos')
@UseGuards(PricingStaffGuard)
@UsePipes(pricingValidationPipe)
export class PromoRedemptionController {
  constructor(private readonly promoCodeService: PromoCodeService) {}

  @Post(':id/redemptions')
  @HttpCode(200)
  redeem(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RedeemPromoDto, @CurrentUser() user: AuthenticatedUser) {
    return this.promoCodeService.redeem(id, dto, user.id)
  }

  @Delete(':id/redemptions/:booking_ref')
  @HttpCode(204)
  release(@Param('id', ParseUUIDPipe) id: string, @Param('booking_ref') bookingRef: string, @CurrentUser() user: AuthenticatedUser) {
    return this.promoCodeService.release(id, bookingRef, user.id)
  }
}
