import { useEffect } from 'react'
import { getDesktopApi, markDesktopDocument } from '../lib/desktop'

export type DesktopFitLayoutKey = {
  sidePanelOpen: boolean
  activePanel: string
  helperDock: string
  cellId: string
}

/**
 * In the Electron shell, mark the document for desktop chrome CSS.
 * The OS window is user-resizable; the UI fills it. The editor writing
 * surface stays 80ch and scrolls internally — we no longer hug/setContentSize
 * to the cell cluster. Web (`npm run dev`) is unchanged.
 */
export function useDesktopWindowFit(_layout: DesktopFitLayoutKey): void {
  useEffect(() => {
    const api = getDesktopApi()
    if (!api) return
    markDesktopDocument()
  }, [])
}
