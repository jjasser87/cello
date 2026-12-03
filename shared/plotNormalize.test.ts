import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { normalizePlotFields, parsePlotKind } from './plotNormalize.ts'

describe('parsePlotKind', () => {
  it('accepts expanded structured kinds', () => {
    for (const kind of [
      'bar',
      'line',
      'scatter',
      'hist',
      'density',
      'box',
      'violin',
      'heatmap',
      'image',
    ]) {
      assert.equal(parsePlotKind(kind), kind)
    }
  })

  it('falls back unknown kinds to bar', () => {
    assert.equal(parsePlotKind('nope'), 'bar')
  })
})

describe('normalizePlotFields', () => {
  it('keeps legacy bar/line payloads', () => {
    const bar = normalizePlotFields({
      title: 'Monthly',
      kind: 'bar',
      labels: ['a', 'b'],
      values: [1, 2],
    })
    assert.equal(bar?.kind, 'bar')
    assert.deepEqual(bar?.labels, ['a', 'b'])
    assert.deepEqual(bar?.values, [1, 2])
  })

  it('accepts scatter x/y', () => {
    const scatter = normalizePlotFields({
      kind: 'scatter',
      x: [1, 2, 3],
      y: [3, 2, 9],
      xLabel: 'x',
      yLabel: 'y',
      theme: 'cello',
    })
    assert.equal(scatter?.kind, 'scatter')
    assert.deepEqual(scatter?.x, [1, 2, 3])
    assert.deepEqual(scatter?.y, [3, 2, 9])
    assert.equal(scatter?.xLabel, 'x')
    assert.equal(scatter?.theme, 'cello')
  })

  it('accepts hist values and bins', () => {
    const hist = normalizePlotFields({
      kind: 'hist',
      values: [1, 2, 2, 3, 5],
      bins: 4,
    })
    assert.equal(hist?.kind, 'hist')
    assert.equal(hist?.bins, 4)
    assert.equal(hist?.values.length, 5)
  })

  it('accepts box groups', () => {
    const box = normalizePlotFields({
      kind: 'box',
      groups: [
        { name: 'A', values: [1, 2, 3] },
        { name: 'B', values: [4, 5] },
      ],
    })
    assert.equal(box?.kind, 'box')
    assert.equal(box?.groups?.length, 2)
    assert.equal(box?.groups?.[0]?.name, 'A')
  })

  it('accepts heatmap matrix', () => {
    const heat = normalizePlotFields({
      kind: 'heatmap',
      matrix: [
        [1, 2],
        [3, 4],
      ],
      xLabels: ['c1', 'c2'],
      yLabels: ['r1', 'r2'],
    })
    assert.equal(heat?.kind, 'heatmap')
    assert.deepEqual(heat?.matrix, [
      [1, 2],
      [3, 4],
    ])
  })

  it('accepts multi-series and facets', () => {
    const multi = normalizePlotFields({
      kind: 'line',
      labels: ['a', 'b'],
      series: [
        { name: 'North', values: [1, 2] },
        { name: 'South', values: [3, 4], color: '#c48a3a' },
      ],
      legend: true,
    })
    assert.equal(multi?.series?.length, 2)
    assert.equal(multi?.legend, true)

    const facets = normalizePlotFields({
      kind: 'bar',
      facets: [
        { title: 'N', labels: ['a'], values: [1] },
        { title: 'S', labels: ['a'], values: [2] },
      ],
    })
    assert.equal(facets?.facets?.length, 2)
  })

  it('rejects incomplete payloads', () => {
    assert.equal(normalizePlotFields({ kind: 'scatter', x: [1] }), null)
    assert.equal(normalizePlotFields({ kind: 'box' }), null)
    assert.equal(normalizePlotFields({ kind: 'heatmap', matrix: [] }), null)
  })
})
