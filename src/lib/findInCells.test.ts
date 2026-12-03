import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findInCells, fieldLabel } from './findInCells.ts'
import type { Cell } from '../types.ts'

function cell(partial: Partial<Cell> & Pick<Cell, 'id' | 'name' | 'code'>): Cell {
  return {
    kind: 'code',
    parentId: null,
    collapsed: false,
    status: 'idle',
    explanation: '',
    comments: [],
    ...partial,
  }
}

describe('findInCells', () => {
  it('returns empty for blank query', () => {
    assert.deepEqual(
      findInCells([cell({ id: 'a', name: 'Load', code: 'x <- 1' })], '  '),
      [],
    )
  })

  it('matches code case-insensitively by default', () => {
    const cells = [cell({ id: 'a', name: 'Load', code: 'read_csv("sales.csv")' })]
    const hits = findInCells(cells, 'SALES')
    assert.equal(hits.length, 1)
    assert.equal(hits[0].field, 'code')
    assert.equal(hits[0].cellId, 'a')
    assert.match(hits[0].preview, /sales\.csv/)
  })

  it('matches cell names and explanations', () => {
    const cells = [
      cell({
        id: 'a',
        name: 'Clean salaries',
        code: 'df',
        explanation: 'Normalize pay columns.',
      }),
    ]
    const nameHits = findInCells(cells, 'salaries')
    assert.equal(nameHits.some((h) => h.field === 'name'), true)
    const explainHits = findInCells(cells, 'Normalize')
    assert.equal(explainHits.some((h) => h.field === 'explanation'), true)
  })

  it('skips group cell source by default but still searches the name', () => {
    const cells = [
      cell({
        id: 'g1',
        name: 'Data Cleaning',
        code: 'should-not-match-xyz',
        kind: 'group',
      }),
      cell({
        id: 'c1',
        name: 'step',
        code: 'xyz <- 1',
        parentId: 'g1',
      }),
    ]
    const hits = findInCells(cells, 'xyz')
    assert.equal(hits.some((h) => h.cellId === 'g1' && h.field === 'code'), false)
    assert.equal(hits.some((h) => h.cellId === 'c1' && h.field === 'code'), true)
    const nameHits = findInCells(cells, 'Cleaning')
    assert.equal(nameHits.some((h) => h.cellId === 'g1' && h.field === 'name'), true)
  })

  it('respects case-sensitive mode and hit limit', () => {
    const cells = [cell({ id: 'a', name: 'A', code: 'Foo foo FOO' })]
    assert.equal(findInCells(cells, 'foo', { ignoreCase: false }).length, 1)
    assert.equal(findInCells(cells, 'foo', { ignoreCase: true }).length, 3)
    assert.equal(findInCells(cells, 'foo', { limit: 2 }).length, 2)
  })

  it('reports 1-based line numbers for multiline code', () => {
    const cells = [cell({ id: 'a', name: 'A', code: 'a <- 1\nb <- 2\nc <- findme\n' })]
    const hits = findInCells(cells, 'findme')
    assert.equal(hits[0].line, 3)
  })
})

describe('fieldLabel', () => {
  it('labels fields for the UI', () => {
    assert.equal(fieldLabel('name'), 'Name')
    assert.equal(fieldLabel('code'), 'Code')
    assert.equal(fieldLabel('explanation'), 'Explain')
  })
})
