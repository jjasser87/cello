/**
 * Desktop (Electron) helpers. No-ops in the browser (`npm run dev`).
 */

import type { DiskEntry } from './projectFs'

export type DesktopContentSizeMode = 'exact' | 'grow'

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
   * Resize the OS window to the measured cell+helper cluster.
   * `mode: 'grow'` only expands (helper open); `exact` may shrink (collapse).
   */
  setContentSize: (
    width: number,
    height: number,
    options?: { mode?: DesktopContentSizeMode },
  ) => Promise<unknown>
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

/**
 * Measure the desktop fit size (cluster + workspace padding + drag strip).
 *
 * Width uses the *intrinsic* hug (editor 80ch + ribbon + open side helper),
 * not the stretched cluster rect — open helpers may `width: 100%` to fill
 * leftover window space, which would otherwise equal the current frame and
 * skip grow-on-open.
 *
 * Height uses the laid-out cluster, and for top/bottom docks also ensures the
 * intrinsic ribbon-track + panel chrome is requested so flex-fill does not hide
 * the extra helper height from getBoundingClientRect.
 */
export function measureDesktopFitSize(): { width: number; height: number } | null {
  if (typeof document === 'undefined') return null
  const cluster = document.querySelector('.workspace-cluster')
  if (!(cluster instanceof HTMLElement)) return null

  const clusterRect = cluster.getBoundingClientRect()
  const workspace = document.querySelector('.workspace')
  let padX = 0
  let padY = 0
  if (workspace instanceof HTMLElement) {
    const styles = getComputedStyle(workspace)
    padX = (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0)
    padY = (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0)
  }

  const drag = document.querySelector('.window-chrome-drag')
  const dragH =
    drag instanceof HTMLElement ? drag.getBoundingClientRect().height : 0

  const rootStyles = getComputedStyle(document.documentElement)
  const ribbonW = parseFloat(rootStyles.getPropertyValue('--ribbon-width')) || 52
  const panelW = parseFloat(rootStyles.getPropertyValue('--panel-width')) || 420

  const main = document.querySelector('.main-window')
  let cellW = 0
  if (main instanceof HTMLElement) {
    cellW = main.getBoundingClientRect().width
  }
  if (!(cellW > 0)) {
    // Fall back to the CSS frame length when layout has not resolved yet.
    cellW = parseFloat(rootStyles.getPropertyValue('--cell-frame-width')) || 0
  }
  if (!(cellW > 0)) {
    cellW = clusterRect.width
  }

  const dock =
    workspace instanceof HTMLElement ? (workspace.dataset.dock ?? 'right') : 'right'
  const panelOpen =
    workspace instanceof HTMLElement && workspace.classList.contains('panel-open')
  const sideDock = dock === 'left' || dock === 'right'

  // Intrinsic hug: editor frame + ribbon; side helpers add panel width when open.
  // Top/bottom helpers stack on the cell — hug width stays the cell frame.
  let intrinsicW = cellW
  if (sideDock) {
    intrinsicW = cellW + ribbonW + (panelOpen ? panelW : 0)
  }

  // ceil avoids subpixel clipping under DPI scaling.
  let width = Math.ceil(intrinsicW + padX)
  let height = Math.ceil(dragH + clusterRect.height + padY)

  // Top/bottom helpers: flex-fill can make clusterRect.height == window height
  // even when the panel chrome needs more vertical room. Request the intrinsic
  // minimum (ribbon track + bar + panel) so the OS window can grow.
  if (panelOpen && (dock === 'top' || dock === 'bottom')) {
    const panelH = parseFloat(rootStyles.getPropertyValue('--panel-height')) || 280
    const barH = parseFloat(rootStyles.getPropertyValue('--ribbon-bar-size')) || 42
    const lane = document.querySelector('.workspace-lane')
    let trackMin = 220
    if (lane instanceof HTMLElement) {
      const minH = parseFloat(getComputedStyle(lane).minHeight)
      if (Number.isFinite(minH) && minH > 0) trackMin = minH
    }
    const intrinsic = Math.ceil(dragH + padY + trackMin + barH + panelH)
    height = Math.max(height, intrinsic)
  }

  if (!Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width < 200 || height < 200) return null
  return { width, height }
}
