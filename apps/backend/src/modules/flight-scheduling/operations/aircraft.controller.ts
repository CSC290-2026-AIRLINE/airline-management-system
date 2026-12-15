import { Controller, Get, Inject, UseFilters } from '@nestjs/common'
import { RequireScreen } from '@backend/modules/admin-console/decorators/require-screen.decorator'
import { AIRCRAFT_DIRECTORY, type AircraftDirectory } from './aircraft-directory'
import { FlightErrorFilter } from '../flight-error.filter'

/** The aircraft a flight can be given, for the pickers in the staff screens. Read-only, from the aircraft directory. */
@UseFilters(FlightErrorFilter)
@Controller('flight-scheduling/aircraft')
@RequireScreen('f02.schedule_flight')
export class AircraftController {
  constructor(@Inject(AIRCRAFT_DIRECTORY) private readonly aircraft: AircraftDirectory) {}

  @Get()
  async list() {
    const aircraft = await this.aircraft.list()
    return {
      data: aircraft.map((a) => ({
        id: a.id,
        tail_number: a.tailNumber,
        type_code: a.typeCode,
        model: a.model,
        max_range_km: a.maxRangeKm,
      })),
    }
  }
}
