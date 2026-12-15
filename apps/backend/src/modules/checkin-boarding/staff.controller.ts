import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, UseFilters, UseGuards } from '@nestjs/common'
import type {
  AddGatesResult,
  AirportGateCount,
  BagLookup,
  BoardingPassView,
  CheckedBagView,
  ExcessPaymentView,
  FlightSummary,
  GateInfo,
  GateList,
  Headcount,
  ScanResult,
  StaffCheckInRow,
  StaffCheckInView,
} from './api-types'
import type { Actor } from './actor'
import { BadIdFilter } from './bad-id.filter'
import { CounterService } from './counter.service'
import {
  optionalBoolean,
  optionalString,
  requireBoolean,
  requireInt,
  requireNumber,
  requireString,
  requireStringArray,
} from './dto/validate'
import { validation } from './errors'
import { GateService } from './gate.service'
import { CurrentActor, StaffGuard, requireActor } from './guards/staff.guard'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'

/** The counter and the gate: staff only, the guard refuses everybody else. */
@Controller('staff')
@UseFilters(BadIdFilter)
@UseGuards(StaffGuard)
export class StaffController {
  constructor(
    private readonly counter: CounterService,
    private readonly gate: GateService,
  ) {}

  @Get('check-ins')
  @RequireScreen('f06.counter', 'f06.issues')
  async search(@CurrentActor() actor: Actor | null, @Query() query: Record<string, unknown>): Promise<StaffCheckInRow[]> {
    return this.counter.search(requireActor(actor), {
      flightId: optionalString(query, 'flightId', { max: 64 }),
      pnr: optionalString(query, 'pnr', { max: 32 }),
      name: optionalString(query, 'name', { max: 64 }),
    })
  }

  @Post('check-ins')
  @RequireScreen('f06.counter')
  async start(@CurrentActor() actor: Actor | null, @Body() body: unknown): Promise<StaffCheckInView> {
    return this.counter.start(requireActor(actor), {
      bookingPassengerId: requireString(body, 'bookingPassengerId', { max: 64 }),
      flightId: requireString(body, 'flightId', { max: 64 }),
    })
  }

