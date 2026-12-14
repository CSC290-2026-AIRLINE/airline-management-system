import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pageNumbers, typedPage } from './pageNumbers.ts'

describe('pageNumbers', () => {
  it('shows every page when there are few', () => {
    assert.deepEqual(pageNumbers(1, 1), [1])
    assert.deepEqual(pageNumbers(1, 7), [1, 2, 3, 4, 5, 6, 7])
  })

  it('shows both ends, and the pages around the current one', () => {
    assert.deepEqual(pageNumbers(1, 14), [1, 2, 3, '…', 12, 13, 14])
    assert.deepEqual(pageNumbers(3, 14), [1, 2, 3, 4, '…', 12, 13, 14])
    assert.deepEqual(pageNumbers(8, 14), [1, 2, 3, '…', 7, 8, 9, '…', 12, 13, 14])
    assert.deepEqual(pageNumbers(14, 14), [1, 2, 3, '…', 12, 13, 14])
  })
})

describe('typedPage', () => {
  it('keeps a typed number within the pages there are', () => {
    assert.equal(typedPage(' 60 ', 114), 60)
    assert.equal(typedPage('0', 114), 1)
    assert.equal(typedPage('999', 114), 114)
  })

  it('ignores anything that is not a whole number', () => {
    for (const text of ['', 'abc', '-3', '2.5']) assert.equal(typedPage(text, 114), null)
  })
})
