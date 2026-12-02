/**
 * Desktop (Electron) helpers. No-ops in the browser (`npm run dev`).
 */

import type { DiskEntry } from './projectFs'

export type CelloDesktopApi = {
  isDesktop: true
  /** Electron process.platform when preload exposes it (`darwin` / `win32` / …). */
  platform?: string
  setContentSize: (width: number, height: number) => Promise<unknown>
  minimize: () => Promise<unknown>
  maximizeToggle: () => Promise<unknown>
  close: () => Promise<unknown>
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
 * Legacy hug-window measure (cluster + padding + drag strip).
 * Kept for tests / callers; the desktop shell no longer drives OS size from
 * this — the UI fills the user-resized window and the editor stays 80ch.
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

  // ceil avoids subpixel clipping under DPI scaling.
  const width = Math.ceil(clusterRect.width + padX)
  const height = Math.ceil(dragH + clusterRect.height + padY)
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width < 200 || height < 200) return null
  return { width, height }
}
