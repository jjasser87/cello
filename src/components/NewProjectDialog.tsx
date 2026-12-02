import { useEffect, useId, useRef, useState } from 'react'

export type NewProjectChoice = 'create-folder' | 'use-existing'

export type NewProjectDialogResult =
  | { action: 'create-folder'; name: string }
  | { action: 'use-existing' }
  | { action: 'cancel' }

interface NewProjectDialogProps {
  onResolve: (result: NewProjectDialogResult) => void
}

/**
 * Settings / palette “New project” chooser: create a folder or use an existing one.
 */
export function NewProjectDialog({ onResolve }: NewProjectDialogProps) {
  const titleId = useId()
  const nameId = useId()
  const [choice, setChoice] = useState<NewProjectChoice>('create-folder')
  const [name, setName] = useState('untitled')
  const nameRef = useRef<HTMLInputElement>(null)
  const firstOptionRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (choice === 'create-folder') nameRef.current?.focus()
      else firstOptionRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [choice])

  const continueAction = () => {
    if (choice === 'create-folder') {
      const trimmed = name.trim() || 'untitled'
      onResolve({ action: 'create-folder', name: trimmed })
      return
    }
    onResolve({ action: 'use-existing' })
  }

  return (
    <div
      className="palette-root"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onResolve({ action: 'cancel' })
      }}
    >
      <div
        className="palette new-project-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            onResolve({ action: 'cancel' })
            return
          }
          if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
            event.preventDefault()
            continueAction()
          }
        }}
      >
        <div className="palette-settings-header">
          <span className="palette-back" aria-hidden="true" />
          <h2 id={titleId}>
            <img className="brand-mark" src="/cello-logo.png" alt="" width={22} height={22} />
            New project
          </h2>
          <button
            type="button"
            className="palette-back"
            onClick={() => onResolve({ action: 'cancel' })}
            aria-label="Close"
          >
            ×
          </button>
        </div>

        <div className="palette-settings-body new-project-body">
          <p className="palette-settings-note muted small">
            Choose how this project should live on disk. Each folder is one Cello project (
            <code>cello.json</code> + <code>.cello/</code>).
          </p>

          <div className="new-project-choices" role="radiogroup" aria-label="Project location">
            <button
              ref={firstOptionRef}
              type="button"
              role="radio"
              aria-checked={choice === 'create-folder'}
              className={`new-project-choice ${choice === 'create-folder' ? 'is-active' : ''}`}
              onClick={() => setChoice('create-folder')}
            >
              <span className="new-project-choice-title">Create folder</span>
              <span className="new-project-choice-desc muted small">
                Pick a parent location and create a new folder with a fresh Cello project inside.
              </span>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={choice === 'use-existing'}
              className={`new-project-choice ${choice === 'use-existing' ? 'is-active' : ''}`}
              onClick={() => setChoice('use-existing')}
            >
              <span className="new-project-choice-title">Use existing folder</span>
              <span className="new-project-choice-desc muted small">
                Pick a folder. If it already has a Cello project, open it; otherwise initialize one
                there.
              </span>
            </button>
          </div>

          {choice === 'create-folder' ? (
            <label className="palette-pref-stack" htmlFor={nameId}>
              <span className="palette-pref-label">Folder name</span>
              <input
                ref={nameRef}
                id={nameId}
                className="palette-pref-input"
                type="text"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="untitled"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
          ) : null}

          <div className="palette-pref-row new-project-actions">
            <button type="button" className="palette-pref-action" onClick={continueAction}>
              Continue
            </button>
            <button
              type="button"
              className="palette-pref-action"
              onClick={() => onResolve({ action: 'cancel' })}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
