import { Body, Controller, Get, HttpCode, Param, Post, Query, UseFilters, UseGuards } from '@nestjs/common'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { parseAircraftRequestBody, parseAircraftResponseBody } from '../dto/aircraft-request.dto'
import { FlightErrorFilter } from '../flight-error.filter'
import { AircraftRequestService, type ListAircraftRequestsQueryDto } from './aircraft-request.service'
import { StaffActorService } from './staff-actor.service'
import { StaffGuard } from './staff.guard'

// Schedulers and fleet controllers are both staff; roles are not enforced in this repo yet, so there is no further check.
@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling/aircraft-requests')
export class AircraftRequestController {
  constructor(
    private readonly requests: AircraftRequestService,
    private readonly actors: StaffActorService,
  ) {}

  @Get()
  list(@Query() query: ListAircraftRequestsQueryDto) {
    return this.requests.list(query)
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.requests.get(id)
  }

  @Post()
  @UseGuards(StaffGuard)
  @HttpCode(201)
  async create(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseAircraftRequestBody(body)
    return this.requests.create(input, await this.actors.staffIdFor(user))
  }

  @Post(':id/respond')
  @UseGuards(StaffGuard)
  @HttpCode(200)
  async respond(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseAircraftResponseBody(body)
    return this.requests.respond(id, input, await this.actors.staffIdFor(user))
  }

  @Post(':id/accept')
  @UseGuards(StaffGuard)
  @HttpCode(200)
  async accept(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.requests.accept(id, await this.actors.staffIdFor(user))
  }

  @Post(':id/cancel')
  @UseGuards(StaffGuard)
  @HttpCode(200)
  async cancel(@Param('id') id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.requests.cancel(id, await this.actors.staffIdFor(user))
  }
}
