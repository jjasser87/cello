import { normalizePlotFields, parsePlotKind } from '../shared/plotNormalize.ts'
import type {
  PlotFacet,
  PlotGroup,
  PlotKind,
  PlotSeries,
  PlotThemeName,
} from '../shared/plotTypes.ts'

export interface KernelEnvBinding {
  name: string
  kind: string
  preview: string
  /** Truncated contents for Environment inline preview (from snapshot_env). */
  detail?: unknown
}

export interface KernelPlotPayload {
  title: string
  kind: PlotKind
  labels: string[]
  values: number[]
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
  /** data:image/png;base64,… for native R graphics. */
  imageData?: string
  cellId?: string
}

export interface KernelTablePayload {
  name: string
  columns: string[]
  rows: Record<string, string | number | boolean | null>[]
  cellId?: string
}

export interface KernelRunResult {
  logs: string[]
  plot: KernelPlotPayload | null
  table: KernelTablePayload | null
  env: KernelEnvBinding[]
  error?: string
  /** The run was interrupted by the user (Stop / Cancel). */
  cancelled?: boolean
  /** The kernel process was restarted to cancel — in-memory Env is gone. */
  restarted?: boolean
}

export interface KernelCompletionItem {
  label: string
  kind: string
}

export interface KernelCompleteResult {
  items: KernelCompletionItem[]
  prefix: string
  error?: string
}

/** Normalize an NDJSON worker completions payload. */
export function normalizeCompletions(msg: Record<string, unknown>): KernelCompleteResult {
  const prefix = typeof msg.prefix === 'string' ? msg.prefix : ''
  const rawItems = Array.isArray(msg.items) ? msg.items : []
  const items: KernelCompletionItem[] = []
  for (const item of rawItems) {
    if (typeof item === 'string' && item.trim()) {
      items.push({ label: item, kind: 'symbol' })
      continue
    }
    if (item && typeof item === 'object') {
      const row = item as Record<string, unknown>
      const label = typeof row.label === 'string' ? row.label : ''
      if (!label.trim()) continue
      items.push({
        label,
        kind: typeof row.kind === 'string' && row.kind.trim() ? row.kind : 'symbol',
      })
    }
  }
  return {
    items,
    prefix,
    error: typeof msg.error === 'string' && msg.error.trim() ? msg.error.trim() : undefined,
  }
}

/** Normalize an NDJSON worker result into the host API shape. */
export function normalizeResult(msg: Record<string, unknown>): KernelRunResult {
  const logs = Array.isArray(msg.logs)
    ? msg.logs.map((line) => String(line))
    : []
  const env = Array.isArray(msg.env)
    ? (msg.env as KernelEnvBinding[]).map((item) => {
        const binding: KernelEnvBinding = {
          name: String(item.name),
          kind: String(item.kind),
          preview: String(item.preview),
        }
        if (item.detail !== undefined) binding.detail = item.detail
        return binding
      })
    : []

  let plot: KernelPlotPayload | null = null
  if (msg.plot && typeof msg.plot === 'object') {
    const raw = msg.plot as Record<string, unknown>
    const cellId = typeof raw.cellId === 'string' ? raw.cellId : undefined
    // Preserve legacy bar/line when kind is missing/unknown but labels+values align.
    if (raw.kind == null && Array.isArray(raw.labels) && Array.isArray(raw.values)) {
      raw.kind = 'bar'
    }
    const fields = normalizePlotFields(raw)
    if (fields) {
      plot = {
        ...fields,
        kind: fields.kind === 'image' ? 'image' : parsePlotKind(fields.kind),
        cellId,
      }
    }
  }

  let table: KernelTablePayload | null = null
  if (msg.table && typeof msg.table === 'object') {
    const raw = msg.table as Record<string, unknown>
    const columns = Array.isArray(raw.columns) ? raw.columns.map((c) => String(c)) : []
    const rows = Array.isArray(raw.rows)
      ? (raw.rows as Record<string, unknown>[]).map((row) => {
          const out: Record<string, string | number | boolean | null> = {}
          for (const col of columns) {
            const value = row?.[col]
            if (
              value === null ||
              typeof value === 'string' ||
              typeof value === 'number' ||
              typeof value === 'boolean'
            ) {
              out[col] = value
            } else if (value === undefined) {
              out[col] = null
            } else {
              out[col] = JSON.stringify(value)
            }
          }
          return out
        })
      : []
    table = {
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : 'data',
      columns,
      rows,
      cellId: typeof raw.cellId === 'string' ? raw.cellId : undefined,
    }
  }

  const error =
    typeof msg.error === 'string' && msg.error.trim() ? msg.error.trim() : undefined

  return { logs, plot, table, env, error }
}

/** True when a worker reply was produced by catching a host interrupt. */
export function isInterruptedReply(msg: Record<string, unknown>): boolean {
  return msg.interrupted === true
}
