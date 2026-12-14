import { requestJson, type Fetcher } from './http'
import type { FleetReserve, FleetSettings } from '../types'

export const getFleetReserve = (fetcher: Fetcher, date: string, aircraftNeeded: number): Promise<FleetReserve> =>
  requestJson<FleetReserve>(
    fetcher,
    `/api/fleet/reserve?date=${encodeURIComponent(date)}&aircraft_needed=${encodeURIComponent(String(aircraftNeeded))}`,
  )

export const getFleetSettings = (fetcher: Fetcher): Promise<FleetSettings> => requestJson<FleetSettings>(fetcher, '/api/fleet/settings')

export const setReserveRatio = (fetcher: Fetcher, value: number): Promise<FleetSettings> =>
  requestJson<FleetSettings>(fetcher, '/api/fleet/settings/reserve_ratio', { method: 'PUT', body: JSON.stringify({ value }) })
