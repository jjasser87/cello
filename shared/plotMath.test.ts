import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { boxStats, densityCurve, histogramBins } from './plotMath.ts'

describe('histogramBins', () => {
  it('bins values into counts', () => {
    const bins = histogramBins([1, 1, 2, 3, 3, 3], 3)
    assert.equal(bins.length, 3)
    assert.equal(bins.reduce((s, b) => s + b.count, 0), 6)
  })
})

describe('densityCurve', () => {
  it('returns a smooth curve', () => {
    const curve = densityCurve([1, 2, 2, 3], 32)
    assert.equal(curve.x.length, 32)
    assert.equal(curve.y.length, 32)
    assert.ok(curve.y.every((v) => v >= 0))
  })
})

describe('boxStats', () => {
  it('computes quartiles and outliers', () => {
    const stats = boxStats([1, 2, 3, 4, 5, 100])
    assert.ok(stats)
    assert.equal(stats!.median, 3.5)
    assert.ok(stats!.outliers.includes(100))
  })
})
