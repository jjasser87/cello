import { useEffect, useMemo, useRef, useState } from 'react'
import type { AppTheme, HelperDock, KernelLanguage, PanelId } from '../types'
import { AI_PROVIDERS, type AiProviderId } from '../lib/aiProviders.ts'
import {
  aiSecretsBackend,
  listAiKeyStatus,
  removeAiKey,
  setAiKey,
  type AiKeyStatus,
} from '../lib/aiSecrets.ts'
import {
  fetchLibrarySnapshot,
  installLibraryPackage,
  isLibraryLanguage,
  libraryLanguageFromKernel,
  type LibraryLanguage,
  type LibraryPackage,
  type LibrarySnapshot,
} from '../lib/packageLibrary'
import { languageLabel, nextKernelLanguage } from '../lib/script'
import { loadSettings, saveSettings } from '../lib/settings.ts'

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
  | 'cancel-run'
  | 'reset'
  | 'toggle-language'
  | 'toggle-cell-language'
  | 'new-project'
  | 'save-project'
  | 'open-project'
  | 'open-folder'
  | 'settings'
  | 'library'

export interface CommandItem {
  id: CommandId
  label: string
  hint?: string
  group: 'Navigate' | 'Panels' | 'Kernel' | 'Project' | 'Settings'
}

