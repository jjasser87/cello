/**
 * Editor font scaling for a strict 80-column writing surface.
 *
 * The cell stays exactly 80ch wide. When the available frame width changes,
 * font-size is solved so those 80 columns (+ pad + border) fill the frame —
 * never more than 80 columns.
 *
 * Side helpers keep at least `--panel-width`. If even a minimum readable
 * editor frame cannot share the workspace with that floor, helpers should
 * collapse to ribbon-only rather than stay cramped.
 */

export const EDITOR_COLS = 80

/** Comfort / fallback size when measurement is unavailable (matches CSS). */
export const EDITOR_FONT_SIZE_FALLBACK_REM = 0.92

/** Floor so a squeezed window stays readable. */
export const EDITOR_FONT_SIZE_MIN_PX = 10

/** Soft ceiling — still 80ch; avoids absurd type on ultrawide empty shells. */
export const EDITOR_FONT_SIZE_MAX_PX = 28

export type EditorFontScaleMetrics = {
  /** Pixel width available for `.main-window` (pad + border + 80ch). */
  frameWidthPx: number
  padXPx: number
  borderPx: number
  fontFamily: string
  minFontPx?: number
  maxFontPx?: number
}

export type EditorAvailableWidthInput = {
  workspaceInnerWidth: number
  ribbonWidth: number
  panelWidth: number
  panelHeight: number
  ribbonBarSize: number
  dock: 'left' | 'right' | 'top' | 'bottom'
  panelOpen: boolean
  /** Minimum editor frame width (80ch at min font + chrome). */
  minEditorFramePx: number
  /**
   * When true, apply collapse hysteresis so a width just above the min
   * frame does not immediately clear shouldCollapseHelpers.
   */
  collapseSticky?: boolean
}

export type EditorAvailableWidthResult = {
  /** Frame width to size the 80ch surface into. */
  frameWidthPx: number
  /**
   * True when an open side helper cannot keep `--panel-width` without
   * forcing the editor below its minimum readable frame — collapse to
   * ribbon-only.
   */
  shouldCollapseHelpers: boolean
}

/**
 * Extra room required before an auto-collapsed side helper is considered
 * "uncramped" again. Prevents threshold flicker while layout / desktop-fit
 * settle. Re-expand stays user-driven (ribbon click) — this band only stops
 * collapse from toggling every measurement.
 */
export const HELPER_COLLAPSE_HYSTERESIS_PX = 32

/**
 * Decide whether open side helpers should collapse, with hysteresis so a
 * single borderline width cannot flip collapse on every remeasure.
 *
 * - Collapse when `roomForEditor < minEditorFramePx`
 * - After a collapse (or while already collapsed by latch), stay collapsed
 *   until room clears the min frame by `HELPER_COLLAPSE_HYSTERESIS_PX`
 *   *and* the caller explicitly re-opens — this helper only gates the
 *   should-collapse signal for a still-open panel.
 */
export function shouldCollapseOpenSideHelpers(args: {
  roomForEditorPx: number
  minEditorFramePx: number
  /** Prior measurement already wanted collapse (hysteresis sticky). */
  collapseSticky?: boolean
}): boolean {
  const min = Math.max(0, args.minEditorFramePx)
  const room = args.roomForEditorPx
  if (args.collapseSticky) {
    return room < min + HELPER_COLLAPSE_HYSTERESIS_PX
  }
  return room < min
}

let probeCanvas: HTMLCanvasElement | null = null

/** Parse `12px` / `1.05rem` / bare numbers from CSS custom properties. */
export function resolveCssLengthPx(raw: string, rootFontPx: number): number {
  const trimmed = raw.trim()
  if (!trimmed) return 0
  const px = /^([\d.]+)px$/i.exec(trimmed)
  if (px) return parseFloat(px[1]!)
  const rem = /^([\d.]+)rem$/i.exec(trimmed)
  if (rem) return parseFloat(rem[1]!) * rootFontPx
  const n = parseFloat(trimmed)
  return Number.isFinite(n) ? n : 0
}

/**
 * Width of one `ch` (the glyph "0") for a monospace font at `fontSizePx`.
 * Uses canvas metrics so we do not need a laid-out DOM node.
 */