  @Get('check-ins/:id')
  @RequireScreen('f06.counter', 'f06.issues')
  async detail(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<StaffCheckInView> {
    return this.counter.detail(requireActor(actor), id)
  }

  @Post('check-ins/:id/bags')
  @RequireScreen('f06.counter')
  async weighBag(@CurrentActor() actor: Actor | null, @Param('id') id: string, @Body() body: unknown): Promise<StaffCheckInView> {
    return this.counter.weighBag(requireActor(actor), id, {
      weightKg: requireNumber(body, 'weightKg', { min: 0 }),
      lengthCm: requireNumber(body, 'lengthCm', { min: 0 }),
      widthCm: requireNumber(body, 'widthCm', { min: 0 }),
      heightCm: requireNumber(body, 'heightCm', { min: 0 }),
    })
  }

  @Delete('bags/:id')
  @RequireScreen('f06.counter')
  async removeBag(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<StaffCheckInView> {
    return this.counter.removeBag(requireActor(actor), id)
  }

  @Post('check-ins/:id/bags/pay')
  @RequireScreen('f06.counter')
  async payExcess(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<ExcessPaymentView> {
    return this.counter.payExcess(requireActor(actor), id)
  }

  @Post('bags/:id/tag')
  @RequireScreen('f06.counter')
  async tagBag(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<{ bag: CheckedBagView; view: StaffCheckInView }> {
    return this.counter.tagBag(requireActor(actor), id)
  }

  /** Feature 10 looks a bag up by the number on its tag. */
  @Get('bags/:tagNumber')
  @RequireScreen('f06.counter')
  async bagByTag(@CurrentActor() actor: Actor | null, @Param('tagNumber') tagNumber: string): Promise<BagLookup> {
    return this.counter.bagByTag(requireActor(actor), tagNumber)
  }

  @Get('flights/:flightId/bags')
  @RequireScreen('f06.counter')
  async bagsByFlight(@CurrentActor() actor: Actor | null, @Param('flightId') flightId: string): Promise<BagLookup[]> {
    return this.counter.bagsByFlight(requireActor(actor), flightId)
  }

  @Put('check-ins/:id/carry-on')
  @RequireScreen('f06.counter')
  async carryOn(@CurrentActor() actor: Actor | null, @Param('id') id: string, @Body() body: unknown): Promise<StaffCheckInView> {
    return this.counter.carryOn(requireActor(actor), id, {
      weightKg: requireNumber(body, 'weightKg', { min: 0 }),
      lengthCm: requireNumber(body, 'lengthCm', { min: 0 }),
      widthCm: requireNumber(body, 'widthCm', { min: 0 }),
      heightCm: requireNumber(body, 'heightCm', { min: 0 }),
    })
  }

  @Post('travel-documents/:id/clear-mismatch')
  @RequireScreen('f06.counter', 'f06.issues')
  async clearMismatch(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<StaffCheckInView> {
    return this.counter.clearMismatch(requireActor(actor), id)
  }

  @Post('travel-documents/:id/check-visa')
  @RequireScreen('f06.counter')
  async checkVisa(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<StaffCheckInView> {
    return this.counter.checkVisa(requireActor(actor), id)
  }

  @Post('boarding-passes/:id/print')
  @RequireScreen('f06.counter')
  async printPass(@CurrentActor() actor: Actor | null, @Param('id') id: string): Promise<BoardingPassView> {
    return this.counter.printPass(requireActor(actor), id)
  }

  @Get('gates')
  @RequireScreen('f06.gate')
  async gates(@CurrentActor() actor: Actor | null, @Query() query: Record<string, unknown>): Promise<GateInfo[]> {
    requireActor(actor)
    return this.gate.gates(requireString(query, 'airport', { max: 8 }), query.all === 'true')
  }

  /**
   * The gate counts are read by the Gate page and by the Flight scheduling Airports page, which shows the gate column
   * beside the airports — so either screen opens it. A role that holds only the airports screen would otherwise get a
   * dash in that column and an `access_denied` row on every page load.
   */
  @Get('gates/counts')
  @RequireScreen('f06.gate', 'f02.airports')
  async gateCounts(@CurrentActor() actor: Actor | null): Promise<AirportGateCount[]> {
    requireActor(actor)
    return this.gate.gateCounts()
  }

  @Post('airports/:airportCode/gates')
  @RequireScreen('f06.gate')
  async addGates(
    @CurrentActor() actor: Actor | null,
    @Param('airportCode') airportCode: string,
    @Body() body: unknown,
  ): Promise<AddGatesResult> {
    return this.gate.addGates(requireActor(actor), airportCode, requireStringArray(body, 'codes', { max: 30 }))
  }

  @Patch('gates/:gateId')
  @RequireScreen('f06.gate')
  async setGateActive(@CurrentActor() actor: Actor | null, @Param('gateId') gateId: string, @Body() body: unknown): Promise<GateInfo> {
    return this.gate.setGateActive(requireActor(actor), gateId, requireBoolean(body, 'isActive'))
  }

  @Get('flights')
  @RequireScreen('f06.counter', 'f06.gate')
  async flights(@CurrentActor() actor: Actor | null): Promise<FlightSummary[]> {
    requireActor(actor)
    return this.gate.flights()
  }

  @Put('flights/:flightId/gate')
  @RequireScreen('f06.gate')
  async setGate(@CurrentActor() actor: Actor | null, @Param('flightId') flightId: string, @Body() body: unknown): Promise<FlightSummary> {
    return this.gate.setGate(requireActor(actor), flightId, { gateId: requireString(body, 'gateId', { max: 64 }) })
  }

  @Get('gates/:gateId/flights/:flightId/passengers')
  @RequireScreen('f06.gate')
  async passengerList(
    @CurrentActor() actor: Actor | null,
    @Param('gateId') gateId: string,
    @Param('flightId') flightId: string,
  ): Promise<GateList> {
    return this.gate.passengerList(requireActor(actor), gateId, flightId)
  }

  @Post('gates/:gateId/scans')
  @RequireScreen('f06.gate')
  async scan(@CurrentActor() actor: Actor | null, @Param('gateId') gateId: string, @Body() body: unknown): Promise<ScanResult> {
    return this.gate.scan(requireActor(actor), gateId, {
      flightId: requireString(body, 'flightId', { max: 64 }),
      reference: requireString(body, 'reference', { max: 32 }),
    })
  }

  @Get('flights/:flightId/headcount')
  @RequireScreen('f06.gate')
  async headcount(@CurrentActor() actor: Actor | null, @Param('flightId') flightId: string): Promise<Headcount> {
    return this.gate.headcount(requireActor(actor), flightId)
  }

  @Put('flights/:flightId/headcount')
  @RequireScreen('f06.gate')
  async setHeadcount(@CurrentActor() actor: Actor | null, @Param('flightId') flightId: string, @Body() body: unknown): Promise<Headcount> {
    const source = requireString(body, 'source', { max: 16 })
    if (source === 'sensor') return this.gate.setHeadcount(requireActor(actor), flightId, { source: 'sensor' })
    if (source === 'manual') {
      return this.gate.setHeadcount(requireActor(actor), flightId, { source: 'manual', count: requireInt(body, 'count', { min: 0 }) })
    }
    throw validation('The head-count comes from the sensor or from a manual count', { field: 'source' })
  }

  @Post('flights/:flightId/close-gate')
  @RequireScreen('f06.gate')
  async closeGate(@CurrentActor() actor: Actor | null, @Param('flightId') flightId: string, @Body() body: unknown): Promise<Headcount> {
    return this.gate.closeGate(requireActor(actor), flightId, { confirmMismatch: optionalBoolean(body, 'confirmMismatch') })
  }
}
