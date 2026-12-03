import type {
  PlotFacet,
  PlotGroup,
  PlotKind,
  PlotSeries,
  PlotThemeName,
} from './plotTypes.ts'

const STRUCTURED_KINDS: PlotKind[] = [
  'bar',
  'line',
  'scatter',
  'hist',
  'density',
  'box',
  'violin',
  'heatmap',
]

export function parsePlotKind(raw: unknown): PlotKind {
  if (typeof raw !== 'string') return 'bar'
  if (raw === 'image') return 'image'
  if ((STRUCTURED_KINDS as string[]).includes(raw)) return raw as PlotKind
  return 'bar'
}

export function parsePlotTheme(raw: unknown): PlotThemeName | undefined {
  if (raw === 'cello' || raw === 'minimal') return raw
  return undefined
}

function asStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((v) => String(v))
}

function asNumberArray(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  return raw.map((v) => {
    const n = typeof v === 'number' ? v : Number(v)
    return Number.isFinite(n) ? n : 0
  })
}

function asOptionalNumberArray(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return asNumberArray(raw)
}

function asOptionalStringArray(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  return asStringArray(raw)
}

function parseSeries(raw: unknown): PlotSeries[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: PlotSeries[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const series: PlotSeries = {}
    if (typeof row.name === 'string' && row.name.trim()) series.name = row.name.trim()
    if (typeof row.color === 'string' && row.color.trim()) series.color = row.color.trim()
    const labels = asOptionalStringArray(row.labels)
    const values = asOptionalNumberArray(row.values)
    const x = asOptionalNumberArray(row.x)
    const y = asOptionalNumberArray(row.y)
    if (labels) series.labels = labels
    if (values) series.values = values
    if (x) series.x = x
    if (y) series.y = y
    out.push(series)
  }
  return out.length > 0 ? out : undefined
}

function parseGroups(raw: unknown): PlotGroup[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: PlotGroup[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const name =
      typeof row.name === 'string' && row.name.trim()
        ? row.name.trim()
        : `Group ${out.length + 1}`
    const values = asNumberArray(row.values)
    if (values.length === 0) continue
    out.push({ name, values })
  }
  return out.length > 0 ? out : undefined
}

function parseMatrix(raw: unknown): number[][] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: number[][] = []
  for (const row of raw) {
    if (!Array.isArray(row)) return undefined
    out.push(asNumberArray(row))
  }
  return out.length > 0 ? out : undefined
}

function parseFacets(raw: unknown): PlotFacet[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const out: PlotFacet[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const labels = asStringArray(row.labels)
    const values = asNumberArray(row.values)
    const x = asOptionalNumberArray(row.x)
    const y = asOptionalNumberArray(row.y)
    const groups = parseGroups(row.groups)
    const matrix = parseMatrix(row.matrix)
    const title =
      typeof row.title === 'string' && row.title.trim() ? row.title.trim() : undefined
    if (
      (labels.length > 0 && labels.length === values.length) ||
      (x && y && x.length === y.length && x.length > 0) ||
      (values.length > 0 && (!labels.length || labels.length === values.length)) ||
      groups ||
      matrix
    ) {
      out.push({
        title,
        labels,
        values,
        x,
        y,
        groups,
        matrix,
        xLabels: asOptionalStringArray(row.xLabels),
        yLabels: asOptionalStringArray(row.yLabels),
      })
    }
  }
  return out.length > 0 ? out : undefined
}

export interface NormalizedPlotFields {
  title: string
  kind: PlotKind
  labels: string[]
  values: number[]
  imageData?: string
  x?: number[]
  y?: number[]
  series?: PlotSeries[]
  groups?: PlotGroup[]
  matrix?: number[][]
  xLabels?: string[]
  yLabels?: string[]
  xLabel?: string
  yLabel?: string
  colors?: string[]
  theme?: PlotThemeName
  legend?: boolean
  bins?: number
  facets?: PlotFacet[]
}

/** Normalize a raw cello.plot / kernel plot object (structured or image). */
export function normalizePlotFields(
  raw: Record<string, unknown>,
): NormalizedPlotFields | null {
  const title =
    typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : 'Plot'
  const kind = parsePlotKind(raw.kind)
  const imageData =
    typeof raw.imageData === 'string' && raw.imageData.startsWith('data:image/')
      ? raw.imageData
      : undefined

  if (kind === 'image') {
    if (!imageData) return null
    return {
      title,
      kind: 'image',
      labels: [],
      values: [],
      imageData,
    }
  }

  const labels = asStringArray(raw.labels)
  const values = asNumberArray(raw.values)
  const x = asOptionalNumberArray(raw.x)
  const y = asOptionalNumberArray(raw.y)
  const series = parseSeries(raw.series)
  const groups = parseGroups(raw.groups)
  const matrix = parseMatrix(raw.matrix)
  const facets = parseFacets(raw.facets)
  const xLabels = asOptionalStringArray(raw.xLabels)
  const yLabels = asOptionalStringArray(raw.yLabels)
  const colors = asOptionalStringArray(raw.colors)
  const theme = parsePlotTheme(raw.theme)
  const xLabel =
    typeof raw.xLabel === 'string' && raw.xLabel.trim() ? raw.xLabel.trim() : undefined
  const yLabel =
    typeof raw.yLabel === 'string' && raw.yLabel.trim() ? raw.yLabel.trim() : undefined
  const legend = typeof raw.legend === 'boolean' ? raw.legend : undefined
  const binsRaw = typeof raw.bins === 'number' ? raw.bins : Number(raw.bins)
  const bins = Number.isFinite(binsRaw) && binsRaw > 0 ? Math.floor(binsRaw) : undefined

  const hasXY = Boolean(x && y && x.length === y.length && x.length > 0)
  const hasLabelValues = labels.length > 0 && labels.length === values.length
  const hasValuesOnly = values.length > 0
  const hasSeries = Boolean(series && series.length > 0)
  const hasGroups = Boolean(groups && groups.length > 0)
  const hasMatrix = Boolean(matrix && matrix.length > 0)
  const hasFacets = Boolean(facets && facets.length > 0)

  const ok =
    kind === 'bar' || kind === 'line'
      ? hasLabelValues || hasSeries || hasFacets
      : kind === 'scatter'
        ? hasXY || hasSeries || hasFacets
        : kind === 'hist' || kind === 'density'
          ? hasValuesOnly || hasSeries || hasFacets
          : kind === 'box' || kind === 'violin'
            ? hasGroups || hasFacets
            : kind === 'heatmap'
              ? hasMatrix || hasFacets
              : false

  if (!ok) return null

  const safeLabels = hasLabelValues ? labels : labels.length === values.length ? labels : []
  const safeValues = hasLabelValues || hasValuesOnly ? values : []

  return {
    title,
    kind,
    labels: safeLabels,
    values: safeValues,
    x: hasXY ? x : undefined,
    y: hasXY ? y : undefined,
    series,
    groups,
    matrix,
    xLabels,
    yLabels,
    xLabel,
    yLabel,
    colors,
    theme,
    legend,
    bins,
    facets,
  }
}