export function measureChWidthPx(fontSizePx: number, fontFamily: string): number {
  if (!(fontSizePx > 0)) return 0
  if (typeof document === 'undefined') {
    // Node tests / SSR: IBM Plex Mono-ish advance ≈ 0.6em.
    return fontSizePx * 0.6
  }
  if (!probeCanvas) {
    probeCanvas = document.createElement('canvas')
  }
  const ctx = probeCanvas.getContext('2d')
  if (!ctx) return fontSizePx * 0.6
  ctx.font = `${fontSizePx}px ${fontFamily}`
  const width = ctx.measureText('0').width
  return width > 0 ? width : fontSizePx * 0.6
}

/** Pixel width of the editor frame (80ch + horizontal pad + borders) at a font size. */
export function editorFrameWidthPx(
  fontSizePx: number,
  padXPx: number,
  borderPx: number,
  fontFamily: string,
): number {
  const ch = measureChWidthPx(fontSizePx, fontFamily)
  return EDITOR_COLS * ch + padXPx * 2 + borderPx * 2
}

/**
 * Solve font-size so 80ch + pad + border equals `frameWidthPx`.
 * `ch` scales linearly with font-size for monospace faces.
 */
export function fontSizeForEditorFrame(metrics: EditorFontScaleMetrics): number {
  const minFont = metrics.minFontPx ?? EDITOR_FONT_SIZE_MIN_PX
  const maxFont = metrics.maxFontPx ?? EDITOR_FONT_SIZE_MAX_PX
  const writing = metrics.frameWidthPx - metrics.padXPx * 2 - metrics.borderPx * 2
  if (!(writing > 0)) return minFont

  const ref = 100
  const chRef = measureChWidthPx(ref, metrics.fontFamily)
  if (!(chRef > 0)) return minFont

  const raw = (writing / EDITOR_COLS) * (ref / chRef)
  return Math.min(maxFont, Math.max(minFont, raw))
}

/**
 * Allocate horizontal space for the editor frame and decide whether open
 * side helpers must collapse so the 80ch surface can keep a readable size.
 *
 * Top/bottom docks stack helpers vertically — width tracks the editor, so
 * this path never requests a width-driven collapse.
 */
export function measureEditorAvailableWidth(
  input: EditorAvailableWidthInput,
): EditorAvailableWidthResult {
  const total = Math.max(0, input.workspaceInnerWidth)
  const sideDock = input.dock === 'left' || input.dock === 'right'

  if (!sideDock) {
    // Ribbon is a horizontal bar; editor uses the full content width.
    return {
      frameWidthPx: Math.max(input.minEditorFramePx, total),
      shouldCollapseHelpers: false,
    }
  }

  const ribbon = Math.max(0, input.ribbonWidth)
  if (!input.panelOpen) {
    return {
      frameWidthPx: Math.max(input.minEditorFramePx, total - ribbon),
      shouldCollapseHelpers: false,
    }
  }

  const panelFloor = Math.max(0, input.panelWidth)
  const roomForEditor = total - ribbon - panelFloor
  if (
    shouldCollapseOpenSideHelpers({
      roomForEditorPx: roomForEditor,
      minEditorFramePx: input.minEditorFramePx,
      collapseSticky: input.collapseSticky,
    })
  ) {
    // Helpers would be below their floor (or editor below readable min).
    return {
      frameWidthPx: Math.max(input.minEditorFramePx, total - ribbon),
      shouldCollapseHelpers: true,
    }
  }

  return {
    frameWidthPx: roomForEditor,
    shouldCollapseHelpers: false,
  }
}

export type EditorFrameTargetInput = {
  /** User drag width; null = fill whatever measureEditorAvailableWidth allows. */
  preferredFramePx: number | null
  workspaceInnerWidth: number
  ribbonWidth: number
  panelWidth: number
  dock: 'left' | 'right' | 'top' | 'bottom'
  panelOpen: boolean
  minEditorFramePx: number
  collapseSticky?: boolean
}

/**
 * Resolve the 80ch frame width after an optional user drag preference.
 *
 * - `preferredFramePx == null` → fill available (same as measureEditorAvailableWidth).
 * - Preferred wider than room-with-panel on a side dock → collapse helpers to
 *   ribbon-only so the editor can grow (never grows the OS window).
 * - Preferred is always clamped to [min readable, max room in the window].
 */
