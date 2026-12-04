import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { HelperDock } from '../types'

export type EditorResizeEdge = 'left' | 'right'

export type EditorCellResizeApi = {
  /** User-chosen frame width in px; null fills available space. */
  preferredFramePx: number | null
  /** Side of `.main-window` that hosts the drag handle. */
  edge: EditorResizeEdge
  dragging: boolean
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void
  /** Double-click handle → return to auto-fill. */
  onDoubleClick: () => void
}

/**
 * Drag-resize the editor cell inside the fixed OS window.
 * Preferred width feeds `useEditorFontScale` so 80ch stays exact (font scales).
 * Does not resize the Electron OS window — only the in-app cell frame.
 */
export function useEditorCellResize(helperDock: HelperDock): EditorCellResizeApi {
  const [preferredFramePx, setPreferredFramePx] = useState<number | null>(null)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startWidth: number
    edge: EditorResizeEdge
  } | null>(null)

  const edge: EditorResizeEdge = helperDock === 'left' ? 'left' : 'right'

  const endDrag = useCallback((target: HTMLElement, pointerId: number) => {
    dragRef.current = null
    setDragging(false)
    document.body.classList.remove('is-editor-resizing')
    try {
      target.releasePointerCapture(pointerId)
    } catch {
      /* already released */
    }
  }, [])

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      const main = document.querySelector('.main-window')
      if (!(main instanceof HTMLElement)) return
      const width = main.getBoundingClientRect().width
      if (!(width > 0)) return
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startWidth: width,
        edge,
      }
      setDragging(true)
      document.body.classList.add('is-editor-resizing')
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    [edge],
  )

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const delta = event.clientX - drag.startX
    const signed = drag.edge === 'right' ? delta : -delta
    const next = Math.round(drag.startWidth + signed)
    if (next > 0) setPreferredFramePx(next)
  }, [])

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const drag = dragRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      endDrag(event.currentTarget, event.pointerId)
    },
    [endDrag],
  )

  const onDoubleClick = useCallback(() => {
    setPreferredFramePx(null)
  }, [])

  return {
    preferredFramePx,
    edge,
    dragging,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onDoubleClick,
  }
}
