import { Controller, Param, Post } from '@nestjs/common'
import { CateringOrdersService } from '../catering-orders/catering-orders.service'
import { CurrentStaff } from '../common/staff.decorator'
import { StaffAuth } from '../common/staff-auth.decorator'
import type { StaffContext } from '../common/staff.guard'

@Controller('staff/flights/:flightId')
@StaffAuth()
export class FlightSimulationController {
  constructor(private readonly cateringOrders: CateringOrdersService) {}

  @Post('catering-order/simulate-close')
  simulateOrderingClose(@Param('flightId') flightId: string, @CurrentStaff() staff: StaffContext) {
    return this.cateringOrders.simulateClose(flightId, staff.id)
  }
}
