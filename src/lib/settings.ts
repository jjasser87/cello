/**
 * App-level prefs (separate from workspace persistence).
 *
 * Shape:
 * ```json
 * {
 *   "rscriptPath": "/usr/local/bin/Rscript" | null,
 *   "pythonPath": "/usr/bin/python3" | null,
 *   "juliaPath": "/usr/bin/julia" | null,
 *   "helperDock": "left" | "right" | "top" | "bottom",
 *   "rLintEnabled": false,
 *   "theme": "dark" | "bright",
 *   "aiProvider": "openai" | "anthropic" | null,
 *   "lastProjectFolder": "/path/to/folder" | null
 * }
 * ```
 *
 * `rscriptPath` / `pythonPath` / `juliaPath` are optional overrides for machine
 * interpreters. Cleared / null → kernel host auto-discovers via PATH (and
 * CELLO_RSCRIPT / CELLO_PYTHON / CELLO_JULIA).
 *
 * `helperDock` places the ribbon panel cluster relative to the main editor
 * (default: right — helpers expand rightward).
 *
 * `rLintEnabled` toggles client-side R structural lint in the cell editor
 * (default: off — opt-in; when on, prefer idle/soft diagnostics).
 *
 * `theme` selects the UI palette: dark cello-wood (default) or bright/light.
 *
 * `aiProvider` is the preferred BYO chat provider id (not the API key — keys
 * live in secure desktop storage / web localStorage via `aiSecrets`).
 *
 * `lastProjectFolder` is the most recently opened disk project root. On startup
 * the app reopens this path when set; otherwise it starts empty (never the sample).
 */
import { isAiProviderId, type AiProviderId } from './aiProviders.ts'
import { normalizeLastProjectFolder } from './startup.ts'
import type { HelperDock } from '../types'

export type { HelperDock }
export type { AiProviderId }

const KEY = 'cello.settings.v0'

/** Dark = existing cello-wood charcoal; bright = warm light counterpart. */
export type AppTheme = 'dark' | 'bright'

export type AppSettings = {
  rscriptPath: string | null
  pythonPath: string | null
  juliaPath: string | null
  helperDock: HelperDock
  /** Client-side R structural lint (parens / indent). Default off. */
  rLintEnabled: boolean
  /** UI theme. Default dark (cello-wood). */
  theme: AppTheme
  /** Preferred AI provider when multiple keys are configured. */
  aiProvider: AiProviderId | null
  /** Most recently opened folder project root (desktop). Null → empty startup. */
  lastProjectFolder: string | null
}

const DEFAULTS: AppSettings = {
  rscriptPath: null,
  pythonPath: null,
  juliaPath: null,
  helperDock: 'right',
  rLintEnabled: false,
  theme: 'dark',
  aiProvider: null,
  lastProjectFolder: null,
}

const DOCKS: readonly HelperDock[] = ['right', 'left', 'top', 'bottom']
const THEMES: readonly AppTheme[] = ['dark', 'bright']

export function isHelperDock(value: unknown): value is HelperDock {
  return typeof value === 'string' && (DOCKS as readonly string[]).includes(value)
}

export function isAppTheme(value: unknown): value is AppTheme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

function normalizeExecutablePath(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function normalizeHelperDock(value: unknown): HelperDock {
  return isHelperDock(value) ? value : DEFAULTS.helperDock
}

function normalizeRLintEnabled(value: unknown): boolean {
  return typeof value === 'boolean' ? value : DEFAULTS.rLintEnabled
}

function normalizeTheme(value: unknown): AppTheme {
  return isAppTheme(value) ? value : DEFAULTS.theme
}

function normalizeAiProvider(value: unknown): AiProviderId | null {
  return isAiProviderId(value) ? value : null
}

function readDesktopSettings(): Partial<AppSettings> | null {
  if (typeof window === 'undefined') return null
  const api = window.celloDesktop
  if (!api?.isDesktop || typeof api.loadSettingsSync !== 'function') return null
  try {
    const raw = api.loadSettingsSync()
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw as Partial<AppSettings>
    }
    return null
  } catch {
    return null
  }
}

function writeDesktopSettings(settings: AppSettings): void {
  if (typeof window === 'undefined') return
  const api = window.celloDesktop
  if (!api?.isDesktop || typeof api.saveSettingsSync !== 'function') return
  try {
    api.saveSettingsSync({ ...settings })
  } catch {
    /* ignore IPC errors; localStorage fallback still runs */
  }
}

function normalizeParsedSettings(parsed: Partial<AppSettings>): AppSettings {
  return {
    rscriptPath: normalizeExecutablePath(parsed.rscriptPath),
    pythonPath: normalizeExecutablePath(parsed.pythonPath),
    juliaPath: normalizeExecutablePath(parsed.juliaPath),
    helperDock: normalizeHelperDock(parsed.helperDock),
    rLintEnabled: normalizeRLintEnabled(parsed.rLintEnabled),
    theme: normalizeTheme(parsed.theme),
    aiProvider: normalizeAiProvider(parsed.aiProvider),
    lastProjectFolder: normalizeLastProjectFolder(parsed.lastProjectFolder),
  }
}

export function loadSettings(): AppSettings {
  const fromDesktop = readDesktopSettings()
  if (fromDesktop) {
    return normalizeParsedSettings(fromDesktop)
  }
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const parsed = JSON.parse(raw) as Partial<AppSettings>
    return normalizeParsedSettings(parsed)
  } catch {
    return { ...DEFAULTS }
  }
}

export function saveSettings(partial: Partial<AppSettings>): AppSettings {
  const current = loadSettings()
  const next: AppSettings = {
    rscriptPath:
      partial.rscriptPath === undefined
        ? current.rscriptPath
        : normalizeExecutablePath(partial.rscriptPath),
    pythonPath:
      partial.pythonPath === undefined
        ? current.pythonPath
        : normalizeExecutablePath(partial.pythonPath),
    juliaPath:
      partial.juliaPath === undefined
        ? current.juliaPath
        : normalizeExecutablePath(partial.juliaPath),
    helperDock:
      partial.helperDock === undefined
        ? current.helperDock
        : normalizeHelperDock(partial.helperDock),
    rLintEnabled:
      partial.rLintEnabled === undefined
        ? current.rLintEnabled
        : normalizeRLintEnabled(partial.rLintEnabled),
    theme: partial.theme === undefined ? current.theme : normalizeTheme(partial.theme),
    aiProvider:
      partial.aiProvider === undefined
        ? current.aiProvider
        : normalizeAiProvider(partial.aiProvider),
    lastProjectFolder:
      partial.lastProjectFolder === undefined
        ? current.lastProjectFolder
        : normalizeLastProjectFolder(partial.lastProjectFolder),
  }
  writeDesktopSettings(next)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* quota / private mode — still return the in-memory prefs */
  }
  return next
}

/**
 * Apply theme to `<html>` so CSS `[data-theme]` and `color-scheme` update.
 *
 * On Windows/Linux desktop, also sync the frameless Window Controls Overlay
 * (min/max/close) via `assertTitleBarOverlay`: Bright → light strip + dark
 * icons; Dark → charcoal + light icons.
 */
export function applyTheme(theme: AppTheme): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.dataset.theme = theme
  root.style.colorScheme = theme === 'bright' ? 'light' : 'dark'

  const desktop =
    typeof window !== 'undefined' && window.celloDesktop?.isDesktop
      ? window.celloDesktop
      : null

  // Sync WCO caption colors with Dark / Bright (Windows/Linux).
  if (typeof desktop?.assertTitleBarOverlay === 'function') {
    void desktop.assertTitleBarOverlay(theme)
  }
}
