import { Fragment } from 'react'
import {
  boxStats,
  densityCurve,
  extent,
  formatTick,
  histogramBins,
} from '../../../shared/plotMath'
import { resolvePlotColors } from '../../../shared/plotPalette'
import type { PlotFacet, PlotGroup, PlotSpec } from '../../types'

type ChartPlot = Pick<
  PlotSpec,
  | 'title'
  | 'kind'
  | 'labels'
  | 'values'
  | 'x'
  | 'y'
  | 'series'
  | 'groups'
  | 'matrix'
  | 'xLabels'
  | 'yLabels'
  | 'xLabel'
  | 'yLabel'
  | 'colors'
  | 'theme'
  | 'legend'
  | 'bins'
  | 'facets'
>

function showLegend(plot: ChartPlot, seriesCount: number): boolean {
  if (plot.legend === false) return false
  if (plot.legend === true) return true
  return seriesCount > 1
}

function AxisLabels({ xLabel, yLabel }: { xLabel?: string; yLabel?: string }) {
  if (!xLabel && !yLabel) return null
  return (
    <div className="plot-axis-labels">
      {yLabel ? <span className="plot-y-label">{yLabel}</span> : <span />}
      {xLabel ? <span className="plot-x-label">{xLabel}</span> : <span />}
    </div>
  )
}

function Legend({
  items,
  colors,
}: {
  items: string[]
  colors: string[]
}) {
  if (items.length === 0) return null
  return (
    <div className="plot-legend" role="list">
      {items.map((name, i) => (
        <span key={`${name}-${i}`} className="plot-legend-item" role="listitem">
          <i style={{ background: colors[i % colors.length] }} />
          {name}
        </span>
      ))}
    </div>
  )
}

function facetAsPlot(parent: ChartPlot, facet: PlotFacet, index: number): ChartPlot {
  return {
    ...parent,
    title: facet.title || `${parent.title} · ${index + 1}`,
    labels: facet.labels,
    values: facet.values,
    x: facet.x,
    y: facet.y,
    groups: facet.groups,
    matrix: facet.matrix,
    xLabels: facet.xLabels ?? parent.xLabels,
    yLabels: facet.yLabels ?? parent.yLabels,
    facets: undefined,
    series: undefined,
  }
}

export function StructuredPlot({
  plot,
  large = false,
}: {
  plot: ChartPlot
  large?: boolean
}) {
  if (plot.facets && plot.facets.length > 0) {
    return (
      <div className={`plot-facets${large ? ' is-expanded' : ''}`}>
        {plot.facets.map((facet, index) => (
          <div key={index} className="plot-facet">
            <div className="plot-facet-title">{facet.title || `Facet ${index + 1}`}</div>
            <StructuredPlot plot={facetAsPlot(plot, facet, index)} large={false} />
          </div>
        ))}
      </div>
    )
  }

  switch (plot.kind) {
    case 'line':
      return <LineChart plot={plot} large={large} />
    case 'scatter':
      return <ScatterChart plot={plot} large={large} />
    case 'hist':
      return <HistChart plot={plot} large={large} />
    case 'density':
      return <DensityChart plot={plot} large={large} />
    case 'box':
      return <BoxChart plot={plot} large={large} />
    case 'violin':
      return <ViolinChart plot={plot} large={large} />
    case 'heatmap':
      return <HeatmapChart plot={plot} large={large} />
    case 'bar':
    default:
      return <BarChart plot={plot} large={large} />
  }
}

function BarChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const seriesList =
    plot.series && plot.series.length > 0
      ? plot.series
      : [{ name: plot.title, labels: plot.labels, values: plot.values }]

  const labels =
    seriesList[0]?.labels && seriesList[0].labels.length > 0
      ? seriesList[0].labels
      : plot.labels

  const colors = resolvePlotColors(
    plot.colors ?? seriesList.map((s) => s.color).filter(Boolean) as string[],
    plot.theme,
    seriesList.length,
  )

  const allValues = seriesList.flatMap((s) => s.values ?? [])
  const { min, max, span } = extent(allValues, true)
  const zeroRatio = (max - 0) / span

  const seriesCount = Math.max(1, seriesList.length)
  const barWidthPct = 68 / seriesCount
  const barGapPct = seriesCount > 1 ? 1.5 : 0

  return (
    <div className="plot-chart-block">
      <div
        className={`bar-chart has-baseline${large ? ' is-expanded' : ''}`}
        role="img"
        aria-label={plot.title}
      >
        {labels.map((label, index) => (
          <div key={`${label}-${index}`} className="bar-col">
            <div className="bar-track">
              <div className="bar-zero" style={{ top: `${zeroRatio * 100}%` }} />
              {seriesList.map((series, sIdx) => {
                const value = series.values?.[index] ?? 0
                const height = `${(Math.abs(value) / span) * 100}%`
                const isNegative = value < 0
                const left =
                  16 + sIdx * (barWidthPct + (seriesCount > 1 ? barGapPct / seriesCount : 0))
                const width = Math.max(4, barWidthPct - (seriesCount > 1 ? barGapPct / seriesCount : 0))
                return (
                  <div
                    key={sIdx}
                    className={`bar ${isNegative ? 'is-negative' : 'is-positive'}`}
                    style={{
                      left: `${left}%`,
                      width: `${width}%`,
                      background: colors[sIdx % colors.length],
                      ...(isNegative
                        ? { top: `${zeroRatio * 100}%`, height }
                        : { bottom: `${((0 - min) / span) * 100}%`, height }),
                    }}
                    title={`${series.name ?? label}: ${value}`}
                  />
                )
              })}
            </div>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel} />
      {showLegend(plot, seriesList.length) ? (
        <Legend
          items={seriesList.map((s, i) => s.name || `Series ${i + 1}`)}
          colors={colors}
        />
      ) : null}
    </div>
  )
}

function svgSize(large: boolean) {
  return large
    ? { width: 960, height: 520, pad: 36 }
    : { width: 320, height: 180, pad: 20 }
}

function LineChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const { width, height, pad } = svgSize(large)
  const seriesList =
    plot.series && plot.series.length > 0
      ? plot.series
      : [{ name: plot.title, labels: plot.labels, values: plot.values }]

  const labels =
    seriesList.find((s) => s.labels && s.labels.length)?.labels ?? plot.labels
  const colors = resolvePlotColors(
    plot.colors ?? (seriesList.map((s) => s.color).filter(Boolean) as string[]),
    plot.theme,
    seriesList.length,
  )
  const allValues = seriesList.flatMap((s) => s.values ?? [])
  const { max, span } = extent(allValues, true)
  const n = Math.max(...seriesList.map((s) => s.values?.length ?? 0), labels.length, 1)

  const pointAt = (value: number, index: number, count: number) => {
    const x = count <= 1 ? width / 2 : pad + (index / (count - 1)) * (width - pad * 2)
    const y = pad + ((max - value) / span) * (height - pad * 2)
    return { x, y }
  }

  return (
    <div className="plot-chart-block">
      <div
        className={`line-chart${large ? ' is-expanded' : ''}`}
        role="img"
        aria-label={plot.title}
      >
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={large ? undefined : 180}>
          <line
            x1={pad}
            x2={width - pad}
            y1={pad + ((max - 0) / span) * (height - pad * 2)}
            y2={pad + ((max - 0) / span) * (height - pad * 2)}
            className="chart-baseline"
          />
          {seriesList.map((series, sIdx) => {
            const values = series.values ?? []
            const pts = values.map((value, index) => pointAt(value, index, Math.max(values.length, 1)))
            const points = pts.map((p) => `${p.x},${p.y}`).join(' ')
            const color = colors[sIdx % colors.length]
            return (
              <g key={sIdx}>
                <polyline points={points} fill="none" stroke={color} strokeWidth={2.5} />
                {pts.map((p, index) => (
                  <circle key={index} cx={p.x} cy={p.y} r="3.5" fill={color}>
                    <title>{`${series.name ?? labels[index] ?? index}: ${values[index]}`}</title>
                  </circle>
                ))}
              </g>
            )
          })}
        </svg>
        <div className="line-labels">
          {(labels.length ? labels : Array.from({ length: n }, (_, i) => String(i + 1))).map(
            (label, i) => (
              <span key={`${label}-${i}`}>{label}</span>
            ),
          )}
        </div>
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel} />
      {showLegend(plot, seriesList.length) ? (
        <Legend
          items={seriesList.map((s, i) => s.name || `Series ${i + 1}`)}
          colors={colors}
        />
      ) : null}
    </div>
  )
}

function ScatterChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const { width, height, pad } = svgSize(large)
  const seriesList =
    plot.series && plot.series.length > 0
      ? plot.series
      : [
          {
            name: plot.title,
            x: plot.x,
            y: plot.y,
          },
        ]

  const colors = resolvePlotColors(
    plot.colors ?? (seriesList.map((s) => s.color).filter(Boolean) as string[]),
    plot.theme,
    seriesList.length,
  )
  const allX = seriesList.flatMap((s) => s.x ?? [])
  const allY = seriesList.flatMap((s) => s.y ?? [])
  const xExt = extent(allX)
  const yExt = extent(allY)

  const mapX = (v: number) => pad + ((v - xExt.min) / xExt.span) * (width - pad * 2)
  const mapY = (v: number) => pad + ((yExt.max - v) / yExt.span) * (height - pad * 2)

  return (
    <div className="plot-chart-block">
      <div
        className={`scatter-chart${large ? ' is-expanded' : ''}`}
        role="img"
        aria-label={plot.title}
      >
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={large ? undefined : 180}>
          <line
            x1={pad}
            x2={width - pad}
            y1={height - pad}
            y2={height - pad}
            className="chart-baseline"
          />
          <line x1={pad} x2={pad} y1={pad} y2={height - pad} className="chart-baseline" />
          {seriesList.map((series, sIdx) => {
            const xs = series.x ?? []
            const ys = series.y ?? []
            const color = colors[sIdx % colors.length]
            const n = Math.min(xs.length, ys.length)
            return (
              <g key={sIdx}>
                {Array.from({ length: n }, (_, i) => (
                  <circle
                    key={i}
                    cx={mapX(xs[i]!)}
                    cy={mapY(ys[i]!)}
                    r="3.5"
                    fill={color}
                    fillOpacity={0.85}
                  >
                    <title>{`${series.name ?? 'point'}: (${formatTick(xs[i]!)}, ${formatTick(ys[i]!)})`}</title>
                  </circle>
                ))}
              </g>
            )
          })}
        </svg>
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel} />
      {showLegend(plot, seriesList.length) ? (
        <Legend
          items={seriesList.map((s, i) => s.name || `Series ${i + 1}`)}
          colors={colors}
        />
      ) : null}
    </div>
  )
}

function HistChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const seriesList =
    plot.series && plot.series.length > 0
      ? plot.series
      : [{ name: plot.title, values: plot.values }]
  const colors = resolvePlotColors(
    plot.colors ?? (seriesList.map((s) => s.color).filter(Boolean) as string[]),
    plot.theme,
    seriesList.length,
  )
  // Overlay histograms by using first series bins as the shared axis when single;
  // for multi-series, render first series primary (common demo case is one series).
  const primary = seriesList[0]?.values ?? plot.values
  const bins = histogramBins(primary, plot.bins ?? 10)
  const fake: ChartPlot = {
    ...plot,
    kind: 'bar',
    labels: bins.map((b) => b.label),
    values: bins.map((b) => b.count),
    series: undefined,
    colors: [colors[0]!],
    legend: false,
  }
  return (
    <div className="plot-chart-block">
      <BarChart plot={fake} large={large} />
      {showLegend(plot, seriesList.length) && seriesList.length > 1 ? (
        <Legend
          items={seriesList.map((s, i) => s.name || `Series ${i + 1}`)}
          colors={colors}
        />
      ) : null}
    </div>
  )
}

function DensityChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const { width, height, pad } = svgSize(large)
  const seriesList =
    plot.series && plot.series.length > 0
      ? plot.series
      : [{ name: plot.title, values: plot.values }]
  const colors = resolvePlotColors(
    plot.colors ?? (seriesList.map((s) => s.color).filter(Boolean) as string[]),
    plot.theme,
    seriesList.length,
  )
  const curves = seriesList.map((s) => densityCurve(s.values ?? [], large ? 96 : 64))
  const allX = curves.flatMap((c) => c.x)
  const allY = curves.flatMap((c) => c.y)
  const xExt = extent(allX)
  const yExt = extent(allY, true)
  const mapX = (v: number) => pad + ((v - xExt.min) / xExt.span) * (width - pad * 2)
  const mapY = (v: number) => pad + ((yExt.max - v) / yExt.span) * (height - pad * 2)

  return (
    <div className="plot-chart-block">
      <div
        className={`density-chart${large ? ' is-expanded' : ''}`}
        role="img"
        aria-label={plot.title}
      >
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={large ? undefined : 180}>
          <line
            x1={pad}
            x2={width - pad}
            y1={height - pad}
            y2={height - pad}
            className="chart-baseline"
          />
          {curves.map((curve, sIdx) => {
            if (curve.x.length === 0) return null
            const color = colors[sIdx % colors.length]!
            const line = curve.x
              .map((xi, i) => `${mapX(xi)},${mapY(curve.y[i]!)}`)
              .join(' ')
            const area = `${mapX(curve.x[0]!)},${height - pad} ${line} ${mapX(
              curve.x[curve.x.length - 1]!,
            )},${height - pad}`
            return (
              <g key={sIdx}>
                <polygon points={area} fill={color} fillOpacity={0.18} stroke="none" />
                <polyline points={line} fill="none" stroke={color} strokeWidth={2.2} />
              </g>
            )
          })}
        </svg>
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel ?? 'density'} />
      {showLegend(plot, seriesList.length) ? (
        <Legend
          items={seriesList.map((s, i) => s.name || `Series ${i + 1}`)}
          colors={colors}
        />
      ) : null}
    </div>
  )
}

