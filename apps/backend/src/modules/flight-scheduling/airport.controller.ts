import { Body, Controller, Get, Param, Post, Put, Query, UseGuards, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { StaffGuard } from './operations/staff.guard'
import type { ListAirportsQueryDto } from './dto/airport.dto'
import { AirportService } from './airport.service'
import { FlightErrorFilter } from './flight-error.filter'

@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling/airports')
export class AirportController {
  constructor(private readonly airportService: AirportService) {}

  // The airport list is read by several pages: Airports, Routes, Congestion, the schedule board and the catering stock
  // page. Holding any one of those screens opens it.
  @Get()
  @RequireScreen('f02.airports', 'f02.routes', 'f02.congestion', 'f02.schedule_flight', 'f12.stock')
  list(@Query() query: ListAirportsQueryDto) {
    return this.airportService.list(query)
  }

  @Get(':iata')
  @RequireScreen('f02.airports')
  get(@Param('iata') iata: string) {
    return this.airportService.get(iata)
  }

  @RequireScreen('f02.airports')
  @UseGuards(StaffGuard)
  @Post()
  create(@Body() body: unknown) {
    return this.airportService.create(body)
  }

  @RequireScreen('f02.airports')
  @UseGuards(StaffGuard)
  @Put(':iata')
  update(@Param('iata') iata: string, @Body() body: unknown) {
    return this.airportService.update(iata, body)
  }
}
