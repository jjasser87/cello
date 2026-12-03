import { useEffect, useMemo, useState } from 'react'
import type { WorkspaceApi } from '../../hooks/useWorkspace'
import { findFileNode, pathFromRoot } from '../../lib/projectFile'
import { kernelLanguageFromSourcePath, MANIFEST_NAME } from '../../lib/folderProject'
import {
  binaryFallbackLabel,
  collectFileIds,
  isBinaryExtension,
  resolveFilePreviewId,
  shapeTextPreview,
  type FilePreviewContent,
} from '../../lib/filePreview'
import { joinProjectPath, readProjectText } from '../../lib/projectFs'
import { cellsToScript } from '../../lib/script'
import type { ProjectFile } from '../../types'

interface FilesPanelProps {
  api: WorkspaceApi
}

export function FilesPanel({ api }: FilesPanelProps) {
  const { state } = api
  const root = state.files[0]
  const [draftName, setDraftName] = useState<string | null>(null)
  const [previewId, setPreviewId] = useState<string | null>(null)
  const [preview, setPreview] = useState<FilePreviewContent | null>(null)
  const isDisk = state.filesSource === 'disk'

  const projectName = state.meta.name || root?.name || 'project'
  const fileIds = useMemo(() => collectFileIds(state.files), [state.files])
  const resolvedPreviewId = resolveFilePreviewId(previewId, fileIds)
  const previewNode = useMemo(() => {
    if (!resolvedPreviewId) return null
    return findFileNode(state.files, resolvedPreviewId)
  }, [resolvedPreviewId, state.files])

  const previewPath = useMemo(() => {
    if (!previewNode) return null
    if (previewNode.id.startsWith('disk:')) return previewNode.id.slice('disk:'.length)
    return pathFromRoot(state.files, previewNode.id)
  }, [previewNode, state.files])

  // Sync-shaped preview (virtual tree + known binary). Disk text loads async below.
  // Do not key off scriptPath after click — selectProjectFile updates it first.
  const syncPreview = useMemo((): FilePreviewContent | null => {
    if (!resolvedPreviewId || !previewNode || previewPath === null) return null
    if (isBinaryExtension(previewNode.name)) {
      return {
        status: 'ready',
        form: 'binary',
        label: binaryFallbackLabel(previewNode.name),
      }
    }
    if (isDisk) return null
    // Virtual trees synthesize each language mirror from matching cells
    // (same split as folder Save: analysis.R / .py / .jl / .js).
    const sourceLanguage = kernelLanguageFromSourcePath(previewPath)
    if (sourceLanguage) {
      return shapeTextPreview(
        previewNode.name,
        cellsToScript(state.cells, sourceLanguage, state.language),
      )
    }
    return {
      status: 'ready',
      form: 'unavailable',
      message:
        'Virtual project placeholder — open a folder to preview real file contents.',
    }
  }, [
    isDisk,
    previewNode,
    previewPath,
    resolvedPreviewId,
    state.cells,
    state.language,
  ])

  useEffect(() => {
    if (!isDisk || !resolvedPreviewId || !previewNode || previewPath === null) {
      return
    }
    if (isBinaryExtension(previewNode.name)) return

    let cancelled = false
    const projectRoot = state.projectRoot
    const fileName = previewNode.name
    const rel = previewPath

    void (async () => {
      // Defer so the effect itself does not setState synchronously (oxlint).
      await Promise.resolve()
      if (cancelled) return
      setPreview({ status: 'loading' })

      if (!projectRoot) {
        if (!cancelled) {
          setPreview({
            status: 'ready',
            form: 'unavailable',
            message: 'No project folder is open.',
          })
        }
        return
      }

      const abs = joinProjectPath(projectRoot, rel)
      const result = await readProjectText(abs)
      if (cancelled) return
      if (!result.ok) {
        setPreview({ status: 'error', message: result.error })
        return
      }
      setPreview(shapeTextPreview(fileName, result.text))
    })()

    return () => {
      cancelled = true
    }
  }, [isDisk, previewNode, previewPath, resolvedPreviewId, state.projectRoot])

  const openPreview = (id: string) => {
    api.selectProjectFile(id)
    // List → detail always opens; Back / × / Esc return to the list (Env close).
    setPreviewId(id)
    setPreview({ status: 'loading' })
  }

  const closePreview = () => {
    setPreviewId(null)
    setPreview(null)
  }

  useEffect(() => {
    if (!resolvedPreviewId) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setPreviewId(null)
        setPreview(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [resolvedPreviewId])

  const activePreview = syncPreview ?? (resolvedPreviewId ? preview : null)

  return (
    <div className={`file-tree${resolvedPreviewId ? ' is-previewing' : ''}`}>
      <div className="file-project-head">
        {draftName !== null ? (
          <input
            className="file-project-name-input"
            value={draftName}
            aria-label="Project name"
            autoFocus
            onChange={(event) => setDraftName(event.target.value)}
            onBlur={() => {
              api.renameProject(draftName)
              setDraftName(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                api.renameProject(draftName)
                setDraftName(null)
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setDraftName(null)
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="file-project-name"
            title="Rename project"
            onClick={() => setDraftName(projectName)}
          >
            {projectName}
          </button>
        )}
        <span className="muted small mono file-ext-badge">
          {isDisk ? MANIFEST_NAME : '.cello'}
        </span>
      </div>

      {isDisk && state.projectRoot ? (
        <p className="muted small file-script-line" title={state.projectRoot}>
          Folder: <code>{state.projectRoot}</code>
        </p>
      ) : null}

      <p className="muted small file-script-line">
        Active script: <code>{state.scriptPath}</code>
      </p>

      {resolvedPreviewId && previewNode ? (
        <FilePreviewPane
          fileName={previewNode.name}
          relativePath={previewPath ?? previewNode.name}
          content={activePreview}
          onBack={closePreview}
        />
      ) : (
        <>
          {isDisk ? (
            <div className="file-disk-toolbar">
              <label className="file-disk-toggle">
                <input
                  type="checkbox"
                  checked={!state.hideSidecar}
                  onChange={(event) => api.setHideSidecar(!event.target.checked)}
                />
                <span className="muted small">Show .cello/</span>
              </label>
              <label className="file-disk-toggle">
                <input
                  type="checkbox"
                  checked={state.saveOutputs}
                  onChange={(event) => api.setSaveOutputs(event.target.checked)}
                />
                <span
                  className="muted small"
                  title="When on, Save also writes plots/console/data under .cello/runs/"
                >
                  Save outputs
                </span>
              </label>
              <button
                type="button"
                className="file-refresh-btn"
                title="Refresh folder listing"
                onClick={() => void api.refreshDiskFiles()}
              >
                Refresh
              </button>
            </div>
          ) : (
            <p className="muted small">
              Use <strong>Open folder…</strong> in the command palette for a real disk project (
              {MANIFEST_NAME} + .cello/).
            </p>
          )}

          {root ? (
            <FileNode
              node={root}
              depth={0}
              isRoot
              activePath={state.scriptPath}
              api={api}
              diskMode={isDisk}
              defaultOpen
              onOpenFile={openPreview}
            />
          ) : (
            <div className="empty-state">No project files yet.</div>
          )}
        </>
      )}
    </div>
  )
}

function FilePreviewPane({
  fileName,
  relativePath,
  content,
  onBack,
}: {
  fileName: string
  relativePath: string
  content: FilePreviewContent | null
  onBack: () => void
}) {
  return (
    <div
      className="file-preview"
      id="file-preview-pane"
      role="region"
      aria-label={`${fileName} contents`}
    >
      <div className="file-preview-header">
        <button
          type="button"
          className="file-preview-back"
          onClick={onBack}
          aria-label="Back to file list"
        >
          ← Files
        </button>
        <div className="file-preview-title">
          <strong className="mono" title={relativePath}>
            {fileName}
          </strong>
          <span className="muted small mono" title={relativePath}>
            {relativePath}
          </span>
        </div>
        <button
          type="button"
          className="file-preview-close"
          aria-label="Close preview"
          onClick={onBack}
        >
          ×
        </button>
      </div>

      {content?.status === 'ready' && content.form === 'text' && content.truncated ? (
        <p className="file-preview-cue muted small">
          Too large — showing a truncated preview.
        </p>
      ) : null}

      <div className="file-preview-body">
        <FilePreviewBody content={content} />
      </div>
    </div>
  )
}

function FilePreviewBody({ content }: { content: FilePreviewContent | null }) {
  if (!content || content.status === 'loading') {
    return <p className="muted small">Loading…</p>
  }
  if (content.status === 'error') {
    return <p className="file-preview-fallback muted small">{content.message}</p>
  }
  if (content.form === 'binary') {
    return (
      <div className="file-preview-fallback">
        <p className="muted small">{content.label}</p>
        <p className="muted small">Open it outside Cello to inspect binary contents.</p>
      </div>
    )
  }
  if (content.form === 'unavailable') {
    return <p className="file-preview-fallback muted small">{content.message}</p>
  }
  return (
    <pre className="file-preview-text mono" data-language={content.language}>
      {content.text || '(empty file)'}
    </pre>
  )
}

function FileNode({
  node,
  depth,
  isRoot,
  activePath,
  api,
  diskMode,
  defaultOpen = false,
  onOpenFile,
}: {
  node: ProjectFile
  depth: number
  isRoot?: boolean
  activePath: string
  api: WorkspaceApi
  diskMode: boolean
  defaultOpen?: boolean
  onOpenFile: (id: string) => void
}) {
  const [open, setOpen] = useState(defaultOpen || depth < 2)
  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(node.name)
  const [adding, setAdding] = useState<'file' | 'folder' | null>(null)
  const [addName, setAddName] = useState('')

  const nodePath = useMemo(() => {
    if (node.id.startsWith('disk:')) return node.id.slice('disk:'.length)
    return pathFromRoot(api.state.files, node.id)
  }, [api.state.files, node.id])
  const isActive = node.kind === 'file' && nodePath === activePath

  const commitRename = () => {
    api.renameProjectFile(node.id, draft)
    setRenaming(false)
  }

  const commitAdd = () => {
    if (!adding) return
    api.addProjectFile(node.id, adding, addName || (adding === 'folder' ? 'folder' : 'untitled.txt'))
    setAdding(null)
    setAddName('')
    setOpen(true)
  }

  return (
    <div className={`file-node depth-${Math.min(depth, 4)}${isActive ? ' is-active' : ''}`}>
      <div className="file-row" style={{ paddingLeft: depth ? depth * 12 : 0 }}>
        {node.kind === 'folder' ? (
          <button
            type="button"
            className="file-twist"
            aria-expanded={open}
            aria-label={open ? 'Collapse folder' : 'Expand folder'}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="file-twist is-leaf" aria-hidden>
            ·
          </span>
        )}

        {renaming && !diskMode ? (
          <input
            className="file-rename-input"
            value={draft}
            aria-label={`Rename ${node.kind}`}
            autoFocus
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitRename}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitRename()
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setDraft(node.name)
                setRenaming(false)
              }
            }}
          />
        ) : (
          <button
            type="button"
            className={`file-label${isActive ? ' is-active' : ''}${isRoot ? ' is-root' : ''}`}
            onClick={() => {
              if (node.kind === 'folder') {
                setOpen((v) => !v)
                return
              }
              onOpenFile(node.id)
            }}
            onDoubleClick={() => {
              if (diskMode) return
              setDraft(node.name)
              setRenaming(true)
            }}
            title={
              node.kind === 'file'
                ? diskMode
                  ? 'Preview file · mark as active script path'
                  : 'Preview file · set active script · double-click to rename'
                : diskMode
                  ? 'Folder'
                  : 'Double-click to rename'
            }
            aria-expanded={node.kind === 'file' ? undefined : open}
            aria-controls={node.kind === 'file' ? 'file-preview-pane' : undefined}
          >
            {node.name}
          </button>
        )}

        {!diskMode ? (
          <div className="file-ops">
            {node.kind === 'folder' ? (
              <>
                <button
                  type="button"
                  title="New file"
                  aria-label="New file"
                  onClick={() => {
                    setAdding('file')
                    setAddName('')
                    setOpen(true)
                  }}
                >
                  +
                </button>
                <button
                  type="button"
                  title="New folder"
                  aria-label="New folder"
                  onClick={() => {
                    setAdding('folder')
                    setAddName('')
                    setOpen(true)
                  }}
                >
                  ▤
                </button>
              </>
            ) : null}
            {!isRoot ? (
              <button
                type="button"
                title="Delete"
                aria-label={`Delete ${node.name}`}
                onClick={() => api.deleteProjectFile(node.id)}
              >
                ×
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {adding && node.kind === 'folder' && !diskMode ? (
        <div className="file-add-row" style={{ paddingLeft: (depth + 1) * 12 }}>
          <span className="muted small">{adding === 'folder' ? 'folder' : 'file'}</span>
          <input
            className="file-rename-input"
            value={addName}
            placeholder={adding === 'folder' ? 'folder-name' : 'name.ext'}
            aria-label={`New ${adding} name`}
            autoFocus
            onChange={(event) => setAddName(event.target.value)}
            onBlur={() => {
              if (addName.trim()) commitAdd()
              else setAdding(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitAdd()
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setAdding(null)
              }
            }}
          />
        </div>
      ) : null}

      {node.kind === 'folder' && open && node.children && node.children.length > 0 ? (
        <div className="file-children">
          {node.children.map((child) => (
            <FileNode
              key={child.id}
              node={child}
              depth={depth + 1}
              activePath={activePath}
              api={api}
              diskMode={diskMode}
              onOpenFile={onOpenFile}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
