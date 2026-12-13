import { normalizePlotFields } from '../../shared/plotNormalize'
import type { DataTable, EnvBinding, KernelLanguage, PlotSpec } from '../types'
import { normalizeEnvDetail } from './envPreview'
import { createId } from './script'
import type { RunArtifacts } from './runtime'

export type { KernelLanguage }

export interface KernelStatus {
  available: boolean
  language: 'r' | 'python' | 'julia'
  version: string | null
  message?: string | null
  lastError?: string | null
  error?: string
  /** Resolved Rscript path the host is using (or last attempted). */
  rscriptPath?: string | null
  /** Settings override currently applied on the host (`null` = auto-discover). */
  rscriptOverride?: string | null
  /** Resolved Python path the host is using (or last attempted). */
  pythonPath?: string | null
  /** Settings override currently applied on the host (`null` = auto-discover). */
  pythonOverride?: string | null
  /** Resolved Julia path the host is using (or last attempted). */
  juliaPath?: string | null
  /** Settings override currently applied on the host (`null` = auto-discover). */
  juliaOverride?: string | null
}

interface ApiRunResult {
  logs?: string[]
  plot?: Record<string, unknown> | null
  table?: {
    name?: string
    columns?: string[]
    rows?: Record<string, string | number | boolean | null>[]
    cellId?: string
  } | null
  env?: { name: string; kind: string; preview: string; detail?: unknown }[]
  error?: string
  cancelled?: boolean
  restarted?: boolean
}

function toArtifacts(raw: ApiRunResult, cellId: string): RunArtifacts {
  let plot: PlotSpec | null = null
  // Shared normalizer: expanded structured kinds + image-without-dataURL → null
  // (no empty bar fallback that looks like a blank Plot panel — see #84).
  if (raw.plot && typeof raw.plot === 'object') {
    const fields = normalizePlotFields(raw.plot)
    if (fields) {
      plot = {
        id: createId('plot'),
        cellId,
        ...fields,
        createdAt: Date.now(),
      }
    }
  }

  let table: DataTable | null = null
  if (raw.table) {
    table = {
      id: createId('data'),
      cellId,
      name: raw.table.name?.trim() || 'data',
      columns: Array.isArray(raw.table.columns) ? raw.table.columns.map(String) : [],
      rows: Array.isArray(raw.table.rows) ? raw.table.rows : [],
      createdAt: Date.now(),
    }
  }

  const env: EnvBinding[] = Array.isArray(raw.env)
    ? raw.env.map((item) => {
        const detail = normalizeEnvDetail(item.detail)
        return {
          name: String(item.name),
          kind: normalizeKind(item.kind),
          preview: String(item.preview),
          ...(detail ? { detail } : {}),
        }
      })
    : []

  return {
    logs: Array.isArray(raw.logs) ? raw.logs.map(String) : [],
    plot,
    table,
    env,
    error: raw.error?.trim() || undefined,
    ...(raw.cancelled ? { cancelled: true } : {}),
    ...(raw.restarted ? { restarted: true } : {}),
  }
}

function normalizeKind(kind: string): EnvBinding['kind'] {
  switch (kind) {
    case 'number':
    case 'string':
    case 'boolean':
    case 'array':
    case 'object':
    case 'function':
    case 'null':
    case 'undefined':
      return kind
    default:
      return 'object'
  }
}

/** Mirror of server normalize helpers — keep CRLF/BOM out of worker parse. */
function normalizeSource(code: string): string {
  let text = String(code ?? '')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

async function parseResponse(res: Response): Promise<ApiRunResult & KernelStatus> {
  const raw = await res.text()
  let body: ApiRunResult & KernelStatus
  try {
    body = (raw.trim() ? JSON.parse(raw) : {}) as ApiRunResult & KernelStatus
  } catch {
    const preview = raw.slice(0, 120).replace(/\s+/g, ' ')
    throw new Error(
      `Kernel returned non-JSON (${res.status}${res.headers.get('content-type') ? ` ${res.headers.get('content-type')}` : ''}): ${preview || '(empty)'}`,
    )
  }
  if (!res.ok) {
    const message = body.error || body.message || `Kernel request failed (${res.status})`
    throw new Error(message)
  }
  return body
}

/** Read the per-session kernel token injected by Electron preload or Vite dev HTML. */
export function getKernelAuthToken(): string | null {
  if (typeof window !== 'undefined') {
    const desktopToken = window.celloDesktop?.kernelToken
    if (typeof desktopToken === 'string' && desktopToken.trim()) {
      return desktopToken.trim()
    }
  }
  if (typeof document !== 'undefined') {
    const meta = document
      .querySelector('meta[name="cello-kernel-token"]')
      ?.getAttribute('content')
    if (typeof meta === 'string' && meta.trim()) {
      return meta.trim()
    }
  }
  return null
}

export function kernelRequestHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = {}
  if (json) headers['Content-Type'] = 'application/json'
  const token = getKernelAuthToken()
  if (token) headers['X-Cello-Token'] = token
  return headers
}

