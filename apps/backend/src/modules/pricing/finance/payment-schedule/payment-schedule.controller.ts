import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards, UsePipes } from '@nestjs/common'
import { PricingStaffGuard } from '../../pricing.guard'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { CreatePaymentScheduleDto } from './dto/create-payment-schedule.dto'
import { ListPaymentSchedulesDto } from './dto/list-payment-schedules.dto'
import { UpdatePaymentScheduleDto } from './dto/update-payment-schedule.dto'
import { PaymentScheduleService } from './payment-schedule.service'
import { pricingValidationPipe } from '../../pricing.pipes'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'

@Controller('staff/payment-schedules')
@RequireScreen('f04.expenses_payments')
@UseGuards(PricingStaffGuard)
@UsePipes(pricingValidationPipe)
export class PaymentScheduleController {
  constructor(private readonly paymentScheduleService: PaymentScheduleService) {}

  /**
   * The list is also read by the Monthly report, so that screen opens it too — reading a bill is not the same as
   * changing one. Every write below needs `f04.expenses_payments` alone: a role that only has the report must not be
   * able to create, pay or delete a bill.
   */
  @Get()
  @RequireScreen('f04.expenses_payments', 'f04.monthly_report')
  findAll(@Query() query: ListPaymentSchedulesDto) {
    return this.paymentScheduleService.findAll(query)
  }

  @Get(':id')
  findOne(@Param('id', ParseUUIDPipe) id: string) {
    return this.paymentScheduleService.findOne(id)
  }

  @Post()
  create(@Body() dto: CreatePaymentScheduleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.paymentScheduleService.create(dto, user.id)
  }

  @Put(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePaymentScheduleDto, @CurrentUser() user: AuthenticatedUser) {
    return this.paymentScheduleService.update(id, dto, user.id)
  }

  // 200, not 201: the bill already exists; this changes it (and records its expense).
  @Post(':id/pay')
  @HttpCode(200)
  pay(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.paymentScheduleService.pay(id, user.id)
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.paymentScheduleService.remove(id, user.id)
  }
}
