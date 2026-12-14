import 'reflect-metadata'
import { validate } from 'class-validator'
import { plainToInstance } from 'class-transformer'
import { CreateAircraftTypeDto, UpdateAircraftTypeDto } from './dto/aircraft-type.dto'
import { CreateAircraftStatusDto } from './dto/aircraft.dto'

describe('Feature 9 DTO validation', () => {
  describe('aircraft type limits must be at least 1', () => {
    it('rejects zero values for physical limit fields on create with validation error', async () => {
      const dto = plainToInstance(CreateAircraftTypeDto, {
        code: 'A320-TEST',
        manufacturer: 'Airbus',
        model: 'A320',
        hold_weight_limit_kg: 0,
        max_takeoff_weight_kg: 0,
        max_range_km: 0,
        min_turnaround_minutes: 0,
        operating_cost_per_hour: 1000,
        cost_currency: 'USD',
        layout: { cabins: [] },
      })

      const errors = await validate(dto)
      const propertiesWithErrors = errors.map((e) => e.property)

      expect(propertiesWithErrors).toContain('hold_weight_limit_kg')
      expect(propertiesWithErrors).toContain('max_takeoff_weight_kg')
      expect(propertiesWithErrors).toContain('max_range_km')
      expect(propertiesWithErrors).toContain('min_turnaround_minutes')
    })

    it('accepts positive values (>= 1)', async () => {
      const dto = plainToInstance(CreateAircraftTypeDto, {
        code: 'A320-TEST',
        manufacturer: 'Airbus',
        model: 'A320',
        hold_weight_limit_kg: 1000,
        max_takeoff_weight_kg: 50000,
        max_range_km: 3000,
        min_turnaround_minutes: 45,
        operating_cost_per_hour: 1000,
        cost_currency: 'USD',
        layout: { cabins: [] },
      })

      const errors = await validate(dto)
      const fieldErrors = errors.filter((e) =>
        ['hold_weight_limit_kg', 'max_takeoff_weight_kg', 'max_range_km', 'min_turnaround_minutes'].includes(e.property),
      )
      expect(fieldErrors).toHaveLength(0)
    })

    it('rejects zero values on update as well', async () => {
      const dto = plainToInstance(UpdateAircraftTypeDto, {
        max_range_km: 0,
        hold_weight_limit_kg: 0,
      })

      const errors = await validate(dto)
      const propertiesWithErrors = errors.map((e) => e.property)

      expect(propertiesWithErrors).toContain('max_range_km')
      expect(propertiesWithErrors).toContain('hold_weight_limit_kg')
    })
  })

  describe('a grounded status requires a reason', () => {
    it('rejects status grounded when reason is missing or empty', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, {
        status: 'grounded',
        start_date: '2026-11-10',
      })

      const errors = await validate(dto)
      const reasonError = errors.find((e) => e.property === 'reason')

      expect(reasonError).toBeDefined()
      expect(reasonError?.constraints?.isNotEmpty).toContain('reason is required when status is grounded')
    })

    it('accepts status grounded when reason is provided', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, {
        status: 'grounded',
        reason: 'Hydraulic system inspection',
        start_date: '2026-11-10',
      })

      const errors = await validate(dto)
      const reasonError = errors.find((e) => e.property === 'reason')

      expect(reasonError).toBeUndefined()
    })

    it('rejects status grounded when reason is only spaces', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, {
        status: 'grounded',
        reason: '   ',
        start_date: '2026-11-10',
      })

      const errors = await validate(dto)
      const reasonError = errors.find((e) => e.property === 'reason')

      expect(reasonError?.constraints?.isNotEmpty).toBe('reason is required when status is grounded')
    })

    it('trims the reason of a grounded status', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, {
        status: 'grounded',
        reason: '  Hydraulic leak  ',
        start_date: '2026-11-10',
      })

      expect(await validate(dto)).toHaveLength(0)
      expect(dto.reason).toBe('Hydraulic leak')
    })

    it('ignores a blank reason on in_service instead of asking for a grounded reason', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, {
        status: 'in_service',
        reason: '',
        start_date: '2026-11-10',
      })

      expect(await validate(dto)).toHaveLength(0)
      expect(dto.reason).toBeUndefined()
    })

    it.each([
      ['missing', {}],
      ['null', { reason: null }],
    ])('reports only the required message when a grounded reason is %s', async (_, extra) => {
      const dto = plainToInstance(CreateAircraftStatusDto, { status: 'grounded', start_date: '2026-11-10', ...extra })

      const errors = await validate(dto)

      expect(errors.find((e) => e.property === 'reason')?.constraints).toEqual({
        isNotEmpty: 'reason is required when status is grounded',
      })
    })

    it('accepts a null reason on in_service', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, { status: 'in_service', reason: null, start_date: '2026-11-10' })

      expect(await validate(dto)).toHaveLength(0)
      expect(dto.reason).toBeUndefined()
    })

    it('allows in_service status without a reason', async () => {
      const dto = plainToInstance(CreateAircraftStatusDto, {
        status: 'in_service',
        start_date: '2026-11-10',
      })

      const errors = await validate(dto)
      const reasonError = errors.find((e) => e.property === 'reason')

      expect(reasonError).toBeUndefined()
    })
  })
})