export async function fetchKernelStatus(): Promise<KernelStatus> {
  try {
    const res = await fetch('/api/kernel/status', {
      headers: kernelRequestHeaders(false),
    })
    return await parseResponse(res)
  } catch (err) {
    return {
      available: false,
      language: 'r',
      version: null,
      message:
        err instanceof Error
          ? err.message
          : 'Kernel API unreachable. Is `npm run dev` running?',
      rscriptPath: null,
      rscriptOverride: null,
      pythonPath: null,
      pythonOverride: null,
      juliaPath: null,
      juliaOverride: null,
    }
  }
}

export type KernelConfigInput = {
  language?: 'r' | 'python' | 'julia'
  rscriptPath?: string | null
  pythonPath?: string | null
  juliaPath?: string | null
}

/** Apply language / interpreter overrides on the Vite / Electron kernel host. */
export async function configureKernel(input: KernelConfigInput): Promise<KernelStatus> {
  const res = await fetch('/api/kernel/config', {
    method: 'POST',
    headers: kernelRequestHeaders(true),
    body: JSON.stringify(input),
  })
  return parseResponse(res)
}

/** @deprecated Prefer configureKernel({ rscriptPath }) */
export async function configureKernelRscript(
  rscriptPath: string | null,
): Promise<KernelStatus> {
  return configureKernel({ rscriptPath })
}

/**
 * Process-kernel eval. Pass `language` to route a polyglot cell to R / Python /
 * Julia without changing the project primary language.
 */
export async function evalOnKernel(
  code: string,
  cellId: string,
  language?: 'r' | 'python' | 'julia',
): Promise<RunArtifacts> {
  const res = await fetch('/api/kernel/eval', {
    method: 'POST',
    headers: kernelRequestHeaders(true),
    body: JSON.stringify({
      code: normalizeSource(code),
      cellId,
      ...(language ? { language } : {}),
    }),
  })
  const body = await parseResponse(res)
  return toArtifacts(body, cellId)
}

/** @deprecated Prefer evalOnKernel */
export async function evalOnRKernel(code: string, cellId: string): Promise<RunArtifacts> {
  return evalOnKernel(code, cellId)
}

export async function resetKernel(): Promise<RunArtifacts> {
  const res = await fetch('/api/kernel/reset', {
    method: 'POST',
    headers: kernelRequestHeaders(true),
    body: JSON.stringify({}),
  })
  const body = await parseResponse(res)
  return toArtifacts(body, '')
}

/** @deprecated Prefer resetKernel */
export async function resetRKernel(): Promise<RunArtifacts> {
  return resetKernel()
}

export async function runAllOnKernel(
  cells: { id: string; code: string; language?: 'r' | 'python' | 'julia' }[],
): Promise<{ results: RunArtifacts[]; stopped: boolean; cancelled: boolean }> {
  const res = await fetch('/api/kernel/run-all', {
    method: 'POST',
    headers: kernelRequestHeaders(true),
    body: JSON.stringify({
      cells: cells.map((cell) => ({
        id: cell.id,
        code: normalizeSource(cell.code),
        ...(cell.language ? { language: cell.language } : {}),
      })),
    }),
  })
  const body = (await parseResponse(res)) as {
    results?: ApiRunResult[]
    stopped?: boolean
    cancelled?: boolean
    error?: string
  }
  const results = Array.isArray(body.results)
    ? body.results.map((item, index) => toArtifacts(item, cells[index]?.id ?? ''))
    : []
  return {
    results,
    stopped: Boolean(body.stopped),
    cancelled: Boolean(body.cancelled) || results.some((result) => result.cancelled),
  }
}

export interface KernelInterruptResult {
  /** An eval was running and has been cancelled. */
  interrupted: boolean
  /** The kernel was killed and respawned — Env variables are gone. */
  restarted: boolean
  method: 'sigint' | 'restart' | 'none'
  language: 'r' | 'python' | 'julia' | null
  message: string
}

/**
 * Stop the running eval on the host (SIGINT where possible, else kill + respawn).
 * Same HTTP path on the Vite dev server and the Electron kernel host.
 */
export async function interruptKernel(
  language?: 'r' | 'python' | 'julia',
): Promise<KernelInterruptResult> {
  const res = await fetch('/api/kernel/interrupt', {
    method: 'POST',
    headers: kernelRequestHeaders(true),
    body: JSON.stringify(language ? { language } : {}),
  })
  const body = (await parseResponse(res)) as unknown as Partial<KernelInterruptResult>
  return {
    interrupted: Boolean(body.interrupted),
    restarted: Boolean(body.restarted),
    method: body.method ?? 'none',
    language: body.language ?? null,
    message: typeof body.message === 'string' ? body.message : '',
  }
}

/** @deprecated Prefer runAllOnKernel */
export async function runAllOnRKernel(
  cells: { id: string; code: string }[],
): Promise<{ results: RunArtifacts[]; stopped: boolean }> {
  return runAllOnKernel(cells)
}

export function isProcessLanguage(
  language: KernelLanguage,
): language is 'r' | 'python' | 'julia' {
  return language === 'r' || language === 'python' || language === 'julia'
}

/** Active process-kernel language for configure calls (JS falls back to R). */
export function processLanguageOrDefault(
  language: KernelLanguage,
): 'r' | 'python' | 'julia' {
  if (language === 'python' || language === 'julia' || language === 'r') return language
  return 'r'
}
