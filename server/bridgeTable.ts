/**
 * Cross-kernel tabular bridge contract (R ↔ Python ↔ Julia).
 *
 * Workers write/read JSON rectangles under `.cello/bridge/<name>.json`
 * relative to the project cwd. This is an explicit register/export handoff —
 * not shared memory. Node helpers here validate paths and documents for tests
 * and host-side checks; language workers reimplement the same schema.
 */

export const BRIDGE_FORMAT = 'cello-bridge' as const
export const BRIDGE_VERSION = 1 as const
export const BRIDGE_DIR_SEGMENTS = ['.cello', 'bridge'] as const

export type BridgeSourceLanguage = 'r' | 'python' | 'julia' | 'javascript'

export type BridgeTableDocument = {
  format: typeof BRIDGE_FORMAT
  version: typeof BRIDGE_VERSION
  name: string
  columns: string[]
  rows: Record<string, string | number | boolean | null>[]
  exportedAt?: number
  sourceLanguage?: BridgeSourceLanguage
}

/** Safe single-segment bridge name (no path traversal). */
export function sanitizeBridgeName(raw: unknown): string {
  const text = String(raw ?? '').trim()
  if (!text) {
    throw new Error('Bridge name must be a non-empty string')
  }
  let safe = text.replace(/[^A-Za-z0-9._-]+/g, '_')
  safe = safe.replace(/^\.+/, '')
  if (!safe) {
    throw new Error(`Invalid bridge name: ${text}`)
  }
  if (safe.length > 64) safe = safe.slice(0, 64)
  return safe
}

/** Relative POSIX path: `.cello/bridge/<name>.json`. */
export function bridgeRelativePath(name: unknown): string {
  const safe = sanitizeBridgeName(name)
  return `${BRIDGE_DIR_SEGMENTS.join('/')}/${safe}.json`
}

export function isBridgeTableDocument(value: unknown): value is BridgeTableDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const doc = value as Record<string, unknown>
  if (doc.format !== BRIDGE_FORMAT) return false
  if (doc.version !== BRIDGE_VERSION) return false
  if (typeof doc.name !== 'string' || !doc.name.trim()) return false
  if (!Array.isArray(doc.columns)) return false
  if (!Array.isArray(doc.rows)) return false
  return true
}

export function parseBridgeTableDocument(raw: unknown): BridgeTableDocument {
  if (!isBridgeTableDocument(raw)) {
    throw new Error('Not a cello-bridge table document')
  }
  return {
    format: BRIDGE_FORMAT,
    version: BRIDGE_VERSION,
    name: raw.name.trim(),
    columns: raw.columns.map(String),
    rows: raw.rows as BridgeTableDocument['rows'],
    ...(typeof raw.exportedAt === 'number' ? { exportedAt: raw.exportedAt } : {}),
    ...(raw.sourceLanguage === 'r' ||
    raw.sourceLanguage === 'python' ||
    raw.sourceLanguage === 'julia' ||
    raw.sourceLanguage === 'javascript'
      ? { sourceLanguage: raw.sourceLanguage }
      : {}),
  }
}

export function buildBridgeTableDocument(input: {
  name: string
  columns: string[]
  rows: Record<string, string | number | boolean | null>[]
  sourceLanguage?: BridgeSourceLanguage
  exportedAt?: number
}): BridgeTableDocument {
  return {
    format: BRIDGE_FORMAT,
    version: BRIDGE_VERSION,
    name: sanitizeBridgeName(input.name),
    columns: input.columns.map(String),
    rows: input.rows,
    exportedAt: input.exportedAt ?? Date.now(),
    ...(input.sourceLanguage ? { sourceLanguage: input.sourceLanguage } : {}),
  }
}