const PANEL_COMMANDS: { id: PanelId; label: string }[] = [
  { id: 'find', label: 'Find' },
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
    hint: panel.id === 'find' ? '⌘/Ctrl+F' : 'Ribbon',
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
      id: 'cancel-run',
      label: 'Stop running cell',
      hint: '⌘/Ctrl+.',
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
      id: 'library',
      label: 'Library…',
      hint: 'R / Python / Julia packages',
      group: 'Settings',
    },
    {
      id: 'settings',
      label: 'Settings…',
      hint: 'Theme · AI keys · R/Python/Julia path · helper dock · lint',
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
  const [view, setView] = useState<'commands' | 'settings' | 'library'>('commands')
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
    if (item.id === 'library') {
      setView('library')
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
        aria-label={
          view === 'settings' ? 'Settings' : view === 'library' ? 'Library' : 'Command palette'
        }
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            if (view === 'settings' || view === 'library') {
              setView('commands')
              return
            }
            onClose()
            return
          }
          if (view === 'settings' || view === 'library') return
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
                          if (item.id === 'library') {
                            setView('library')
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
        ) : view === 'library' ? (
          <LibraryPanel
            projectLanguage={language}
            onBack={() => setView('commands')}
            onClose={onClose}
          />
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

const LIBRARY_TABS: { id: LibraryLanguage; label: string }[] = [
  { id: 'r', label: 'R' },
  { id: 'python', label: 'Python' },
  { id: 'julia', label: 'Julia' },
]

function LibraryPanel({
  projectLanguage,
  onBack,
  onClose,
}: {
  projectLanguage: KernelLanguage
  onBack: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<LibraryLanguage>(libraryLanguageFromKernel(projectLanguage))
  const [snapshot, setSnapshot] = useState<LibrarySnapshot | null>(null)
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(true)
  const [installBusy, setInstallBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [statusWarn, setStatusWarn] = useState(false)
  const filterRef = useRef<HTMLInputElement>(null)
  const requestGen = useRef(0)

  const applySnapshot = (language: LibraryLanguage, next: LibrarySnapshot) => {
    setSnapshot(next)
    if (!next.available) {
      setStatusWarn(true)
      setStatusMessage(next.message ?? `${languageLabel(language)} library unavailable`)
    } else {
      setStatusWarn(false)
      setStatusMessage(null)
    }
  }

  const load = async (language: LibraryLanguage) => {
    const gen = ++requestGen.current
    setBusy(true)
    setStatusMessage(null)
    setStatusWarn(false)
    try {
      const next = await fetchLibrarySnapshot(language)
      if (gen !== requestGen.current) return
      applySnapshot(language, next)
    } catch (err) {
      if (gen !== requestGen.current) return
      setSnapshot(null)
      setStatusWarn(true)
      setStatusMessage(err instanceof Error ? err.message : String(err))
    } finally {
      if (gen === requestGen.current) setBusy(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    const gen = ++requestGen.current
    void (async () => {
      try {
        const next = await fetchLibrarySnapshot(tab)
        if (cancelled || gen !== requestGen.current) return
        applySnapshot(tab, next)
      } catch (err) {
        if (cancelled || gen !== requestGen.current) return
        setSnapshot(null)
        setStatusWarn(true)
        setStatusMessage(err instanceof Error ? err.message : String(err))
      } finally {
        if (!cancelled && gen === requestGen.current) setBusy(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const selectTab = (next: LibraryLanguage) => {
    if (next === tab) {
      void load(next)
      return
    }
    setFilter('')
    setDraft('')
    setSnapshot(null)
    setBusy(true)
    setTab(next)
    void load(next)
  }

  useEffect(() => {
    const frame = requestAnimationFrame(() => filterRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [])

  const packages: LibraryPackage[] = useMemo(() => {
    const list = snapshot?.packages ?? []
    const q = filter.trim().toLowerCase()
    if (!q) return list
    return list.filter((pkg) => {
      const hay = `${pkg.name} ${pkg.version} ${pkg.path ?? ''}`.toLowerCase()
      return hay.includes(q)
    })
  }, [snapshot, filter])

  const install = async () => {
    const name = draft.trim()
    if (!name || installBusy) return
    setInstallBusy(true)
    setStatusMessage(null)
    setStatusWarn(false)
    try {
      const result = await installLibraryPackage(tab, name)
      if (result.ok) {
        setDraft('')
        setStatusWarn(false)
        setStatusMessage(result.message)
        if (result.packages) {
          setSnapshot((prev) =>
            prev
              ? { ...prev, available: true, packages: result.packages ?? prev.packages }
              : prev,
          )
        } else {
          await load(tab)
        }
      } else {
        setStatusWarn(true)
        setStatusMessage(result.message)
      }
    } catch (err) {
      setStatusWarn(true)
      setStatusMessage(err instanceof Error ? err.message : String(err))
    } finally {
      setInstallBusy(false)
    }
  }

  const backendHint =
    tab === 'r'
      ? 'Lists .libPaths(); installs into the Cello lib via CRAN.'
      : tab === 'python'
        ? 'Lists pip packages for the Settings Python; installs with pip.'
        : 'Lists Pkg deps in the default shared env (@); installs with Pkg.add.'

  return (
    <div className="palette-settings palette-library">
      <div className="palette-settings-header">
        <button type="button" className="palette-back" onClick={onBack} aria-label="Back to commands">
          ←
        </button>
        <h2>
          <img className="brand-mark" src="/cello-logo.png" alt="" width={22} height={22} />
          Library
        </h2>
        <button type="button" className="palette-back" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <p className="palette-brand-line muted small">Packages · paths · install</p>
      <div className="palette-settings-body">
        <div className="library-tabs" role="tablist" aria-label="Language">
          {LIBRARY_TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              className={`library-tab${tab === entry.id ? ' is-active' : ''}`}
              onClick={() => {
                if (!isLibraryLanguage(entry.id)) return
                selectTab(entry.id)
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>

        <section className="palette-settings-section" aria-labelledby="library-context-title">
          <h3 id="library-context-title" className="palette-settings-section-title">
            Environment
          </h3>
          {snapshot?.context.summary.map((line) => (
            <p key={line} className="palette-settings-status muted small">
              {line}
            </p>
          ))}
          {snapshot?.context.environment ? (
            <p className="palette-settings-note muted small">{snapshot.context.environment}</p>
          ) : null}
          {snapshot?.context.paths.length ? (
            <details className="library-paths">
              <summary className="muted small">Search paths ({snapshot.context.paths.length})</summary>
              <ul className="library-path-list">
                {snapshot.context.paths.map((p) => (
                  <li key={p} className="muted small">
                    <code>{p}</code>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
          <p className="palette-settings-note muted small">{backendHint}</p>
          <p className="palette-settings-note muted small">
            Interpreter paths stay in Settings → Language paths (same Rscript / Python / Julia).
          </p>
        </section>

        <section className="palette-settings-section" aria-labelledby="library-install-title">
          <h3 id="library-install-title" className="palette-settings-section-title">
            Install
          </h3>
          <div className="palette-pref-stack">
            <input
              className="palette-pref-input"
              type="text"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={
                tab === 'r' ? 'ggplot2' : tab === 'python' ? 'pandas' : 'DataFrames'
              }
              spellCheck={false}
              autoComplete="off"
              disabled={installBusy || busy}
              aria-label="Package to install"
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void install()
                }
              }}
            />
            <div className="palette-pref-row">
              <button
                type="button"
                className="palette-pref-action"
                disabled={installBusy || busy || !draft.trim()}
                onClick={() => void install()}
              >
                {installBusy
                  ? 'Installing…'
                  : tab === 'r'
                    ? 'install.packages'
                    : tab === 'python'
                      ? 'pip install'
                      : 'Pkg.add'}
              </button>
              <button
                type="button"
                className="palette-pref-action"
                disabled={busy || installBusy}
                onClick={() => void load(tab)}
              >
                Refresh
              </button>
            </div>
          </div>
          {statusMessage ? (
            <p
              className={`palette-settings-status muted small${statusWarn ? ' is-warn' : ''}`}
              role="status"
            >
              {statusMessage}
            </p>
          ) : null}
        </section>

        <section className="palette-settings-section" aria-labelledby="library-packages-title">
          <h3 id="library-packages-title" className="palette-settings-section-title">
            Installed {busy ? '· loading…' : `· ${packages.length}`}
          </h3>
          <input
            ref={filterRef}
            className="palette-pref-input"
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter packages…"
            spellCheck={false}
            autoComplete="off"
            aria-label="Filter packages"
          />
          <div className="library-package-list" role="list" aria-label="Installed packages">
            {busy && !snapshot ? (
              <p className="palette-empty">Loading packages…</p>
            ) : packages.length === 0 ? (
              <p className="palette-empty">
                {snapshot?.available === false
                  ? snapshot.message ?? 'Library unavailable'
                  : filter.trim()
                    ? 'No matching packages'
                    : 'No packages found'}
              </p>
            ) : (
              packages.map((pkg) => (
                <div key={`${pkg.name}@${pkg.path ?? ''}`} className="library-package" role="listitem">
                  <div className="library-package-main">
                    <span className="library-package-name">{pkg.name}</span>
                    <span className="library-package-version muted">{pkg.version}</span>
                  </div>
                  {pkg.path ? (
                    <p className="library-package-path muted small">
                      <code>{pkg.path}</code>
                    </p>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  )
}

function pathResolvedNote(
  override: string | null,
  resolved: string | null,
  autoHint: string,
): string {
  if (resolved) {
    return override ? `Using override · ${resolved}` : `Auto-detected · ${resolved}`
  }
  if (override) return `Override set · waiting for kernel · ${override}`
  return autoHint
}

function LanguagePathField({
  id,
  label,
  draft,
  onDraftChange,
  override,
  resolved,
  busy,
  envHint,
  autoHint,
  onApply,
  onClear,
}: {
  id: string
  label: string
  draft: string
  onDraftChange: (value: string) => void
  override: string | null
  resolved: string | null
  busy: boolean
  envHint: string
  autoHint: string
  onApply: (next: string | null) => void | Promise<void>
  onClear: () => void | Promise<void>
}) {
  return (
    <div className="palette-pref-stack">
      <span className="palette-pref-label" id={id}>
        {label}
      </span>
      <input
        className="palette-pref-input"
        type="text"
        value={draft}
        onChange={(event) => onDraftChange(event.target.value)}
        placeholder="Auto-discover from PATH"
        spellCheck={false}
        autoComplete="off"
        aria-labelledby={id}
        disabled={busy}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            void onApply(draft.trim() || null)
          }
        }}
      />
      <div className="palette-pref-row">
        <button
          type="button"
          className="palette-pref-action"
          disabled={busy}
          onClick={() => void onApply(draft.trim() || null)}
        >
          Apply
        </button>
        <button
          type="button"
          className="palette-pref-action"
          disabled={busy || (!override && !draft.trim())}
          onClick={() => void onClear()}
        >
          Clear
        </button>
      </div>
      <p className="palette-settings-status muted small">
        {pathResolvedNote(override, resolved, autoHint)}
      </p>
      <p className="palette-settings-note muted small">
        Leave empty to find on PATH (or set <code>{envHint}</code>).
      </p>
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
          ? `Active · Python · ${pythonResolved ?? 'python3'}`
          : language === 'julia'
            ? `Active · Julia · ${juliaResolved ?? 'julia'}`
            : `Active · R · ${rscriptResolved ?? 'Rscript'}`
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
        <section className="palette-settings-section" aria-labelledby="settings-section-appearance">
          <h3 id="settings-section-appearance" className="palette-settings-section-title">
            Appearance
          </h3>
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
            Dark is the charcoal cello-wood shell. Bright is the warm light counterpart.
          </p>
        </section>

        <section className="palette-settings-section" aria-labelledby="settings-section-layout">
          <h3 id="settings-section-layout" className="palette-settings-section-title">
            Layout
          </h3>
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
            right.
          </p>
        </section>

        <section className="palette-settings-section" aria-labelledby="settings-section-project">
          <h3 id="settings-section-project" className="palette-settings-section-title">
            Project &amp; kernel
          </h3>
          <label className="palette-pref">
            <span className="palette-pref-label">New project</span>
            <button type="button" className="palette-pref-action" onClick={onNewProject}>
              Create or use folder…
            </button>
          </label>
          <label className="palette-pref">
            <span className="palette-pref-label">Project language</span>
            <button type="button" className="palette-pref-action" onClick={onToggleLanguage}>
              {languageLabel(language)} · switch
            </button>
          </label>
          <p
            className={`palette-settings-status muted small ${kernelAvailable || language === 'javascript' ? '' : 'is-warn'}`}
          >
            {statusText}
          </p>
          <p className="palette-settings-note muted small">
            Primary cycles R → Python → Julia → JavaScript. Per-cell language is on the editor
            Lang menu; tables hand off via <code>cello.export</code> / <code>cello.load</code>.
          </p>
        </section>

        <section className="palette-settings-section" aria-labelledby="settings-section-languages">
          <h3 id="settings-section-languages" className="palette-settings-section-title">
            Language paths
          </h3>
          <p className="palette-settings-note muted small">
            Set the executable Cello should run for each process kernel. Empty = auto-detect
            (PATH / <code>CELLO_*</code>). Resolved path updates after Apply. Package list /
            install for these interpreters is under <strong>Library…</strong> in the palette.
          </p>
          <LanguagePathField
            id="settings-rscript-label"
            label="R (Rscript)"
            draft={draft}
            onDraftChange={setDraft}
            override={rscriptPath}
            resolved={rscriptResolved}
            busy={busy}
            envHint="CELLO_RSCRIPT"
            autoHint="Auto-discover Rscript from PATH when the R kernel starts."
            onApply={apply}
            onClear={async () => {
              setDraft('')
              await apply(null)
            }}
          />
          <LanguagePathField
            id="settings-python-label"
            label="Python"
            draft={pythonDraft}
            onDraftChange={setPythonDraft}
            override={pythonPath}
            resolved={pythonResolved}
            busy={busy}
            envHint="CELLO_PYTHON"
            autoHint="Auto-discover python3 from PATH when the Python kernel starts."
            onApply={applyPython}
            onClear={async () => {
              setPythonDraft('')
              await applyPython(null)
            }}
          />
          <LanguagePathField
            id="settings-julia-label"
            label="Julia"
            draft={juliaDraft}
            onDraftChange={setJuliaDraft}
            override={juliaPath}
            resolved={juliaResolved}
            busy={busy}
            envHint="CELLO_JULIA"
            autoHint="Auto-discover julia from PATH when the Julia kernel starts."
            onApply={applyJulia}
            onClear={async () => {
              setJuliaDraft('')
              await applyJulia(null)
            }}
          />
        </section>

        <section className="palette-settings-section" aria-labelledby="settings-section-editor">
          <h3 id="settings-section-editor" className="palette-settings-section-title">
            Editor
          </h3>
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
            Optional wavy underlines for unmatched delimiters and indentation. Off by default;
            hover a highlight to read the problem.
          </p>
        </section>

        <AiProvidersSettingsSection />
      </div>
    </div>
  )
}

function AiProvidersSettingsSection() {
  const [statuses, setStatuses] = useState<AiKeyStatus[]>(() => listAiKeyStatus())
  const [preferred, setPreferred] = useState<AiProviderId | null>(
    () => loadSettings().aiProvider,
  )
  const [drafts, setDrafts] = useState<Record<AiProviderId, string>>(() => {
    const init = {} as Record<AiProviderId, string>
    for (const p of AI_PROVIDERS) init[p.id] = ''
    return init
  })
  const [busy, setBusy] = useState<AiProviderId | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const backend = aiSecretsBackend()

  const refresh = () => {
    setStatuses(listAiKeyStatus())
    setPreferred(loadSettings().aiProvider)
  }

  const savePreferred = (next: AiProviderId | null) => {
    const saved = saveSettings({ aiProvider: next })
    setPreferred(saved.aiProvider)
  }

  const saveKey = (id: AiProviderId) => {
    setBusy(id)
    setMessage(null)
    try {
      const result = setAiKey(id, drafts[id] ?? '')
      if (!result.ok) {
        setMessage(result.error)
        return
      }
      setDrafts((prev) => ({ ...prev, [id]: '' }))
      if (!preferred) savePreferred(id)
      refresh()
      setMessage(`${AI_PROVIDERS.find((p) => p.id === id)?.label ?? id} key saved.`)
    } finally {
      setBusy(null)
    }
  }

  const clearKey = (id: AiProviderId) => {
    setBusy(id)
    setMessage(null)
    try {
      const result = removeAiKey(id)
      if (!result.ok) {
        setMessage(result.error)
        return
      }
      if (preferred === id) {
        const remaining = listAiKeyStatus()
          .filter((s) => s.configured && s.id !== id)
          .map((s) => s.id)
        savePreferred(remaining[0] ?? null)
      }
      refresh()
      setMessage(`${AI_PROVIDERS.find((p) => p.id === id)?.label ?? id} key removed.`)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="palette-settings-section" aria-labelledby="settings-section-ai">
      <h3 id="settings-section-ai" className="palette-settings-section-title">
        AI providers
      </h3>
      <p className="palette-settings-note muted small">
        Bring-your-own API keys for the Agent helper. Keys are never written to{' '}
        <code>cello.json</code> or project files.
        {backend === 'desktop-secure'
          ? ' Desktop stores them encrypted with Electron safeStorage in app userData.'
          : ' Web/Vite keeps them in local browser storage only — not for production secrets.'}
      </p>
      <label className="palette-pref">
        <span className="palette-pref-label" id="settings-ai-provider-label">
          Preferred provider
        </span>
        <select
          className="palette-pref-select"
          value={preferred ?? ''}
          aria-labelledby="settings-ai-provider-label"
          onChange={(event) => {
            const value = event.target.value
            savePreferred(value ? (value as AiProviderId) : null)
          }}
        >
          <option value="">Auto (first configured)</option>
          {AI_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      {statuses.map((status) => {
        const def = AI_PROVIDERS.find((p) => p.id === status.id)!
        return (
          <div key={status.id} className="palette-pref-stack ai-key-block">
            <div className="palette-pref">
              <span className="palette-pref-label">{def.label}</span>
              <span
                className={`palette-settings-status muted small${status.configured ? '' : ' is-warn'}`}
              >
                {status.configured ? 'Configured' : 'Not set'}
              </span>
            </div>
            <input
              className="palette-pref-input"
              type="password"
              autoComplete="off"
              spellCheck={false}
              placeholder={status.configured ? '•••••••• (enter to replace)' : def.keyHint}
              value={drafts[status.id] ?? ''}
              disabled={busy === status.id}
              onChange={(event) =>
                setDrafts((prev) => ({ ...prev, [status.id]: event.target.value }))
              }
              aria-label={`${def.label} API key`}
            />
            <div className="palette-pref-row">
              <button
                type="button"
                className="palette-pref-action"
                disabled={busy === status.id || !(drafts[status.id] ?? '').trim()}
                onClick={() => saveKey(status.id)}
              >
                {status.configured ? 'Update' : 'Save'}
              </button>
              <button
                type="button"
                className="palette-pref-action"
                disabled={busy === status.id || !status.configured}
                onClick={() => clearKey(status.id)}
              >
                Remove
              </button>
            </div>
          </div>
        )
      })}
      {message ? (
        <p className="palette-settings-status muted small" role="status">
          {message}
        </p>
      ) : null}
      <p className="palette-settings-note muted small">
        Personal subscription OAuth (Cursor, etc.) is later — only if a clean auth path exists.
      </p>
    </section>
  )
}
