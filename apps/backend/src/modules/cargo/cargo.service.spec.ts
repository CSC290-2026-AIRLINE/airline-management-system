import { ConflictException } from '@nestjs/common'
import { plainToInstance } from 'class-transformer'
import { validateSync } from 'class-validator'
import type { DbService } from '@backend/db/db.service'
import { CargoService } from './cargo.service'
import { CreateCommodityTypeDto } from './dto/create-commodity-type.dto'
import { UpdateCommodityTypeDto } from './dto/update-commodity-type.dto'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const general = { id: 'type-1', code: 'GEN', handling_class: 'general' }

function makeDb() {
  return {
    cargo_commodity_type: {
      findUnique: jest.fn().mockResolvedValue(general),
      update: jest.fn().mockImplementation(({ data }: { data: object }) => Promise.resolve({ ...general, ...data })),
    },
    cargo_booking: { count: jest.fn().mockResolvedValue(0) },
  }
}

describe('CargoService commodity type handling class', () => {
  it('refuses to change the handling class of a type that has bookings', async () => {
    const db = makeDb()
    db.cargo_booking.count.mockResolvedValue(3)
    const service = new CargoService(db as unknown as DbService)
    await expect(service.updateCommodityType('type-1', { handling_class: 'perishable' })).rejects.toMatchObject({
      response: { error: { code: 'HANDLING_CLASS_IN_USE' } },
    })
    expect(db.cargo_commodity_type.update).not.toHaveBeenCalled()
  })

  it('changes the class of a type with no bookings', async () => {
    const db = makeDb()
    const service = new CargoService(db as unknown as DbService)
    await expect(service.updateCommodityType('type-1', { handling_class: 'perishable' })).resolves.toMatchObject({
      handling_class: 'perishable',
    })
    expect(db.cargo_booking.count).toHaveBeenCalledWith({ where: { commodity_type_id: 'type-1' } })
  })

  it('does not look for bookings when the class is unchanged', async () => {
    const db = makeDb()
    const service = new CargoService(db as unknown as DbService)
    await service.updateCommodityType('type-1', { handling_class: 'general', name: 'General cargo' })
    expect(db.cargo_booking.count).not.toHaveBeenCalled()
  })

  it('maps a foreign key violation from a booking made meanwhile to the same 409', async () => {
    const db = makeDb()
    db.cargo_commodity_type.update.mockRejectedValue(Object.assign(new Error('fk'), { code: 'P2003' }))
    const service = new CargoService(db as unknown as DbService)
    const result = service.updateCommodityType('type-1', { handling_class: 'perishable' })
    await expect(result).rejects.toBeInstanceOf(ConflictException)
    await expect(result).rejects.toMatchObject({ response: { error: { code: 'HANDLING_CLASS_IN_USE' } } })
  })

  it('rejects an unknown handling class at the DTO boundary', () => {
    const create = plainToInstance(CreateCommodityTypeDto, {
      name: 'Gold',
      code: 'VAL',
      handling_class: 'valuable',
      min_weight_kg: 1,
      max_weight_kg: 10,
      max_piece_weight_kg: 5,
    })
    expect(validateSync(create).map((e) => e.property)).toEqual(['handling_class'])
    expect(validateSync(plainToInstance(UpdateCommodityTypeDto, { handling_class: 'valuable' })).map((e) => e.property)).toEqual([
      'handling_class',
    ])
    expect(validateSync(plainToInstance(UpdateCommodityTypeDto, { handling_class: 'live_animal' }))).toEqual([])
  })
})
