import { useEffect } from 'react'
import {
  getDesktopApi,
  markDesktopDocument,
  measureDesktopFitSize,
} from '../lib/desktop'

export type DesktopFitLayoutKey = {
  sidePanelOpen: boolean
  activePanel: string
  helperDock: string
  cellId: string
}

/**
 * In the Electron shell, grow/shrink the OS window when helper panels open or
 * close so the helper chrome is not cramped inside leftover space. Maximized /
 * fullscreen windows are left alone (UI fills; editor stays 80ch). Manual
 * resize between helper toggles still fills. Web (`npm run dev`) is unchanged.
 *
 * Fit is driven only by layout keys (+ a couple of post-animation remasures).
 * Do not ResizeObserver the cluster/lane: `useEditorFontScale` changes
 * `--editor-font-size` (and thus cell/cluster width), which would chase
 * setContentSize → workspace resize → font scale → infinite loop.
 */
export function useDesktopWindowFit(layout: DesktopFitLayoutKey): void {
  const { sidePanelOpen, activePanel, helperDock, cellId } = layout

  useEffect(() => {
    const api = getDesktopApi()
    if (!api) return

    markDesktopDocument()

    let lastW = 0
    let lastH = 0
    let raf = 0
    let disposed = false

    const publish = () => {
      if (disposed) return
      const size = measureDesktopFitSize()
      if (!size) return
      // Ignore 1px jitter from subpixel layout / DPI.
      if (Math.abs(size.width - lastW) <= 1 && Math.abs(size.height - lastH) <= 1) {
        return
      }
      lastW = size.width
      lastH = size.height
      // Open: grow to fit (never shrink a user-widened window).
      // Close / initial: exact hug so the frame matches editor + ribbon.
      const mode = sidePanelOpen ? 'grow' : 'exact'
      void api.setContentSize(size.width, size.height, { mode })
    }

    const schedule = () => {
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        raf = 0
        publish()
      })
    }

    schedule()
    // Panel open/close animates (~240ms); remeasure after the transition.
    // A second pass catches late font-scale application without observing
    // the cluster continuously.
    const afterAnim = window.setTimeout(schedule, 280)
    const afterSettle = window.setTimeout(schedule, 480)

    // Do not remasure on window.resize — maximize / manual resize only changes
    // empty space around the cluster; helper toggles drive fit via layout keys.

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      window.clearTimeout(afterAnim)
      window.clearTimeout(afterSettle)
    }
  }, [sidePanelOpen, activePanel, helperDock, cellId])
}
