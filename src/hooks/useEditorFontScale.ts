import { useEffect, useRef } from 'react'
import {
  EDITOR_FONT_SIZE_MIN_PX,
  applyEditorFontSizePx,
  editorFrameWidthPx,
  fontSizeForEditorFrame,
  measureEditorAvailableWidth,
  readEditorLayoutViewport,
} from '../lib/editorFontScale'

export type EditorFontScaleLayoutKey = {
  sidePanelOpen: boolean
  helperDock: string
}

/**
 * Scale the editor mono font so the 80ch writing surface fills the available
 * cell width. When an open side helper cannot keep its panel floor without
 * squeezing the editor below a readable minimum, collapse to ribbon-only.
 */
export function useEditorFontScale(
  layout: EditorFontScaleLayoutKey,
  collapseSidePanel: () => void,
): void {
  const { sidePanelOpen, helperDock } = layout
  const lastFontPx = useRef(0)
  const collapsingRef = useRef(false)

  useEffect(() => {
    let raf = 0
    let disposed = false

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

      const allocation = measureEditorAvailableWidth({
        workspaceInnerWidth: viewport.workspaceInnerWidth,
        ribbonWidth: viewport.ribbonWidth,
        panelWidth: viewport.panelWidth,
        panelHeight: viewport.panelHeight,
        ribbonBarSize: viewport.ribbonBarSize,
        dock: viewport.dock,
        panelOpen: viewport.panelOpen,
        minEditorFramePx,
      })

      if (allocation.shouldCollapseHelpers && viewport.panelOpen) {
        if (!collapsingRef.current) {
          collapsingRef.current = true
          collapseSidePanel()
        }
        // Wait for panel-open to clear; next effect/observer pass rescales.
        return
      }
      collapsingRef.current = false

      const fontPx = fontSizeForEditorFrame({
        frameWidthPx: allocation.frameWidthPx,
        padXPx: viewport.padXPx,
        borderPx: viewport.borderPx,
        fontFamily: viewport.fontFamily,
      })

      // Ignore subpixel jitter so desktop fit + scale do not feedback-loop.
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

    const workspace = document.querySelector('.workspace')
    const cluster = document.querySelector('.workspace-cluster')
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedule()) : null
    if (workspace && observer) observer.observe(workspace)
    if (cluster && observer) observer.observe(cluster)

    window.addEventListener('resize', schedule)

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      observer?.disconnect()
      window.removeEventListener('resize', schedule)
    }
  }, [sidePanelOpen, helperDock, collapseSidePanel])
}
