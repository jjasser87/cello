import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppTheme, HelperDock, KernelLanguage, PanelId } from '../types'
import { languageLabel, nextKernelLanguage } from '../lib/script'

const HELPER_DOCK_OPTIONS: { id: HelperDock; label: string }[] = [
  { id: 'right', label: 'Right' },
  { id: 'left', label: 'Left' },
  { id: 'top', label: 'Top' },
  { id: 'bottom', label: 'Bottom' },
]

const THEME_OPTIONS: { id: AppTheme; label: string }[] = [
  { id: 'dark', label: 'Dark (cello-wood)' },
  { id: 'bright', label: 'Bright' },
]

export type CommandId =
  | `panel:${PanelId}`
  | 'prev-cell'
  | 'next-cell'
  | 'toggle-explain'
  | 'run'
  | 'run-all'
  | 'reset'
  | 'toggle-language'
  | 'toggle-cell-language'
  | 'new-project'
  | 'save-project'
  | 'open-project'
  | 'open-folder'
  | 'settings'

export interface CommandItem {
  id: CommandId
  label: string
  hint?: string
  group: 'Navigate' | 'Panels' | 'Kernel' | 'Project' | 'Settings'
}

const PANEL_COMMANDS: { id: PanelId; label: string }[] = [
  { id: 'console', label: 'Console' },
  { id: 'plot', label: 'Plot' },
  { id: 'data', label: 'Data' },
  { id: 'env', label: 'Env' },
  { id: 'structure', label: 'Flow' },
  { id: 'cells', label: 'Cells' },
  { id: 'explain', label: 'Explain' },
  { id: 'files', label: 'Files' },
  { id: 'ai', label: 'Agent' },
]

function buildCommands(language: KernelLanguage): CommandItem[] {
  const panels: CommandItem[] = PANEL_COMMANDS.map((panel) => ({
    id: `panel:${panel.id}`,
    label: `Go to ${panel.label}`,
    hint: 'Ribbon',
    group: 'Panels',
  }))
  const next = nextKernelLanguage(language)

  return [
    {
      id: 'prev-cell',
      label: 'Previous cell',
      hint: 'Alt+↑',
      group: 'Navigate',
    },
    {
      id: 'next-cell',
      label: 'Next cell',
      hint: 'Alt+↓',
      group: 'Navigate',
    },
    {
      id: 'toggle-explain',
      label: 'Explain cell',
      hint: 'Purpose doc',
      group: 'Navigate',
    },
    ...panels,
    {
      id: 'run',
      label: 'Run cell',
      hint: '⌘/Ctrl+Enter',
      group: 'Kernel',
    },
    {
      id: 'run-all',
      label: 'Run all cells',
      group: 'Kernel',
    },
    {
      id: 'reset',
      label: 'Reset kernel',
      group: 'Kernel',
    },
    {
      id: 'toggle-language',
      label: `Switch project to ${languageLabel(next)}`,
      hint: `${languageLabel(language)} → ${languageLabel(next)} (resets cells)`,
      group: 'Kernel',
    },
    {
      id: 'toggle-cell-language',
      label: 'Cycle cell language',
      hint: 'R → Python → Julia → JS (keeps project)',
      group: 'Kernel',
    },
    {
      id: 'new-project',
      label: 'New project',
      hint: 'Create or use folder',
      group: 'Project',
    },
    {
      id: 'open-folder',
      label: 'Open folder…',
      hint: 'cello.json',
      group: 'Project',
    },
    {
      id: 'save-project',
      label: 'Save project…',
      hint: '⌘/Ctrl+S',
      group: 'Project',
    },
    {
      id: 'open-project',
      label: 'Open .cello file…',
      hint: 'Import JSON',
      group: 'Project',
    },
    {
      id: 'settings',
      label: 'Settings…',
      hint: 'Theme · R/Python/Julia path · helper dock · lint',
      group: 'Settings',
    },
  ]
}

interface CommandPaletteProps {
  language: KernelLanguage
  rscriptPath: string | null
  rscriptResolved: string | null
  pythonPath: string | null
  pythonResolved: string | null
  juliaPath: string | null
  juliaResolved: string | null
  kernelAvailable: boolean
  kernelMessage: string | null
  helperDock: HelperDock
  rLintEnabled: boolean
  theme: AppTheme
  onClose: () => void
  onRun: (id: CommandId) => void
  onNewProject: () => void
  onSetRscriptPath: (path: string | null) => void | Promise<void>
  onSetPythonPath: (path: string | null) => void | Promise<void>
  onSetJuliaPath: (path: string | null) => void | Promise<void>
  onSetHelperDock: (dock: HelperDock) => void
  onSetRLintEnabled: (enabled: boolean) => void
  onSetTheme: (theme: AppTheme) => void
}

