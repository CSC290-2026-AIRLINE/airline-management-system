import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { paymentAttemptIsDead, paymentResultMessage } from './payment-result.ts'

describe('paymentAttemptIsDead', () => {
  it('clears the key after terminal unpaid statuses', () => {
    for (const status of ['failed', 'voided', 'expired', 'cancelled', 'reversed']) {
      assert.equal(paymentAttemptIsDead(status), true, status)
    }
  })

  it('keeps the key while a payment can still be retried or is processing', () => {
    for (const status of ['created', 'authorised', 'processing', 'captured', '']) {
      assert.equal(paymentAttemptIsDead(status), false, status)
    }
  })
})

describe('paymentResultMessage', () => {
  it('only says the customer was not charged for genuinely unpaid terminal statuses', () => {
    assert.match(paymentResultMessage('failed'), /not charged/)
    assert.match(paymentResultMessage('voided'), /not charged/)
    assert.match(paymentResultMessage('expired'), /not charged/)
    assert.doesNotMatch(paymentResultMessage('failed'), /could not be completed/)
  })

  it('shows processing and other real statuses without claiming a charge did not happen', () => {
    assert.match(paymentResultMessage('authorised'), /authorised.*processing/i)
    assert.match(paymentResultMessage('processing'), /processing/i)
    assert.match(paymentResultMessage('created'), /pending/i)
    assert.match(paymentResultMessage('reversed'), /reversed/i)
    assert.doesNotMatch(paymentResultMessage('authorised'), /not charged/i)
    assert.doesNotMatch(paymentResultMessage('processing'), /not charged/i)
  })

  it('includes an unknown status instead of hiding it', () => {
    assert.match(paymentResultMessage('mystery'), /mystery/)
  })
})
