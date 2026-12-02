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
    const afterAnim = window.setTimeout(schedule, 280)

    const cluster = document.querySelector('.workspace-cluster')
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => schedule()) : null
    if (cluster && observer) observer.observe(cluster)

    const lane = document.querySelector('.workspace-lane')
    if (lane && observer) observer.observe(lane)

    // Do not remasure on window.resize — maximize / manual resize only changes
    // empty space around the cluster; helper toggles drive fit via layout keys
    // + ResizeObserver on the cluster/lane.

    return () => {
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      window.clearTimeout(afterAnim)
      observer?.disconnect()
    }
  }, [sidePanelOpen, activePanel, helperDock, cellId])
}
