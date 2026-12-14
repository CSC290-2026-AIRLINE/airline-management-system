import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { CurrentUser } from '@backend/auth/decorators/current-user.decorator'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import {
  parseAircraftChangeBody,
  parseBatchDelayBody,
  parseCancelBody,
  parseBatchAircraftBody,
  parseBatchConfirmBody,
  parseGateCheckBody,
  parseDelayBody,
  parseDismissBody,
  parseDivertBody,
  parseEndHoldBody,
  parseHoldBody,
  parseRescheduleBody,
  parseResolveBody,
} from '../dto/operations.dto'
import { ConflictService, type ListConflictsQueryDto } from './conflict.service'
import { FlightConfirmService } from './flight-confirm.service'
import { type EventLogQuery, FlightInsightService } from './flight-insight.service'
import { GateCheckService } from './gate-check.service'
import { FlightOperationsService } from './flight-operations.service'
import { StaffActorService } from './staff-actor.service'
import { FlightErrorFilter } from '../flight-error.filter'

// Operations writes always need a staff member, because every event and resolution records who made it.
@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling')
@RequireScreen('f02.schedule_flight')
export class FlightOperationsController {
  constructor(
    private readonly operations: FlightOperationsService,
    private readonly confirmation: FlightConfirmService,
    private readonly gates: GateCheckService,
    private readonly insight: FlightInsightService,
    private readonly conflicts: ConflictService,
    private readonly actors: StaffActorService,
  ) {}

  // Always 207 with one result per flight, like batch delay: the status of each flight is in its own result.
  @Post('flights/confirm')
  @HttpCode(207)
  async confirm(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseBatchConfirmBody(body)
    return this.confirmation.confirmBatch(input, await this.actors.staffIdFor(user))
  }

  // Read-only: runs the gates for proposed flights that are not saved yet. Always 200 with one result per flight.
  @Post('flights/check')
  @HttpCode(200)
  check(@Body() body: unknown) {
    return this.gates.check(parseGateCheckBody(body))
  }

  @Get('flights/:id/cost-estimate')
  costEstimate(@Param('id') id: string) {
    return this.insight.costEstimate(id)
  }

  @Get('flights/:id/impact')
  impact(@Param('id') id: string) {
    return this.insight.impact(id)
  }

  @Get('flights/:id/availability')
  availability(@Param('id') id: string, @Query('dep_at') depAt?: string) {
    return this.gates.availability(id, depAt)
  }

  // Declared before the ':id' routes so 'batch' is never read as a flight id.
  @Post('flights/batch/delay')
  @HttpCode(207)
  async batchDelay(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseBatchDelayBody(body)
    return this.operations.batchDelay(input, await this.actors.staffIdFor(user))
  }

  @Post('flights/batch/aircraft')
  @HttpCode(207)
  async batchAircraft(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseBatchAircraftBody(body)
    return this.operations.batchAircraft(input, await this.actors.staffIdFor(user))
  }

  @Get('partner-airlines')
  @RequireScreen('f02.routes', 'f02.schedule_flight')
  listPartnerAirlines() {
    return this.operations.listPartnerAirlines()
  }

  // Declared before the ':id' routes, like the batch routes, so 'events' is never read as an id.
  @Get('events')
  eventLog(@Query() query: EventLogQuery) {
    return this.insight.listEvents(query)
  }

  @Get('flights/:id/events')
  listEvents(@Param('id') id: string) {
    return this.operations.listEvents(id)
  }

  @Post('flights/:id/delay')
  @HttpCode(200)
  async delay(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseDelayBody(body)
    return this.operations.delay(id, input, await this.actors.staffIdFor(user))
  }

  @Post('flights/:id/divert')
  @HttpCode(200)
  async divert(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseDivertBody(body)
    return this.operations.divert(id, input, await this.actors.staffIdFor(user))
  }

  @Post('flights/:id/cancel')
  @HttpCode(200)
  async cancel(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseCancelBody(body)
    return this.operations.cancel(id, input, await this.actors.staffIdFor(user))
  }

  @Post('flights/:id/hold')
  @HttpCode(200)
  async hold(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseHoldBody(body)
    return this.operations.hold(id, input, await this.actors.staffIdFor(user))
  }

  @Post('flights/:id/hold/end')
  @HttpCode(200)
  async endHold(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const { note } = parseEndHoldBody(body)
    return this.operations.endHold(id, note, await this.actors.staffIdFor(user))
  }

  @Post('flights/:id/reschedule')
  @HttpCode(200)
  async reschedule(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseRescheduleBody(body)
    return this.operations.reschedule(id, input, await this.actors.staffIdFor(user))
  }

  @Put('flights/:id/aircraft')
  async changeAircraft(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseAircraftChangeBody(body)
    return this.operations.changeAircraft(id, input, await this.actors.staffIdFor(user))
  }

  @Get('conflicts')
  listConflicts(@Query() query: ListConflictsQueryDto) {
    return this.conflicts.list(query)
  }

  @Get('conflicts/:id/options')
  conflictOptions(@Param('id') id: string) {
    return this.conflicts.options(id)
  }

  @Post('conflicts/:id/resolve')
  @HttpCode(200)
  async resolve(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseResolveBody(body)
    return this.conflicts.resolve(id, input, await this.actors.staffIdFor(user))
  }

  @Post('conflicts/:id/dismiss')
  @HttpCode(200)
  async dismiss(@Param('id') id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parseDismissBody(body)
    return this.conflicts.dismiss(id, input, await this.actors.staffIdFor(user))
  }
}
