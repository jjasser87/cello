/** Lightweight chart math for structured cello.plot renderers (no deps). */

export function finiteNumbers(values: unknown[]): number[] {
  const out: number[] = []
  for (const value of values) {
    const n = typeof value === 'number' ? value : Number(value)
    if (Number.isFinite(n)) out.push(n)
  }
  return out
}

export function extent(values: number[], padZero = false): { min: number; max: number; span: number } {
  if (values.length === 0) return { min: 0, max: 1, span: 1 }
  let min = Math.min(...values)
  let max = Math.max(...values)
  if (padZero) {
    min = Math.min(0, min)
    max = Math.max(0, max)
  }
  const span = max - min || 1
  return { min, max, span }
}

export interface HistBin {
  label: string
  mid: number
  count: number
  x0: number
  x1: number
}

export function histogramBins(values: number[], bins = 10): HistBin[] {
  const clean = finiteNumbers(values)
  if (clean.length === 0) return []
  const n = Math.max(1, Math.min(60, Math.floor(bins) || 10))
  let min = Math.min(...clean)
  let max = Math.max(...clean)
  if (min === max) {
    min -= 0.5
    max += 0.5
  }
  const width = (max - min) / n
  const counts = Array.from({ length: n }, () => 0)
  for (const v of clean) {
    let idx = Math.floor((v - min) / width)
    if (idx >= n) idx = n - 1
    if (idx < 0) idx = 0
    counts[idx]! += 1
  }
  return counts.map((count, i) => {
    const x0 = min + i * width
    const x1 = x0 + width
    const mid = (x0 + x1) / 2
    return {
      label: formatTick(mid),
      mid,
      count,
      x0,
      x1,
    }
  })
}

export function formatTick(n: number): string {
  if (!Number.isFinite(n)) return ''
  const abs = Math.abs(n)
  if (abs !== 0 && (abs < 0.01 || abs >= 1000)) return n.toExponential(1)
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(abs >= 10 ? 1 : 2).replace(/\.?0+$/, '')
}

/** Gaussian KDE sampled on a regular grid. */
export function densityCurve(
  values: number[],
  points = 64,
): { x: number[]; y: number[] } {
  const clean = finiteNumbers(values)
  if (clean.length === 0) return { x: [], y: [] }
  const { min, max, span } = extent(clean)
  const n = clean.length
  const avg = clean.reduce((s, v) => s + v, 0) / Math.max(1, n)
  const std =
    Math.sqrt(clean.reduce((s, v) => s + (v - avg) ** 2, 0) / Math.max(1, n)) || span / 4
  // Silverman's rule of thumb
  const bw = 1.06 * std * n ** (-1 / 5) || span / 10
  const x: number[] = []
  const y: number[] = []
  const lo = min - bw * 2
  const hi = max + bw * 2
  const steps = Math.max(16, points)
  for (let i = 0; i < steps; i += 1) {
    const xi = lo + (i / (steps - 1)) * (hi - lo)
    let dens = 0
    for (const v of clean) {
      const z = (xi - v) / bw
      dens += Math.exp(-0.5 * z * z)
    }
    dens /= n * bw * Math.sqrt(2 * Math.PI)
    x.push(xi)
    y.push(dens)
  }
  return { x, y }
}

export interface BoxStats {
  min: number
  q1: number
  median: number
  q3: number
  max: number
  outliers: number[]
}

export function boxStats(values: number[]): BoxStats | null {
  const clean = [...finiteNumbers(values)].sort((a, b) => a - b)
  if (clean.length === 0) return null
  const q1 = quantile(clean, 0.25)
  const median = quantile(clean, 0.5)
  const q3 = quantile(clean, 0.75)
  const iqr = q3 - q1
  const fenceLo = q1 - 1.5 * iqr
  const fenceHi = q3 + 1.5 * iqr
  const inliers = clean.filter((v) => v >= fenceLo && v <= fenceHi)
  const outliers = clean.filter((v) => v < fenceLo || v > fenceHi)
  return {
    min: inliers[0] ?? clean[0]!,
    q1,
    median,
    q3,
    max: inliers[inliers.length - 1] ?? clean[clean.length - 1]!,
    outliers,
  }
}

function quantile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0]!
  const idx = (sorted.length - 1) * p
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi) return sorted[lo]!
  const w = idx - lo
  return sorted[lo]! * (1 - w) + sorted[hi]! * w
}