export function resolveEditorFrameTarget(
  input: EditorFrameTargetInput,
): EditorAvailableWidthResult {
  const fill = measureEditorAvailableWidth({
    workspaceInnerWidth: input.workspaceInnerWidth,
    ribbonWidth: input.ribbonWidth,
    panelWidth: input.panelWidth,
    panelHeight: 0,
    ribbonBarSize: 0,
    dock: input.dock,
    panelOpen: input.panelOpen,
    minEditorFramePx: input.minEditorFramePx,
    collapseSticky: input.collapseSticky,
  })

  if (input.preferredFramePx == null || !(input.preferredFramePx > 0)) {
    return fill
  }

  const preferred = input.preferredFramePx
  const min = Math.max(0, input.minEditorFramePx)
  const total = Math.max(0, input.workspaceInnerWidth)
  const sideDock = input.dock === 'left' || input.dock === 'right'
  const ribbon = sideDock ? Math.max(0, input.ribbonWidth) : 0
  const roomRibbonOnly = Math.max(min, total - ribbon)

  if (sideDock && input.panelOpen) {
    const panelFloor = Math.max(0, input.panelWidth)
    const roomWithPanel = total - ribbon - panelFloor
    // User dragged past what fits beside a full panel → collapse to ribbon-only.
    if (preferred > roomWithPanel + 0.5) {
      return {
        frameWidthPx: Math.min(roomRibbonOnly, Math.max(min, preferred)),
        shouldCollapseHelpers: true,
      }
    }
    const cramped = shouldCollapseOpenSideHelpers({
      roomForEditorPx: roomWithPanel,
      minEditorFramePx: min,
      collapseSticky: input.collapseSticky,
    })
    if (cramped) {
      return {
        frameWidthPx: Math.min(roomRibbonOnly, Math.max(min, preferred)),
        shouldCollapseHelpers: true,
      }
    }
    return {
      frameWidthPx: Math.min(Math.max(min, roomWithPanel), Math.max(min, preferred)),
      shouldCollapseHelpers: false,
    }
  }

  return {
    frameWidthPx: Math.min(roomRibbonOnly, Math.max(min, preferred)),
    shouldCollapseHelpers: false,
  }
}

/** Read layout CSS vars + workspace box; null when the shell is not mounted. */
export function readEditorLayoutViewport(): {
  workspaceInnerWidth: number
  ribbonWidth: number
  panelWidth: number
  panelHeight: number
  ribbonBarSize: number
  dock: 'left' | 'right' | 'top' | 'bottom'
  panelOpen: boolean
  padXPx: number
  borderPx: number
  fontFamily: string
} | null {
  if (typeof document === 'undefined') return null
  const workspace = document.querySelector('.workspace')
  if (!(workspace instanceof HTMLElement)) return null

  const styles = getComputedStyle(workspace)
  const padX =
    (parseFloat(styles.paddingLeft) || 0) + (parseFloat(styles.paddingRight) || 0)
  const inner = workspace.clientWidth - padX
  if (!(inner > 0)) return null

  const root = getComputedStyle(document.documentElement)
  const rootFont = parseFloat(root.fontSize) || 16
  const ribbonWidth = resolveCssLengthPx(root.getPropertyValue('--ribbon-width'), rootFont) || 52
  const panelWidth = resolveCssLengthPx(root.getPropertyValue('--panel-width'), rootFont) || 420
  const panelHeight = resolveCssLengthPx(root.getPropertyValue('--panel-height'), rootFont) || 280
  const ribbonBarSize =
    resolveCssLengthPx(root.getPropertyValue('--ribbon-bar-size'), rootFont) || 42
  const padXPx =
    resolveCssLengthPx(root.getPropertyValue('--cell-pad-x'), rootFont) || 1.05 * rootFont
  const borderPx = resolveCssLengthPx(root.getPropertyValue('--cell-border'), rootFont) || 1
  const fontFamily =
    root.getPropertyValue('--font-mono').trim() ||
    'IBM Plex Mono, SFMono-Regular, Menlo, monospace'

  const dockRaw = workspace.dataset.dock ?? 'right'
  const dock =
    dockRaw === 'left' || dockRaw === 'top' || dockRaw === 'bottom' || dockRaw === 'right'
      ? dockRaw
      : 'right'
  const panelOpen = workspace.classList.contains('panel-open')

  return {
    workspaceInnerWidth: inner,
    ribbonWidth,
    panelWidth,
    panelHeight,
    ribbonBarSize,
    dock,
    panelOpen,
    padXPx,
    borderPx,
    fontFamily,
  }
}

/**
 * Apply `--editor-font-size` on `:root` so `.cell-editor` / `.main-window`
 * resolve 80ch against the scaled mono metrics.
 */
export function applyEditorFontSizePx(fontSizePx: number): void {
  if (typeof document === 'undefined') return
  const next = `${fontSizePx}px`
  const root = document.documentElement
  if (root.style.getPropertyValue('--editor-font-size') === next) return
  root.style.setProperty('--editor-font-size', next)
}
