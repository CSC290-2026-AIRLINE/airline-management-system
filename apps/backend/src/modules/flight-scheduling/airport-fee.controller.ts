import { Body, Controller, Get, Param, Post, Put, UseGuards, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { StaffGuard } from './operations/staff.guard'
import { AirportFeeService } from './airport-fee.service'
import { FlightErrorFilter } from './flight-error.filter'
import { withValue } from './dto/with-value'

// Fees are listed and created under their airport, and edited by their own id.
@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling')
export class AirportFeeController {
  constructor(private readonly airportFeeService: AirportFeeService) {}

  // A flight's fees are read on the flight's own page too, so the schedule board opens this as well.
  @Get('airports/:iata/fees')
  @RequireScreen('f02.airports', 'f02.schedule_flight')
  list(@Param('iata') iata: string) {
    return this.airportFeeService.list({ airport: iata })
  }

  @RequireScreen('f02.airports')
  @UseGuards(StaffGuard)
  @Post('airports/:iata/fees')
  create(@Param('iata') iata: string, @Body() body: unknown) {
    return this.airportFeeService.create(withValue(body, 'airport', iata))
  }

  @RequireScreen('f02.airports')
  @UseGuards(StaffGuard)
  @Put('airport-fees/:id')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.airportFeeService.update(id, body)
  }
}