export function CommandPalette({
  language,
  rscriptPath,
  rscriptResolved,
  pythonPath,
  pythonResolved,
  juliaPath,
  juliaResolved,
  kernelAvailable,
  kernelMessage,
  helperDock,
  rLintEnabled,
  theme,
  onClose,
  onRun,
  onNewProject,
  onSetRscriptPath,
  onSetPythonPath,
  onSetJuliaPath,
  onSetHelperDock,
  onSetRLintEnabled,
  onSetTheme,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [view, setView] = useState<'commands' | 'settings'>('commands')
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const commands = useMemo(() => buildCommands(language), [language])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return commands
    return commands.filter((item) => {
      const hay = `${item.label} ${item.hint ?? ''} ${item.group}`.toLowerCase()
      return hay.includes(q)
    })
  }, [commands, query])

  useEffect(() => {
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  useEffect(() => {
    if (view !== 'commands') return
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, view, filtered.length])

  const runActive = () => {
    const item = filtered[activeIndex]
    if (!item) return
    if (item.id === 'settings') {
      setView('settings')
      return
    }
    onRun(item.id)
  }

  const groups = (['Navigate', 'Panels', 'Kernel', 'Project', 'Settings'] as const)
    .map((group) => ({
      group,
      items: filtered
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => item.group === group),
    }))
    .filter((entry) => entry.items.length > 0)

  return (
    <div
      className="palette-root"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label={view === 'settings' ? 'Settings' : 'Command palette'}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (view === 'settings') {
              setView('commands')
              return
            }
            onClose()
            return
          }
          if (view === 'settings') return
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setActiveIndex((prev) => (filtered.length === 0 ? 0 : (prev + 1) % filtered.length))
            return
          }
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            setActiveIndex((prev) =>
              filtered.length === 0 ? 0 : (prev - 1 + filtered.length) % filtered.length,
            )
            return
          }
          if (event.key === 'Enter') {
            event.preventDefault()
            runActive()
          }
        }}
      >
        {view === 'commands' ? (
          <>
            <div className="palette-search">
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value)
                  setActiveIndex(0)
                }}
                placeholder="Type a command…"
                aria-label="Filter commands"
                autoComplete="off"
                spellCheck={false}
              />
              <kbd className="palette-kbd">esc</kbd>
            </div>
            <div className="palette-list" ref={listRef} role="listbox" aria-label="Commands">
              {groups.length === 0 ? (
                <p className="palette-empty">No matching commands</p>
              ) : (
                groups.map(({ group, items }) => (
                  <div key={group} className="palette-group" role="group" aria-label={group}>
                    <div className="palette-group-label">{group}</div>
                    {items.map(({ item, index }) => (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        data-index={index}
                        aria-selected={index === activeIndex}
                        className={`palette-item ${index === activeIndex ? 'is-active' : ''}`}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => {
                          if (item.id === 'settings') {
                            setView('settings')
                            return
                          }
                          onRun(item.id)
                        }}
                      >
                        <span className="palette-item-label">{item.label}</span>
                        {item.hint ? <span className="palette-item-hint">{item.hint}</span> : null}
                      </button>
                    ))}
                  </div>
                ))
              )}
            </div>
            <p className="palette-foot">
              ↑↓ navigate · Enter run · Esc close · ⌘/Ctrl+Shift+P
            </p>
          </>
        ) : (
          <SettingsPanel
            language={language}
            rscriptPath={rscriptPath}
            rscriptResolved={rscriptResolved}
            pythonPath={pythonPath}
            pythonResolved={pythonResolved}
            juliaPath={juliaPath}
            juliaResolved={juliaResolved}
            kernelAvailable={kernelAvailable}
            kernelMessage={kernelMessage}
            helperDock={helperDock}
            rLintEnabled={rLintEnabled}
            theme={theme}
            onBack={() => setView('commands')}
            onClose={onClose}
            onToggleLanguage={() => onRun('toggle-language')}
            onNewProject={onNewProject}
            onSetRscriptPath={onSetRscriptPath}
            onSetPythonPath={onSetPythonPath}
            onSetJuliaPath={onSetJuliaPath}
            onSetHelperDock={onSetHelperDock}
            onSetRLintEnabled={onSetRLintEnabled}
            onSetTheme={onSetTheme}
          />
        )}
      </div>
    </div>
  )
}

