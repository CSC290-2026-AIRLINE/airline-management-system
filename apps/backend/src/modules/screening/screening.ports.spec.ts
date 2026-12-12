import type { DbService } from '@backend/db/db.service'
import { DbScreeningBooking } from './screening.ports'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

describe('DbScreeningBooking', () => {
  const findUnique = jest.fn()
  const port = new DbScreeningBooking({ booking: { findUnique } } as unknown as DbService)
  const row = (over: object = {}) => ({
    booking_reference: 'Y5CZRF',
    customer: { passenger: { first_name: 'Viktor', last_name: 'Kovalenko' } },
    staff: null,
    _count: { booking_passenger: 1 },
    ...over,
  })

  beforeEach(() => findUnique.mockReset())

  it("shows Feature 3's booking behind a check: reference, who booked it and the others on it", async () => {
    findUnique.mockResolvedValue(row({ _count: { booking_passenger: 3 } }))

    await expect(port.get('pnr-1')).resolves.toEqual({
      source: 'connected',
      pnrId: 'pnr-1',
      reference: 'Y5CZRF',
      bookedBy: 'Viktor Kovalenko (own account)',
      others: '2',
    })
    expect(findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'pnr-1' } }))
  })

  it('names the staff member for a staff booking, and says None when the passenger travels alone', async () => {
    findUnique.mockResolvedValue(row({ staff: { first_name: 'Ploy', last_name: 'Wong' } }))

    await expect(port.get('pnr-1')).resolves.toMatchObject({ bookedBy: 'Ploy Wong (staff booking)', others: 'None' })
  })

  it('answers not connected for a check without a booking, or a booking id that does not exist', async () => {
    const none = { source: 'not_connected', reference: null, bookedBy: null, others: null }

    await expect(port.get(null)).resolves.toMatchObject({ ...none, pnrId: null })
    expect(findUnique).not.toHaveBeenCalled()

    findUnique.mockResolvedValue(null)
    await expect(port.get('pnr-gone')).resolves.toMatchObject({ ...none, pnrId: 'pnr-gone' })
  })
})
