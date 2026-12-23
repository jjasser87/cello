/**
 * Desktop (Electron) helpers. No-ops in the browser (`npm run dev`).
 */

import type { AiProviderId } from './aiProviders.ts'
import type { AiChatMessage, AiToolCall, AiToolDefinition } from './aiChatHttp.ts'
import type { DiskEntry } from './projectFs.ts'

export type DesktopAiChatMessage = AiChatMessage

export type DesktopAiChatResult =
  | {
      ok: true
      text: string
      toolCalls?: AiToolCall[]
      provider: AiProviderId
      model: string
    }
  | {
      ok: false
      error: string
      code?: 'no_key' | 'network' | 'provider' | 'unknown'
    }

export type CelloDesktopApi = {
  isDesktop: true
  /** Electron process.platform when preload exposes it (`darwin` / `win32` / …). */
  platform?: string
  /** Per-session auth token sent in `X-Cello-Token` on `/api/kernel/*`. */
  kernelToken?: string | null
  /** Persistent desktop settings stored in Electron userData (survives port:0 restarts). */
  loadSettingsSync?: () => Record<string, unknown> | null
  saveSettingsSync?: (
    settings: Record<string, unknown>,
  ) => { ok: true } | { ok: false; error?: string }
  /** Persistent desktop workspace autosave stored in Electron userData. */
  loadStorageSync?: (key: string) => string | null
  saveStorageSync?: (
    key: string,
    value: string,
  ) => { ok: true } | { ok: false; error?: string }
  /**
   * BYO AI API keys — encrypted with Electron safeStorage in userData.
   * Never returns secret values; chat goes through `aiChat`.
   */
  listAiKeysSync?: () => string[]
  setAiKeySync?: (
    provider: string,
    key: string,
  ) => { ok: true } | { ok: false; error?: string }
  removeAiKeySync?: (provider: string) => { ok: true } | { ok: false; error?: string }
  /** Main-process provider call so decrypted keys never enter the renderer. */
  aiChat?: (payload: {
    provider: string
    messages: DesktopAiChatMessage[]
    tools?: AiToolDefinition[]
    toolChoice?: string
    timeoutMs?: number
  }) => Promise<DesktopAiChatResult>
  minimize: () => Promise<unknown>
  maximizeToggle: () => Promise<unknown>
  close: () => Promise<unknown>
  /**
   * Sync Windows/Linux title-bar overlay with app theme.
   * Bright → light strip + dark icons; Dark → charcoal + light icons.
   * No-op on macOS / native-frame.
   */
  assertTitleBarOverlay?: (theme: 'dark' | 'bright') => Promise<unknown>
  openFolder?: () => Promise<
    | {
        ok: true
        root: string
        manifestText: string | null
        created: boolean
      }
    | { ok: false; error: string; cancelled?: boolean }
  >
  /**
   * Reopen a previously authorized folder path without a picker (startup restore).
   * Fails if the path is missing or not a directory — does not invent a location.
   */
  openFolderPath?: (
    root: string,
  ) => Promise<
    | {
        ok: true
        root: string
        manifestText: string | null
        created: boolean
      }
    | { ok: false; error: string; cancelled?: boolean }
  >
  /** Pick a parent directory only (no project write). */
  pickDirectory?: () => Promise<
    { ok: true; path: string } | { ok: false; error: string; cancelled?: boolean }
  >
  /**
   * Create `name/` under an already-chosen parent path, write cello.json + .cello/.
   * Parent must come from a prior user pick — never invent a default.
   */
  createProjectFolder?: (
    name: string,
    parent: string,
  ) => Promise<
    | {
        ok: true
        root: string
        manifestText: string | null
        created: boolean
      }
    | { ok: false; error: string; cancelled?: boolean }
  >
  listFolder?: (
    root: string,
    options?: { showSidecar?: boolean; maxDepth?: number },
  ) => Promise<
    { ok: true; entries: DiskEntry[] } | { ok: false; error: string }
  >
  readTextFile?: (
    absolutePath: string,
  ) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  writeTextFile?: (
    absolutePath: string,
    contents: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>
  setProjectCwd?: (
    cwd: string | null,
  ) => Promise<{ ok: true; cwd: string | null } | { ok: false; error: string }>
}

declare global {
  interface Window {
    celloDesktop?: CelloDesktopApi
  }
}

export function getDesktopApi(): CelloDesktopApi | null {
  if (typeof window === 'undefined') return null
  const api = window.celloDesktop
  return api?.isDesktop ? api : null
}

export function isDesktopShell(): boolean {
  return getDesktopApi() !== null
}

/** Mark <html> for desktop chrome CSS (drag strip, frameless title controls). */
export function markDesktopDocument(): void {
  if (!isDesktopShell()) return
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.add('is-desktop')
  // macOS traffic lights need a fixed drag band; Windows/Linux use WCO env().
  const platform = getDesktopApi()?.platform
  if (platform === 'darwin') {
    root.classList.add('is-desktop-darwin')
  } else {
    root.classList.remove('is-desktop-darwin')
  }
}
