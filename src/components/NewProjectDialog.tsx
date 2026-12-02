import { useEffect, useId, useRef, useState } from 'react'
import { joinProjectPath, pickParentDirectory, sanitizeFolderName } from '../lib/projectFs'

export type NewProjectChoice = 'create-folder' | 'use-existing'

export type NewProjectDialogResult =
  | { action: 'create-folder'; name: string; parent: string }
  | { action: 'use-existing' }
  | { action: 'cancel' }

interface NewProjectDialogProps {
  onResolve: (result: NewProjectDialogResult) => void
}

/** Human-readable parent label (desktop absolute path, or browser folder name). */
function formatParentLabel(path: string): string {
  if (path.startsWith('web:')) {
    const name = path.split(':')[1] || 'folder'
    return `${name} (chosen in browser)`
  }
  return path
}

function formatCreatePreview(parent: string, folderName: string): string {
  if (parent.startsWith('web:')) {
    const name = parent.split(':')[1] || 'folder'
    return `${name}/${folderName}`
  }
  return joinProjectPath(parent, folderName)
}

/**
 * Settings / palette “New project” chooser: create a folder or use an existing one.
 * Create folder requires an explicit parent location before Create is enabled.
 */
export function NewProjectDialog({ onResolve }: NewProjectDialogProps) {
  const titleId = useId()
  const nameId = useId()
  const parentId = useId()
  const [choice, setChoice] = useState<NewProjectChoice>('create-folder')
  const [name, setName] = useState('untitled')
  const [parent, setParent] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [pickError, setPickError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const firstOptionRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (choice === 'create-folder') nameRef.current?.focus()
      else firstOptionRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [choice])

  const folderName = sanitizeFolderName(name)
  const parentLabel = parent ? formatParentLabel(parent) : null
  const previewPath = parent ? formatCreatePreview(parent, folderName) : null
  const canCreate = Boolean(parent) && !picking

  const pickParent = async () => {
    setPicking(true)
    setPickError(null)
    try {
      const picked = await pickParentDirectory()
      if (!picked.ok) {
        if (picked.cancelled) return
        setPickError(picked.error)
        return
      }
      setParent(picked.path)
    } finally {
      setPicking(false)
    }
  }

  const continueAction = () => {
    if (choice === 'create-folder') {
      if (!parent) {
        setPickError('Choose where to create the folder first.')
        return
      }
      onResolve({ action: 'create-folder', name: folderName, parent })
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
                You choose the parent folder. Cello creates a new named folder inside it.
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
            <>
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

              <div className="palette-pref-stack" id={parentId}>
                <span className="palette-pref-label">Create inside</span>
                <p
                  className={`new-project-parent-path ${parent ? '' : 'is-empty'}`}
                  aria-live="polite"
                >
                  {parentLabel ?? 'No location chosen yet — pick a parent folder.'}
                </p>
                <div className="palette-pref-row">
                  <button
                    type="button"
                    className="palette-pref-action"
                    disabled={picking}
                    onClick={() => void pickParent()}
                  >
                    {parent ? 'Change location…' : 'Choose location…'}
                  </button>
                </div>
                {previewPath ? (
                  <p className="palette-settings-note muted small new-project-preview">
                    Will create: <code>{previewPath}</code>
                  </p>
                ) : (
                  <p className="palette-settings-note muted small">
                    Required: choose where on disk the new folder should be created. There is no
                    default location.
                  </p>
                )}
                {pickError ? (
                  <p className="palette-settings-status is-warn muted small" role="alert">
                    {pickError}
                  </p>
                ) : null}
              </div>
            </>
          ) : null}

          <div className="palette-pref-row new-project-actions">
            <button
              type="button"
              className="palette-pref-action"
              disabled={choice === 'create-folder' && !canCreate}
              onClick={continueAction}
            >
              {choice === 'create-folder' ? 'Create' : 'Continue'}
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
