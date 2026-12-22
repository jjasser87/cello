import type { KernelLanguage, WorkspaceState } from '../types'
import {
  hydratePersistedCell,
  parseProject,
  serializeProject,
  stringifyProject,
  type CelloProjectV1,
  type PersistedCell,
} from './projectFile'

export type { PersistedCell, CelloProjectV1 }
export { hydratePersistedCell }

const KEY_V1 = 'cello.workspace.v1'
const KEY_V0 = 'cello.workspace.v0'
/**
 * Memory-mode UI prefs (Flow custom Mermaid, etc.) — mirrors `.cello/ui.json`.
 * Boot never restores this bag when starting empty or when last folder is missing;
 * an open folder uses that folder's sidecar only.
 */
const KEY_UI = 'cello.ui.v1'

export type WorkspaceUiPrefs = {
  flowMermaid: string | null
}

/**
 * Workspace persistence (localStorage) — same schema as the downloadable
 * `.cello` project file (`cello-project` v1).
 *
 * Runtime artifacts (plots, tables, env, history, console) are not stored.
 * Plain script export (`⇩` / `cellsToScript`) stays code-only with cell markers.
 * Flow custom Mermaid is stored separately under `cello.ui.v1` (UI state)
 * and, for folder projects, in `.cello/ui.json`. Startup does not apply
 * `cello.ui.v1` to an empty workspace.
 */
function readDesktopStorage(key: string): string | null {
  if (typeof window === 'undefined') return null
  const api = window.celloDesktop
  if (!api?.isDesktop || typeof api.loadStorageSync !== 'function') return null
  try {
    const value = api.loadStorageSync(key)
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

function writeDesktopStorage(
  key: string,
  value: string,
): { ok: true } | { ok: false; error: string } | null {
  if (typeof window === 'undefined') return null
  const api = window.celloDesktop
  if (!api?.isDesktop || typeof api.saveStorageSync !== 'function') return null
  try {
    const res = api.saveStorageSync(key, value)
    if (res && res.ok) return { ok: true }
    return { ok: false, error: res?.error ?? 'Desktop storage write failed' }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function saveWorkspace(state: WorkspaceState): { ok: true } | { ok: false; error: string } {
  const project = serializeProject(state)
  const serialized = stringifyProject(project)
  const desktopWrite = writeDesktopStorage(KEY_V1, serialized)
  saveWorkspaceUi({ flowMermaid: state.flowMermaid ?? null })
  try {
    localStorage.setItem(KEY_V1, serialized)
    // Drop legacy key once v1 is written successfully.
    try {
      localStorage.removeItem(KEY_V0)
    } catch {
      /* ignore */
    }
    return desktopWrite ?? { ok: true }
  } catch (err) {
    if (desktopWrite?.ok) return { ok: true }
    const message = err instanceof Error ? err.message : String(err)
    return { ok: false, error: message || 'localStorage write failed' }
  }
}

export function saveWorkspaceUi(ui: WorkspaceUiPrefs): void {
  const serialized = JSON.stringify({ version: 1, flowMermaid: ui.flowMermaid })
  writeDesktopStorage(KEY_UI, serialized)
  try {
    localStorage.setItem(KEY_UI, serialized)
  } catch {
    /* ignore quota */
  }
}

export function loadWorkspaceUi(): WorkspaceUiPrefs {
  try {
    const raw = readDesktopStorage(KEY_UI) ?? localStorage.getItem(KEY_UI)
    if (!raw) return { flowMermaid: null }
    const parsed = JSON.parse(raw) as { flowMermaid?: unknown }
    if (typeof parsed.flowMermaid === 'string') return { flowMermaid: parsed.flowMermaid }
    return { flowMermaid: null }
  } catch {
    return { flowMermaid: null }
  }
}

export function loadWorkspace(): CelloProjectV1 | null {
  try {
    const v1 = readDesktopStorage(KEY_V1) ?? localStorage.getItem(KEY_V1)
    if (v1) {
      const parsed = parseProject(v1)
      return parsed.ok ? parsed.project : null
    }
    const v0 = localStorage.getItem(KEY_V0)
    if (!v0) return null
    const parsed = parseProject(v0)
    return parsed.ok ? parsed.project : null
  } catch {
    return null
  }
}

export function exportProjectJson(state: WorkspaceState): string {
  return stringifyProject(serializeProject(state))
}

export type LoadedWorkspaceFields = {
  cells: PersistedCell[]
  activeCellId: string
  activePanel: WorkspaceState['activePanel']
  scriptPath: string
  language: KernelLanguage
  files: WorkspaceState['files']
  meta: WorkspaceState['meta']
}
