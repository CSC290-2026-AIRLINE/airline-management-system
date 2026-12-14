import { Injectable } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'

/** One police officer (air marshal) rostered on a flight. */
export interface PoliceOnFlightRow {
  /** `crew.id`. Police are Feature 8 crew, not passengers: there is no booking or passenger id behind them. */
  crewId: string
  firstName: string
  lastName: string
  employeeNumber: string
  /** Two-letter codes, such as `th` and `en`. */
  languages: string[]
}

/** Any hex UUID, as the other Feature 8 request checks accept (seeded ids are not RFC version 4). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Read-only answers about who is rostered on a flight, for other features to call in-process.
 *
 * Only published rosters count: a draft can still change, so nobody outside Feature 8 should act on it. Only people still on
 * the flight count (`unassigned_at` empty), so a sick call or swap after publishing shows at once.
 */
@Injectable()
export class FlightCrewService {
  constructor(private readonly db: DbService) {}

  /**
   * The police on a flight of a published roster, by last name. Empty when the flight is not on a published roster, has no
   * police (a domestic flight), or the id is not a UUID. Feature 6 reads it so the officers board first.
   */
  async policeOnFlight(flightId: string): Promise<PoliceOnFlightRow[]> {
    if (!UUID.test(flightId)) return []
    const rows = await this.db.pairing_leg_assignment.findMany({
      where: {
        role: 'police',
        unassigned_at: null,
        // A deleted crew profile is gone from every list, even while an old row still points at it.
        crew: { deleted_at: null },
        pairing_leg: { flight_id: flightId },
        roster_run_pairing: { roster_run: { status: 'published' } },
      },
      select: { crew: { select: { id: true, first_name: true, last_name: true, employee_number: true, languages: true } } },
      orderBy: [{ crew: { last_name: 'asc' } }, { crew: { first_name: 'asc' } }],
    })
    // One row per assignment: an officer still on the flight in two published runs (or two pairings) is one person, listed once.
    const officers = new Map<string, PoliceOnFlightRow>()
    for (const { crew } of rows) {
      if (officers.has(crew.id)) continue
      officers.set(crew.id, {
        crewId: crew.id,
        firstName: crew.first_name,
        lastName: crew.last_name,
        employeeNumber: crew.employee_number,
        languages: crew.languages,
      })
    }
    return [...officers.values()]
  }
}
