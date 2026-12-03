import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  decorateHistoryDiff,
  historyCodeDiffFromRestore,
} from './historyDiff.ts'

describe('decorateHistoryDiff', () => {
  it('marks added lines in the restored document', () => {
    const dec = decorateHistoryDiff('a\nb', 'a\nx\nb')
    assert.deepEqual(dec.lineKinds, ['same', 'add', 'same'])
    assert.deepEqual(dec.removals, [])
  })

  it('anchors removals before the next surviving line', () => {
    const dec = decorateHistoryDiff('a\ngone\nb', 'a\nb')
    assert.deepEqual(dec.lineKinds, ['same', 'same'])
    assert.deepEqual(dec.removals, [{ beforeLine: 1, texts: ['gone'] }])
  })

  it('treats remove+add pairs as changed lines', () => {
    const dec = decorateHistoryDiff('a\nold\nc', 'a\nnew\nc')
    assert.deepEqual(dec.lineKinds, ['same', 'change', 'same'])
    assert.deepEqual(dec.removals, [])
  })

  it('keeps leftover deletes when more removes than adds', () => {
    const dec = decorateHistoryDiff('a\nx\ny\nb', 'a\nz\nb')
    assert.deepEqual(dec.lineKinds, ['same', 'change', 'same'])
    assert.deepEqual(dec.removals, [{ beforeLine: 2, texts: ['y'] }])
  })

  it('anchors trailing deletes at EOF', () => {
    const dec = decorateHistoryDiff('a\nb\nc', 'a\nb')
    assert.deepEqual(dec.lineKinds, ['same', 'same'])
    assert.deepEqual(dec.removals, [{ beforeLine: 2, texts: ['c'] }])
  })
})

describe('historyCodeDiffFromRestore', () => {
  it('returns null when source is unchanged or missing', () => {
    assert.equal(historyCodeDiffFromRestore('c1', 'x', 'x'), null)
    assert.equal(historyCodeDiffFromRestore('c1', 'x', null), null)
    assert.equal(historyCodeDiffFromRestore('c1', 'x', undefined), null)
  })

  it('returns a payload when restore changes code', () => {
    assert.deepEqual(historyCodeDiffFromRestore('c1', 'old', 'new'), {
      cellId: 'c1',
      before: 'old',
      after: 'new',
    })
  })
})
