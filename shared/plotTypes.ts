/** Structured cello.plot kinds (+ native image capture). */
export type PlotKind =
  | 'bar'
  | 'line'
  | 'scatter'
  | 'hist'
  | 'density'
  | 'box'
  | 'violin'
  | 'heatmap'
  | 'image'

export type PlotThemeName = 'cello' | 'minimal'

/** One series for multi-series bar/line/scatter helpers. */
export interface PlotSeries {
  name?: string
  labels?: string[]
  values?: number[]
  x?: number[]
  y?: number[]
  color?: string
}

/** Named sample groups for box / violin. */
export interface PlotGroup {
  name: string
  values: number[]
}

/** Small multiples — same parent kind, local data. */
export interface PlotFacet {
  title?: string
  labels: string[]
  values: number[]
  x?: number[]
  y?: number[]
  groups?: PlotGroup[]
  matrix?: number[][]
  xLabels?: string[]
  yLabels?: string[]
}
