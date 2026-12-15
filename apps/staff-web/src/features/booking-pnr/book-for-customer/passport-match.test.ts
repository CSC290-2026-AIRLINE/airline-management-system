import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { maskedPassportMatchesTyped, passportMatchesSaved } from './passport-match.ts'

describe('passportMatchesSaved', () => {
  it('matches an untouched masked passport, ignoring spaces and dashes', () => {
    assert.equal(passportMatchesSaved('•••• 2345', '•••• 2345'), true)
    assert.equal(passportMatchesSaved('•••• 2345', '••••-2345'), true)
  })

  it('does not match a full passport that shares only the last four characters with a masked one', () => {
    assert.equal(passportMatchesSaved('•••• 2345', 'AB2345'), false)
    assert.equal(passportMatchesSaved('•••• 2345', 'ZZ2345'), false)
  })

  it('matches an unmasked passport ignoring spaces, dashes and case', () => {
    assert.equal(passportMatchesSaved('ab-1234', 'AB 1234'), true)
    assert.equal(passportMatchesSaved('AB-1234', 'AB-1235'), false)
  })

  it('only matches an empty saved passport with an empty typed one', () => {
    assert.equal(passportMatchesSaved('', '  '), true)
    assert.equal(passportMatchesSaved('', 'AB2345'), false)
    assert.equal(passportMatchesSaved('AB2345', ''), false)
  })
})

describe('maskedPassportMatchesTyped', () => {
  it('matches a full typed passport to a masked saved one with the same last four characters', () => {
    assert.equal(maskedPassportMatchesTyped('•••• 2345', 'AB2345'), true)
    assert.equal(maskedPassportMatchesTyped('•••• 2345', 'ab-2345'), true)
    assert.equal(maskedPassportMatchesTyped('•••• 2345', 'ZZ2345'), true)
  })

  it('rejects different last four characters and masked typed values', () => {
    assert.equal(maskedPassportMatchesTyped('•••• 2345', 'AB9999'), false)
    assert.equal(maskedPassportMatchesTyped('•••• 2345', '•••• 2345'), false)
    assert.equal(maskedPassportMatchesTyped('AB2345', 'AB2345'), false)
  })
})
