import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { normalizeResult } from './normalizeKernelResult.ts'

describe('normalizeResult plot payloads', () => {
  it('accepts native image plots with data URLs', () => {
    const result = normalizeResult({
      logs: [],
      env: [],
      plot: {
        title: 'Plot',
        kind: 'image',
        imageData: 'data:image/png;base64,aaa',
        labels: [],
        values: [],
        cellId: 'c1',
      },
    })
    assert.equal(result.plot?.kind, 'image')
    assert.equal(result.plot?.imageData, 'data:image/png;base64,aaa')
    assert.deepEqual(result.plot?.labels, [])
    assert.deepEqual(result.plot?.values, [])
    assert.equal(result.plot?.cellId, 'c1')
  })

  it('rejects image plots without a data URL', () => {
    const result = normalizeResult({
      logs: [],
      env: [],
      plot: {
        kind: 'image',
        imageData: 'http://example.com/x.png',
        labels: [],
        values: [],
      },
    })
    assert.equal(result.plot, null)
  })

  it('still accepts structured cello.plot bar/line payloads', () => {
    const result = normalizeResult({
      logs: [],
      env: [],
      plot: {
        title: 'Monthly',
        kind: 'line',
        labels: ['a', 'b'],
        values: [1, 2],
      },
    })
    assert.equal(result.plot?.kind, 'line')
    assert.deepEqual(result.plot?.labels, ['a', 'b'])
    assert.deepEqual(result.plot?.values, [1, 2])
    assert.equal(result.plot?.imageData, undefined)
  })

  it('accepts expanded structured kinds through the host normalizer', () => {
    const scatter = normalizeResult({
      logs: [],
      env: [],
      plot: {
        title: 'Scatter',
        kind: 'scatter',
        x: [1, 2],
        y: [3, 4],
        xLabel: 'x',
        theme: 'cello',
      },
    })
    assert.equal(scatter.plot?.kind, 'scatter')
    assert.deepEqual(scatter.plot?.x, [1, 2])
    assert.equal(scatter.plot?.theme, 'cello')

    const box = normalizeResult({
      logs: [],
      env: [],
      plot: {
        kind: 'box',
        groups: [{ name: 'A', values: [1, 2, 3] }],
      },
    })
    assert.equal(box.plot?.kind, 'box')
    assert.equal(box.plot?.groups?.[0]?.name, 'A')

    const heat = normalizeResult({
      logs: [],
      env: [],
      plot: {
        kind: 'heatmap',
        matrix: [
          [1, 0],
          [0, 1],
        ],
      },
    })
    assert.equal(heat.plot?.kind, 'heatmap')
    assert.equal(heat.plot?.matrix?.length, 2)
  })
})
