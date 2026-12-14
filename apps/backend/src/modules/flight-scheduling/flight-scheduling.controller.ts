import { Controller, Get, Param, Query, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import type { ListFlightsQueryDto } from './dto/list-flights-query.dto'
import { FlightSchedulingService } from './flight-scheduling.service'
import { FlightErrorFilter } from './flight-error.filter'

// The schedule board's own screen. The Congestion page reads the disruption reasons too, so that one route is open to
// either screen.
@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling')
@RequireScreen('f02.schedule_flight')
export class FlightSchedulingController {
  constructor(private readonly flightSchedulingService: FlightSchedulingService) {}

  @Get('flights')
  listFlights(@Query() query: ListFlightsQueryDto) {
    return this.flightSchedulingService.listFlights(query)
  }

  @Get('disruption-reasons')
  @RequireScreen('f02.schedule_flight', 'f02.congestion')
  listDisruptionReasons() {
    return this.flightSchedulingService.listDisruptionReasons()
  }

  @Get('flights/:id')
  getFlight(@Param('id') id: string) {
    return this.flightSchedulingService.getFlight(id)
  }
}
