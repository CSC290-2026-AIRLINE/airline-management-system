import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { EMPTY_CREW_FORM, validateCrewForm } from './crew-form.ts'

describe('validateCrewForm contact details', () => {
  const form = {
    ...EMPTY_CREW_FORM,
    firstName: 'Chai',
    lastName: 'Boonma',
    employeeNo: 'DEMO019',
    role: 'Flight Police' as const,
    licenceNumber: 'LIC-D0019',
    licenceExpiresOn: '2030-12-31',
    email: 'chai.b@flython.test',
    phone: '+66 81 234 5678',
  }

  it('requires an email, because roster emails are sent there', () => {
    for (const email of [null, '', '   ']) assert.equal(validateCrewForm({ ...form, email }).email, 'Required.')
  })

  it('refuses an address that is not an email, and accepts one with spaces around it', () => {
    assert.equal(validateCrewForm({ ...form, email: 'nope' }).email, 'Enter a valid email address.')
    assert.equal(validateCrewForm({ ...form, email: ' chai.b@flython.test ' }).email, undefined)
  })

  it('requires a phone number, so Ops can call the crew member, in the same format the backend accepts', () => {
    for (const phone of [null, '', '   ']) assert.equal(validateCrewForm({ ...form, phone }).phone, 'Required.')
    for (const phone of ['call me', '12345', '(--) ----']) assert.equal(validateCrewForm({ ...form, phone }).phone, 'Enter a phone number.')
    for (const phone of ['081-234-5678', '(02) 123 4567', ' +6681234567 '])
      assert.equal(validateCrewForm({ ...form, phone }).phone, undefined)
  })
})
