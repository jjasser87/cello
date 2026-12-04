import { useEffect, useRef } from 'react'
import {
  EDITOR_FONT_SIZE_MIN_PX,
  applyEditorFontSizePx,
  editorFrameWidthPx,
  fontSizeForEditorFrame,
  readEditorLayoutViewport,
  resolveEditorFrameTarget,
} from '../lib/editorFontScale'

export type EditorFontScaleLayoutKey = {
  sidePanelOpen: boolean
  helperDock: string
  /** User drag-resize preference; null fills available width. */
  preferredFramePx?: number | null
}

/**
 * Wait for the panel open/close width transition before deciding helpers are
 * too cramped. Collapsing on the first frame of the open animation fights the
 * CSS transition and can latch incorrectly.
 */
const COLLAPSE_SETTLE_MS = 320

/**
 * Scale the editor mono font so the 80ch writing surface fills the available
 * cell width (never more than 80 characters across). When an open side helper
 * cannot keep its panel floor without squeezing the editor below a readable
 * minimum, collapse to ribbon-only — but only after layout settles, and never
 * re-expand until the user opens a helper again (auto-collapse latch).
 * Does not resize the OS window.
 */
export function useEditorFontScale(
  layout: EditorFontScaleLayoutKey,
  collapseSidePanel: () => void,
): void {
  const { sidePanelOpen, helperDock } = layout
  const preferredFramePx = layout.preferredFramePx ?? null
  const lastFontPx = useRef(0)
  const lastInnerWidth = useRef(0)
  /** True after we auto-collapsed; cleared only when the user opens a helper. */
  const autoCollapsedRef = useRef(false)
  /** Sticky collapse band while the panel is still open and cramped. */
  const collapseStickyRef = useRef(false)
  const collapsingRef = useRef(false)
  const openSettledRef = useRef(true)

  // User (or app) opened a helper → allow a fresh collapse evaluation after settle.
  useEffect(() => {
    if (sidePanelOpen) {
      autoCollapsedRef.current = false
      collapsingRef.current = false
      openSettledRef.current = false
      const settle = window.setTimeout(() => {
        openSettledRef.current = true
      }, COLLAPSE_SETTLE_MS)
      return () => window.clearTimeout(settle)
    }
    openSettledRef.current = true
  }, [sidePanelOpen])

  useEffect(() => {
    let raf = 0
    let disposed = false
    let settleRaf = 0

    const publish = () => {
      if (disposed) return
      const viewport = readEditorLayoutViewport()
      if (!viewport) return

      const minEditorFramePx = editorFrameWidthPx(
        EDITOR_FONT_SIZE_MIN_PX,
        viewport.padXPx,
        viewport.borderPx,
        viewport.fontFamily,
      )

      const inner = viewport.workspaceInnerWidth
      const prevInner = lastInnerWidth.current
      const narrowed = prevInner > 0 && inner < prevInner - 1
      lastInnerWidth.current = inner

      // Preferred width comes from the cell drag handle; null fills available.
      // Never grows the OS window — cramped helpers collapse to ribbon-only.
      const allocation = resolveEditorFrameTarget({
        preferredFramePx,
        workspaceInnerWidth: viewport.workspaceInnerWidth,
        ribbonWidth: viewport.ribbonWidth,
        panelWidth: viewport.panelWidth,
        dock: viewport.dock,
        panelOpen: viewport.panelOpen,
        minEditorFramePx,
        collapseSticky: collapseStickyRef.current,
      })

      if (allocation.shouldCollapseHelpers && viewport.panelOpen) {
        collapseStickyRef.current = true
        // Do not collapse during the open transition. After settle, collapse
        // once if still cramped (or sooner if the workspace narrowed while
        // the panel was open). Latch so we never re-expand until the user
        // opens a helper again.
        const allowCollapse =
          !autoCollapsedRef.current &&
          !collapsingRef.current &&
          (openSettledRef.current || narrowed)
        if (allowCollapse) {
          collapsingRef.current = true
          autoCollapsedRef.current = true
          collapseSidePanel()
        }
        // Wait for panel-open to clear; next effect/observer pass rescales.
        return
      }

      if (!allocation.shouldCollapseHelpers) {
        collapseStickyRef.current = false
      }
      collapsingRef.current = false

      const fontPx = fontSizeForEditorFrame({
        frameWidthPx: allocation.frameWidthPx,
        padXPx: viewport.padXPx,
        borderPx: viewport.borderPx,
        fontFamily: viewport.fontFamily,
      })

      // Ignore subpixel jitter so font scale does not thrash on resize.
      if (Math.abs(fontPx - lastFontPx.current) < 0.25) return
      lastFontPx.current = fontPx
      applyEditorFontSizePx(fontPx)
    }

    const schedule = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        raf = 0
        publish()
      })
    }

    schedule()
    // Re-check once after open-settle so a still-cramped window collapses once.
    settleRaf = window.setTimeout(schedule, COLLAPSE_SETTLE_MS + 16)

    const workspace = document.querySelector('.workspace')
    // Observe the workspace (window-driven width) only — not the cluster.
    // Cluster size changes when we apply --editor-font-size; watching it
    // would retrigger scale in a loop.
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedule()) : null
    if (workspace && observer) observer.observe(workspace)

    window.addEventListener('resize', schedule)

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      window.clearTimeout(settleRaf)
      observer?.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [sidePanelOpen, helperDock, preferredFramePx, collapseSidePanel])
}