function SettingsPanel({
  language,
  rscriptPath,
  rscriptResolved,
  pythonPath,
  pythonResolved,
  juliaPath,
  juliaResolved,
  kernelAvailable,
  kernelMessage,
  helperDock,
  rLintEnabled,
  theme,
  onBack,
  onClose,
  onToggleLanguage,
  onNewProject,
  onSetRscriptPath,
  onSetPythonPath,
  onSetJuliaPath,
  onSetHelperDock,
  onSetRLintEnabled,
  onSetTheme,
}: {
  language: KernelLanguage
  rscriptPath: string | null
  rscriptResolved: string | null
  pythonPath: string | null
  pythonResolved: string | null
  juliaPath: string | null
  juliaResolved: string | null
  kernelAvailable: boolean
  kernelMessage: string | null
  helperDock: HelperDock
  rLintEnabled: boolean
  theme: AppTheme
  onBack: () => void
  onClose: () => void
  onToggleLanguage: () => void
  onNewProject: () => void
  onSetRscriptPath: (path: string | null) => void | Promise<void>
  onSetPythonPath: (path: string | null) => void | Promise<void>
  onSetJuliaPath: (path: string | null) => void | Promise<void>
  onSetHelperDock: (dock: HelperDock) => void
  onSetRLintEnabled: (enabled: boolean) => void
  onSetTheme: (theme: AppTheme) => void
}) {
  const [draft, setDraft] = useState(rscriptPath ?? '')
  const [pythonDraft, setPythonDraft] = useState(pythonPath ?? '')
  const [juliaDraft, setJuliaDraft] = useState(juliaPath ?? '')
  const [busy, setBusy] = useState(false)

  const apply = async (next: string | null) => {
    setBusy(true)
    try {
      await onSetRscriptPath(next)
    } finally {
      setBusy(false)
    }
  }

  const applyPython = async (next: string | null) => {
    setBusy(true)
    try {
      await onSetPythonPath(next)
    } finally {
      setBusy(false)
    }
  }

  const applyJulia = async (next: string | null) => {
    setBusy(true)
    try {
      await onSetJuliaPath(next)
    } finally {
      setBusy(false)
    }
  }

  const statusText =
    language === 'javascript'
      ? 'In-browser JavaScript (no process kernel)'
      : kernelAvailable
        ? language === 'python'
          ? `Using ${pythonResolved ?? 'python3'}`
          : language === 'julia'
            ? `Using ${juliaResolved ?? 'julia'}`
            : `Using ${rscriptResolved ?? 'Rscript'}`
        : kernelMessage ?? `${languageLabel(language)} kernel unavailable`

  return (
    <div className="palette-settings">
      <div className="palette-settings-header">
        <button type="button" className="palette-back" onClick={onBack} aria-label="Back to commands">
          ←
        </button>
        <h2>
          <img className="brand-mark" src="/cello-logo.png" alt="" width={22} height={22} />
          Settings
        </h2>
        <button type="button" className="palette-back" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <p className="palette-brand-line muted small">Cello · One cell. Full focus.</p>
      <div className="palette-settings-body">
        <label className="palette-pref">
          <span className="palette-pref-label">New project</span>
          <button type="button" className="palette-pref-action" onClick={onNewProject}>
            Create or use folder…
          </button>
        </label>
        <p className="palette-settings-note muted small">
          Create a new project folder, or use an existing folder (opens it when it already has{' '}
          <code>cello.json</code>, otherwise initializes one).
        </p>

        <label className="palette-pref">
          <span className="palette-pref-label" id="settings-theme-label">
            Theme
          </span>
          <select
            className="palette-pref-select"
            value={theme}
            aria-labelledby="settings-theme-label"
            onChange={(event) => onSetTheme(event.target.value as AppTheme)}
          >
            {THEME_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <p className="palette-settings-note muted small">
          Dark keeps the charcoal cello-wood shell. Bright is a warm light counterpart for
          the editor, panels, and Settings.
        </p>

        <label className="palette-pref">
          <span className="palette-pref-label">Kernel language</span>
          <button type="button" className="palette-pref-action" onClick={onToggleLanguage}>
            {languageLabel(language)} · switch
          </button>
        </label>
        <p className="palette-settings-note muted small">
          Project primary cycles R → Python → Julia → JavaScript (reloads starter cells). Per-cell
          language lives on the editor Lang menu; hand off tables with{' '}
          <code>cello.export</code> / <code>cello.load</code> under <code>.cello/bridge/</code>.
        </p>

        <label className="palette-pref">
          <span className="palette-pref-label" id="settings-helper-dock-label">
            Helper dock
          </span>
          <select
            className="palette-pref-select"
            value={helperDock}
            aria-labelledby="settings-helper-dock-label"
            onChange={(event) => onSetHelperDock(event.target.value as HelperDock)}
          >
            {HELPER_DOCK_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <p className="palette-settings-note muted small">
          Ribbon panels (Plot, Console, Data, …) sit on this side of the editor. Default is
          right. Above/below docks keep the matching cell menu on the right.
        </p>

        <label className="palette-pref">
          <span className="palette-pref-label" id="settings-r-lint-label">
            R structural lint
          </span>
          <button
            type="button"
            className="palette-pref-action"
            role="switch"
            aria-checked={rLintEnabled}
            aria-labelledby="settings-r-lint-label"
            onClick={() => onSetRLintEnabled(!rLintEnabled)}
          >
            {rLintEnabled ? 'On' : 'Off'} · toggle
          </button>
        </label>
        <p className="palette-settings-note muted small">
          Optional wavy underlines for unmatched delimiters and indentation. Off by default.
          When on, diagnostics wait for a short idle pause so mid-edit code is not punished;
          hover a highlight to read the problem. Matching parentheses still highlight at the
          caret.
        </p>

        <div className="palette-pref-stack">
          <span className="palette-pref-label" id="settings-rscript-label">
            R path (Rscript)
          </span>
          <input
            className="palette-pref-input"
            type="text"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Auto-discover from PATH"
            spellCheck={false}
            autoComplete="off"
            aria-labelledby="settings-rscript-label"
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void apply(draft.trim() || null)
              }
            }}
          />
          <div className="palette-pref-row">
            <button
              type="button"
              className="palette-pref-action"
              disabled={busy}
              onClick={() => void apply(draft.trim() || null)}
            >
              Apply
            </button>
            <button
              type="button"
              className="palette-pref-action"
              disabled={busy || (!rscriptPath && !draft.trim())}
              onClick={() => {
                setDraft('')
                void apply(null)
              }}
            >
              Clear
            </button>
          </div>
          <p className="palette-settings-note muted small">
            Leave empty to find Rscript on PATH (or set <code>CELLO_RSCRIPT</code>).
          </p>
        </div>

        <div className="palette-pref-stack">
          <span className="palette-pref-label" id="settings-python-label">
            Python path
          </span>
          <input
            className="palette-pref-input"
            type="text"
            value={pythonDraft}
            onChange={(event) => setPythonDraft(event.target.value)}
            placeholder="Auto-discover from PATH"
            spellCheck={false}
            autoComplete="off"
            aria-labelledby="settings-python-label"
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void applyPython(pythonDraft.trim() || null)
              }
            }}
          />
          <div className="palette-pref-row">
            <button
              type="button"
              className="palette-pref-action"
              disabled={busy}
              onClick={() => void applyPython(pythonDraft.trim() || null)}
            >
              Apply
            </button>
            <button
              type="button"
              className="palette-pref-action"
              disabled={busy || (!pythonPath && !pythonDraft.trim())}
              onClick={() => {
                setPythonDraft('')
                void applyPython(null)
              }}
            >
              Clear
            </button>
          </div>
          <p className={`palette-settings-status muted small ${kernelAvailable || language === 'javascript' ? '' : 'is-warn'}`}>
            {statusText}
          </p>
        </div>

        <div className="palette-pref-stack">
          <span className="palette-pref-label" id="settings-julia-label">
            Julia path
          </span>
          <input
            className="palette-pref-input"
            type="text"
            value={juliaDraft}
            onChange={(event) => setJuliaDraft(event.target.value)}
            placeholder="Auto-discover from PATH"
            spellCheck={false}
            autoComplete="off"
            aria-labelledby="settings-julia-label"
            disabled={busy}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void applyJulia(juliaDraft.trim() || null)
              }
            }}
          />
          <div className="palette-pref-row">
            <button
              type="button"
              className="palette-pref-action"
              disabled={busy}
              onClick={() => void applyJulia(juliaDraft.trim() || null)}
            >
              Apply
            </button>
            <button
              type="button"
              className="palette-pref-action"
              disabled={busy || (!juliaPath && !juliaDraft.trim())}
              onClick={() => {
                setJuliaDraft('')
                void applyJulia(null)
              }}
            >
              Clear
            </button>
          </div>
          <p className="palette-settings-note muted small">
            Leave empty to find <code>julia</code> on PATH (or set <code>CELLO_JULIA</code>).
          </p>
        </div>

        <p className="palette-settings-note muted small">
          Desktop packaging reuses these overrides. Leave Python empty to find{' '}
          <code>python3</code> on PATH (or set <code>CELLO_PYTHON</code>); same for Julia and{' '}
          <code>CELLO_JULIA</code>.
        </p>
      </div>
    </div>
  )
}
