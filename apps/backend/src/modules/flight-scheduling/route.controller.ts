import { Body, Controller, Get, Param, Post, Put, Query, UseGuards, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { StaffGuard } from './operations/staff.guard'
import type { ListRoutesQueryDto } from './dto/route.dto'
import { RouteService } from './route.service'
import { FlightErrorFilter } from './flight-error.filter'

@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling/routes')
export class RouteController {
  constructor(private readonly routeService: RouteService) {}

  // The route list is also read by the schedule board, which pairs it with the aircraft.
  @Get()
  @RequireScreen('f02.routes', 'f02.schedule_flight')
  list(@Query() query: ListRoutesQueryDto) {
    return this.routeService.list(query)
  }

  @Get(':id')
  @RequireScreen('f02.routes')
  get(@Param('id') id: string) {
    return this.routeService.get(id)
  }

  @RequireScreen('f02.routes')
  @UseGuards(StaffGuard)
  @Post()
  create(@Body() body: unknown) {
    return this.routeService.create(body)
  }

  @RequireScreen('f02.routes')
  @UseGuards(StaffGuard)
  @Put(':id')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.routeService.update(id, body)
  }
}