function distributionExtent(groups: PlotGroup[]) {
  const all = groups.flatMap((g) => g.values)
  return extent(all)
}

function BoxChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const groups = plot.groups ?? []
  const { width, height, pad } = svgSize(large)
  const colors = resolvePlotColors(plot.colors, plot.theme, groups.length)
  const yExt = distributionExtent(groups)
  const mapY = (v: number) => pad + ((yExt.max - v) / yExt.span) * (height - pad * 2)
  const slot = groups.length > 0 ? (width - pad * 2) / groups.length : width

  return (
    <div className="plot-chart-block">
      <div className={`box-chart${large ? ' is-expanded' : ''}`} role="img" aria-label={plot.title}>
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={large ? undefined : 180}>
          <line
            x1={pad}
            x2={width - pad}
            y1={height - pad}
            y2={height - pad}
            className="chart-baseline"
          />
          {groups.map((group, i) => {
            const stats = boxStats(group.values)
            if (!stats) return null
            const cx = pad + slot * i + slot / 2
            const boxW = Math.min(36, slot * 0.45)
            const color = colors[i % colors.length]!
            const yMin = mapY(stats.min)
            const yMax = mapY(stats.max)
            const yQ1 = mapY(stats.q1)
            const yQ3 = mapY(stats.q3)
            const yMed = mapY(stats.median)
            return (
              <g key={group.name}>
                <line x1={cx} x2={cx} y1={yMin} y2={yMax} stroke={color} strokeWidth={1.5} />
                <line
                  x1={cx - boxW / 3}
                  x2={cx + boxW / 3}
                  y1={yMin}
                  y2={yMin}
                  stroke={color}
                  strokeWidth={1.5}
                />
                <line
                  x1={cx - boxW / 3}
                  x2={cx + boxW / 3}
                  y1={yMax}
                  y2={yMax}
                  stroke={color}
                  strokeWidth={1.5}
                />
                <rect
                  x={cx - boxW / 2}
                  y={Math.min(yQ3, yQ1)}
                  width={boxW}
                  height={Math.max(2, Math.abs(yQ1 - yQ3))}
                  fill={color}
                  fillOpacity={0.25}
                  stroke={color}
                  strokeWidth={1.5}
                  rx={2}
                />
                <line
                  x1={cx - boxW / 2}
                  x2={cx + boxW / 2}
                  y1={yMed}
                  y2={yMed}
                  stroke={color}
                  strokeWidth={2}
                />
                {stats.outliers.map((v, oi) => (
                  <circle key={oi} cx={cx} cy={mapY(v)} r="2.5" fill={color} fillOpacity={0.7}>
                    <title>{`${group.name}: ${formatTick(v)}`}</title>
                  </circle>
                ))}
              </g>
            )
          })}
        </svg>
        <div className="line-labels">
          {groups.map((g) => (
            <span key={g.name}>{g.name}</span>
          ))}
        </div>
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel} />
    </div>
  )
}

function ViolinChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const groups = plot.groups ?? []
  const { width, height, pad } = svgSize(large)
  const colors = resolvePlotColors(plot.colors, plot.theme, groups.length)
  const yExt = distributionExtent(groups)
  const mapY = (v: number) => pad + ((yExt.max - v) / yExt.span) * (height - pad * 2)
  const slot = groups.length > 0 ? (width - pad * 2) / groups.length : width

  return (
    <div className="plot-chart-block">
      <div
        className={`violin-chart${large ? ' is-expanded' : ''}`}
        role="img"
        aria-label={plot.title}
      >
        <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={large ? undefined : 180}>
          <line
            x1={pad}
            x2={width - pad}
            y1={height - pad}
            y2={height - pad}
            className="chart-baseline"
          />
          {groups.map((group, i) => {
            const curve = densityCurve(group.values, 40)
            if (curve.x.length === 0) return null
            const maxDens = Math.max(...curve.y, 1e-9)
            const cx = pad + slot * i + slot / 2
            const half = Math.min(28, slot * 0.4)
            const color = colors[i % colors.length]!
            const left: string[] = []
            const right: string[] = []
            for (let j = 0; j < curve.x.length; j += 1) {
              const yy = mapY(curve.x[j]!)
              const w = (curve.y[j]! / maxDens) * half
              left.push(`${cx - w},${yy}`)
              right.push(`${cx + w},${yy}`)
            }
            const poly = [...left, ...right.reverse()].join(' ')
            const stats = boxStats(group.values)
            return (
              <g key={group.name}>
                <polygon points={poly} fill={color} fillOpacity={0.28} stroke={color} strokeWidth={1.2} />
                {stats ? (
                  <line
                    x1={cx - 8}
                    x2={cx + 8}
                    y1={mapY(stats.median)}
                    y2={mapY(stats.median)}
                    stroke={color}
                    strokeWidth={2}
                  />
                ) : null}
              </g>
            )
          })}
        </svg>
        <div className="line-labels">
          {groups.map((g) => (
            <span key={g.name}>{g.name}</span>
          ))}
        </div>
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel} />
    </div>
  )
}

function HeatmapChart({ plot, large = false }: { plot: ChartPlot; large?: boolean }) {
  const matrix = plot.matrix ?? []
  const rows = matrix.length
  const cols = Math.max(0, ...matrix.map((r) => r.length))
  const flat = matrix.flat()
  const { min, span } = extent(flat.length ? flat : [0, 1])
  const xLabels =
    plot.xLabels && plot.xLabels.length === cols
      ? plot.xLabels
      : Array.from({ length: cols }, (_, i) => String(i + 1))
  const yLabels =
    plot.yLabels && plot.yLabels.length === rows
      ? plot.yLabels
      : Array.from({ length: rows }, (_, i) => String(i + 1))

  const colors = resolvePlotColors(plot.colors, plot.theme, 3)
  const low = colors[2] ?? '#8b5a2b'
  const mid = colors[0] ?? '#c48a3a'
  const high = colors[1] ?? '#e0a84a'

  const colorAt = (v: number) => {
    const t = (v - min) / span
    if (t < 0.5) return lerpColor(low, mid, t * 2)
    return lerpColor(mid, high, (t - 0.5) * 2)
  }

  return (
    <div className="plot-chart-block">
      <div
        className={`heatmap-chart${large ? ' is-expanded' : ''}`}
        role="img"
        aria-label={plot.title}
      >
        <div
          className="heatmap-grid"
          style={{
            gridTemplateColumns: `auto repeat(${cols}, minmax(0, 1fr))`,
            gridTemplateRows: `auto repeat(${rows}, minmax(18px, 1fr))`,
          }}
        >
          <div className="heatmap-corner" />
          {xLabels.map((label, i) => (
            <div key={`x-${label}-${i}`} className="heatmap-x-label">
              {label}
            </div>
          ))}
          {matrix.map((row, ri) => (
            <Fragment key={`row-${ri}`}>
              <div className="heatmap-y-label">{yLabels[ri]}</div>
              {Array.from({ length: cols }, (_, ci) => {
                const value = row[ci] ?? 0
                return (
                  <div
                    key={ci}
                    className="heatmap-cell"
                    style={{ background: colorAt(value) }}
                    title={`${yLabels[ri]}, ${xLabels[ci]}: ${formatTick(value)}`}
                  />
                )
              })}
            </Fragment>
          ))}
        </div>
      </div>
      <AxisLabels xLabel={plot.xLabel} yLabel={plot.yLabel} />
    </div>
  )
}

function lerpColor(a: string, b: string, t: number): string {
  const ca = hexToRgb(a)
  const cb = hexToRgb(b)
  if (!ca || !cb) return a
  const u = Math.min(1, Math.max(0, t))
  const r = Math.round(ca.r + (cb.r - ca.r) * u)
  const g = Math.round(ca.g + (cb.g - ca.g) * u)
  const bl = Math.round(ca.b + (cb.b - ca.b) * u)
  return `rgb(${r}, ${g}, ${bl})`
}

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = parseInt(m[1]!, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}
