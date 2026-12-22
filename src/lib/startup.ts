/**
 * Startup policy: empty/welcome OR reopen last folder — never auto-load the sample.
 */
import type { AppSettings } from './settings.ts'

export type StartupMode = 'folder' | 'empty'

/** Durable last-folder path wins; otherwise start empty (no sample/mockup). */
export function resolveStartupMode(
  settings: Pick<AppSettings, 'lastProjectFolder'>,
): StartupMode {
  const folder = settings.lastProjectFolder?.trim()
  return folder ? 'folder' : 'empty'
}

export function normalizeLastProjectFolder(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * Flow is folder-scoped. Boot without a restored folder is empty — leftover
 * `cello.ui.v1` Mermaid from a previous project must not appear.
 * A restored folder uses that folder's sidecar only (`null` = auto from cells).
 */
export function bootFlowMermaid(input: {
  folderRestored: boolean
  folderFlowMermaid?: string | null
}): string | null {
  if (!input.folderRestored) return null
  return typeof input.folderFlowMermaid === 'string' ? input.folderFlowMermaid : null
}
