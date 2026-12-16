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
