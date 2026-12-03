import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Cell } from '../types.ts'
import {
  artifactScopeIds,
  preferredOutputPanel,
  cellIndexLabel,
  childrenOf,
  codeCellsInOrder,
  cellNavSequence,
  expandAncestors,
  groupSummary,
  neighborInPipeline,
  pipelineNavCells,
  insertCellAfter,
  moveCellAmongSiblings,
  normalizeCellHierarchy,
  removeCellTree,
  toggleGroupCollapsed,
  visibleCells,
} from './cellGroups.ts'

function cell(
  partial: Partial<Cell> & Pick<Cell, 'id' | 'name'> & { kind?: Cell['kind'] },
): Cell {
  return {
    code: '',
    kind: 'code',
    parentId: null,
    collapsed: false,
    status: 'idle',
    explanation: '',
    comments: [],
    ...partial,
  }
}

describe('cell groups', () => {
  it('normalizes children under their group and drops bad parents', () => {
    const cells = normalizeCellHierarchy([
      cell({ id: 'c1', name: 'Loose', code: '1' }),
      cell({ id: 'g1', name: 'Cleaning', kind: 'group' }),
      cell({ id: 'c2', name: 'Drop NA', code: 'na', parentId: 'g1' }),
      cell({ id: 'c3', name: 'Orphan', code: 'x', parentId: 'missing' }),
      cell({ id: 'c4', name: 'Fill', code: 'fill', parentId: 'g1' }),
    ])
    assert.deepEqual(
      cells.map((item) => item.id),
      ['c1', 'g1', 'c2', 'c4', 'c3'],
    )
    assert.equal(cells.find((item) => item.id === 'c3')?.parentId, null)
    assert.equal(childrenOf(cells, 'g1').map((item) => item.id).join(','), 'c2,c4')
  })

  it('summarizes group contents and indexes subcells', () => {
    const cells = normalizeCellHierarchy([
      cell({ id: 'g1', name: 'Data Cleaning', kind: 'group' }),
      cell({ id: 'a', name: 'Remove NAs', parentId: 'g1', code: 'a' }),
      cell({ id: 'b', name: 'Fill dates', parentId: 'g1', code: 'b' }),
      cell({ id: 'g2', name: 'Plotting', kind: 'group' }),
      cell({ id: 'c', name: 'Histogram', parentId: 'g2', code: 'c' }),
    ])
    assert.equal(groupSummary(cells, 'g1'), 'Remove NAs · Fill dates')
    assert.equal(cellIndexLabel(cells, 'g1'), '1')
    assert.equal(cellIndexLabel(cells, 'a'), '1.1')
    assert.equal(cellIndexLabel(cells, 'c'), '2.1')
  })

  it('inserts subcells into a group and moves siblings', () => {
    let cells = normalizeCellHierarchy([
      cell({ id: 'g1', name: 'Stage', kind: 'group' }),
      cell({ id: 'a', name: 'A', parentId: 'g1', code: 'a' }),
    ])
    cells = insertCellAfter(
      cells,
      cell({ id: 'b', name: 'B', code: 'b' }),
      'g1',
    )
    assert.deepEqual(
      childrenOf(cells, 'g1').map((item) => item.id),
      ['a', 'b'],
    )
    cells = moveCellAmongSiblings(cells, 'b', -1)
    assert.deepEqual(
      childrenOf(cells, 'g1').map((item) => item.id),
      ['b', 'a'],
    )
  })

  it('collapses children from visible navigation and deletes group trees', () => {
    const cells = normalizeCellHierarchy([
      cell({ id: 'g1', name: 'Stage', kind: 'group' }),
      cell({ id: 'a', name: 'A', parentId: 'g1', code: 'a' }),
      cell({ id: 'top', name: 'Top', code: 't' }),
    ])
    const collapsed = toggleGroupCollapsed(cells, 'g1')
    assert.deepEqual(
      visibleCells(collapsed).map((item) => item.id),
      ['g1', 'top'],
    )
    const expanded = expandAncestors(collapsed, 'a')
    assert.equal(expanded.find((item) => item.id === 'g1')?.collapsed, false)
    assert.deepEqual(
      visibleCells(expanded).map((item) => item.id),
      ['g1', 'a', 'top'],
    )
    const removed = removeCellTree(collapsed, 'g1')
    assert.deepEqual(
      codeCellsInOrder(removed).map((item) => item.id),
      ['top'],
    )
  })

  it('cellNavSequence expands a collapsed parent so prev/next index is real', () => {
    const cells = normalizeCellHierarchy([
      cell({ id: 'top', name: 'Top', code: 't' }),
      cell({ id: 'g1', name: 'Stage', kind: 'group', collapsed: true }),
      cell({ id: 'a', name: 'A', parentId: 'g1', code: 'a' }),
      cell({ id: 'b', name: 'B', parentId: 'g1', code: 'b' }),
      cell({ id: 'end', name: 'End', code: 'e' }),
    ])
    // Naive visible findIndex pretends the hidden child is index 0.
    assert.equal(visibleCells(cells).findIndex((item) => item.id === 'b'), -1)

    const nav = cellNavSequence(cells, 'b')
    assert.equal(nav.cells.find((item) => item.id === 'g1')?.collapsed, false)
    // Expanded stage: pipeline walks subcells, not the stage shell.
    assert.deepEqual(
      nav.nav.map((item) => item.id),
      ['top', 'a', 'b', 'end'],
    )
    assert.equal(nav.index, 2)
    assert.equal(nav.nav[nav.index - 1]?.id, 'a')
    assert.equal(nav.nav[nav.index + 1]?.id, 'end')
  })

  it('pipeline nav enters unfolded subcells instead of jumping stages', () => {
    const expanded = normalizeCellHierarchy([
      cell({ id: 'top', name: 'Top', code: 't' }),
      cell({ id: 'g1', name: 'Stage', kind: 'group', collapsed: false }),
      cell({ id: 'a', name: 'A', parentId: 'g1', code: 'a' }),
      cell({ id: 'b', name: 'B', parentId: 'g1', code: 'b' }),
      cell({ id: 'end', name: 'End', code: 'e' }),
    ])
    assert.deepEqual(
      pipelineNavCells(expanded).map((item) => item.id),
      ['top', 'a', 'b', 'end'],
    )
    assert.equal(neighborInPipeline(expanded, 'top', 1), 'a')
    assert.equal(neighborInPipeline(expanded, 'a', 1), 'b')
    assert.equal(neighborInPipeline(expanded, 'b', 1), 'end')
    assert.equal(neighborInPipeline(expanded, 'g1', 1), 'a')
    assert.equal(neighborInPipeline(expanded, 'g1', -1), 'top')

    const collapsed = toggleGroupCollapsed(expanded, 'g1')
    assert.deepEqual(
      pipelineNavCells(collapsed).map((item) => item.id),
      ['top', 'g1', 'end'],
    )
    assert.equal(neighborInPipeline(collapsed, 'top', 1), 'g1')
    assert.equal(neighborInPipeline(collapsed, 'g1', 1), 'end')
  })

  it('scopes panel artifacts to stage children', () => {
    const cells = normalizeCellHierarchy([
      cell({ id: 'g1', name: 'Stage', kind: 'group' }),
      cell({ id: 'a', name: 'A', parentId: 'g1', code: 'a' }),
      cell({ id: 'b', name: 'B', parentId: 'g1', code: 'b' }),
      cell({ id: 'top', name: 'Top', code: 't' }),
    ])
    assert.deepEqual(artifactScopeIds(cells, 'g1'), ['a', 'b'])
    assert.deepEqual(artifactScopeIds(cells, 'a'), ['a'])
    assert.deepEqual(artifactScopeIds(cells, 'top'), ['top'])
  })

  it('prefers Plot when a cell has both plot and table artifacts', () => {
    // Demo 5.1: cello.load fills Data while base plot() fills Plot.
    assert.equal(
      preferredOutputPanel({
        currentPanel: 'data',
        hasPlot: true,
        hasTable: true,
        hasConsole: true,
      }),
      'plot',
    )
    assert.equal(
      preferredOutputPanel({
        currentPanel: 'console',
        hasPlot: false,
        hasTable: true,
        hasConsole: true,
      }),
      'data',
    )
    assert.equal(
      preferredOutputPanel({
        currentPanel: 'flow',
        hasPlot: true,
        hasTable: true,
        hasConsole: false,
      }),
      'flow',
    )
  })
})
