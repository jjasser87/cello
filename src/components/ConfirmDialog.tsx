import { useEffect, useId, useRef } from 'react'
import { createPortal } from 'react-dom'

export interface ConfirmDialogProps {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  /** Destructive confirm (amber warn styling). Default true. */
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Small modal confirm matching the palette / new-project chrome.
 * Portals to document.body so ribbon layout is unchanged.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = true,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId()
  const messageId = useId()
  const confirmRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const frame = requestAnimationFrame(() => confirmRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  return createPortal(
    <div
      className="palette-root confirm-dialog-root"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        className="palette confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            onConfirm()
          }
        }}
      >
        <div className="palette-settings-header">
          <span className="palette-back" aria-hidden="true" />
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="palette-back"
            onClick={onCancel}
            aria-label="Close"
          >
            ×
          </button>
        </div>
        <div className="palette-settings-body confirm-dialog-body">
          <p id={messageId} className="confirm-dialog-message">
            {message}
          </p>
          <div className="palette-pref-row confirm-dialog-actions">
            <button
              ref={confirmRef}
              type="button"
              className={`palette-pref-action${danger ? ' is-danger' : ''}`}
              onClick={onConfirm}
            >
              {confirmLabel}
            </button>
            <button type="button" className="palette-pref-action" onClick={onCancel}>
              {cancelLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
