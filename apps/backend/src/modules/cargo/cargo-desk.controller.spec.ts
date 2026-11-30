import type { Response } from 'express'
import { CargoDeskController } from './cargo-desk.controller'
import type { CargoDeskService } from './cargo-desk.service'
import type { CargoOperationsService } from './cargo-operations.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

describe('CargoDeskController', () => {
  const desk = {
    listBookings: jest.fn(),
    bookingsToCsv: jest.fn(),
    listFlightsWithCargo: jest.fn(),
  }
  const controller = new CargoDeskController(desk as unknown as CargoDeskService, {} as CargoOperationsService)

  beforeEach(() => {
    desk.listBookings.mockResolvedValue({ data: [{ id: 'b1' }], total: 1 })
    desk.bookingsToCsv.mockReturnValue('csv')
    desk.listFlightsWithCargo.mockResolvedValue([])
  })
  afterEach(() => {
    jest.useRealTimers()
    jest.clearAllMocks()
  })

  it('exports every matching booking as CSV, not a capped first page', async () => {
    const res = { set: jest.fn() } as unknown as Response
    await expect(controller.listBookings('booked', undefined, '4', '50', undefined, undefined, undefined, 'csv', res)).resolves.toBe('csv')
    expect(desk.listBookings).toHaveBeenCalledWith(expect.objectContaining({ all: true, status: 'booked', page: 1 }))
    expect(desk.bookingsToCsv).toHaveBeenCalledWith([{ id: 'b1' }])
  })

  it('pages the JSON list', async () => {
    await controller.listBookings(undefined, undefined, '4', '50')
    expect(desk.listBookings).toHaveBeenCalledWith(expect.objectContaining({ all: false, page: 4, pageSize: 50 }))
  })

  it('defaults the flight range to the Bangkok date, not the UTC one', () => {
    jest.useFakeTimers({ now: new Date('2026-11-30T23:30:00Z') }) // 06:30 on 1 Dec in Bangkok
    void controller.listFlightsWithCargo()
    expect(desk.listFlightsWithCargo).toHaveBeenCalledWith('2026-12-01', '2026-12-01', undefined)
  })
})
