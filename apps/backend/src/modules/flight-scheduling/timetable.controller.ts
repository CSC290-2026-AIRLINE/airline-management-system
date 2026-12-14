import { Body, Controller, Get, Param, Post, Put, Query, UseGuards, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { StaffGuard } from './operations/staff.guard'
import type { ListTimetablesQueryDto } from './dto/timetable.dto'
import { TimetableService } from './timetable.service'
import { FlightErrorFilter } from './flight-error.filter'

@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling/patterns')
export class TimetableController {
  constructor(private readonly timetableService: TimetableService) {}

  // The pattern list is read by the Routes page and by the schedule builder.
  @Get()
  @RequireScreen('f02.routes', 'f02.schedule_flight')
  list(@Query() query: ListTimetablesQueryDto) {
    return this.timetableService.list(query)
  }

  @Get(':id')
  @RequireScreen('f02.schedule_flight')
  get(@Param('id') id: string) {
    return this.timetableService.get(id)
  }

  @RequireScreen('f02.routes')
  @UseGuards(StaffGuard)
  @Post()
  create(@Body() body: unknown) {
    return this.timetableService.create(body)
  }

  @RequireScreen('f02.routes')
  @UseGuards(StaffGuard)
  @Put(':id')
  update(@Param('id') id: string, @Body() body: unknown) {
    return this.timetableService.update(id, body)
  }
}
