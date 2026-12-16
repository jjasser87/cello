import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { CellEditor } from './components/CellEditor'
import { CommandPalette, type CommandId } from './components/CommandPalette'
import {
  NewProjectDialog,
  type NewProjectDialogResult,
} from './components/NewProjectDialog'
import { SidePanel } from './components/panels/SidePanel'
import type { CodeRevealRequest } from './components/panels/FindPanel'
import { useEditorCellResize } from './hooks/useEditorCellResize'
import { useEditorFontScale } from './hooks/useEditorFontScale'
import { useWorkspace } from './hooks/useWorkspace'
import { markDesktopDocument } from './lib/desktop'
import { exportProjectJson } from './lib/storage'
import { projectFileName } from './lib/projectFile'
import {
  cellIndexLabel,
  cellNavSequence,
  childrenOf,
  groupStatus,
  groupSummary,
  isGroupCell,
  neighborInPipeline,
} from './lib/cellGroups'
import { isExplanationStale } from './lib/explanation'
import { languageLabel, nextKernelLanguage, resolveCellLanguage } from './lib/script'
import type { KernelLanguage, PanelId } from './types'

export default function App() {
  const api = useWorkspace()
  const { state, activeCell, runCell } = api
  // Expand collapsed parents of the active cell before indexing — otherwise a
  // hidden subcell yields findIndex -1 → coerced to 0 and ←/→ jump wrong.
  const navState = useMemo(
    () => cellNavSequence(state.cells, activeCell.id),
    [state.cells, activeCell.id],
  )
  const navCells = navState.nav
  // Expanded stage shell is not in the pipeline list — show the first subcell's slot.
  const index = useMemo(() => {
    if (navState.index >= 0) return navState.index
    if (!isGroupCell(activeCell) || activeCell.collapsed) return 0
    const kids = childrenOf(navState.cells, activeCell.id)
    if (kids.length === 0) return 0
    const firstIdx = navCells.findIndex((cell) => cell.id === kids[0].id)
    return Math.max(0, firstIdx)
  }, [navState.index, navState.cells, navCells, activeCell])
  const total = navCells.length
  const canGoPrev = neighborInPipeline(state.cells, activeCell.id, -1) != null
  const canGoNext = neighborInPipeline(state.cells, activeCell.id, 1) != null
  const indexLabel = cellIndexLabel(state.cells, activeCell.id)
  const activeIsGroup = isGroupCell(activeCell)
  const activeGroupChildren = useMemo(
    () =>
      activeIsGroup
        ? childrenOf(state.cells, activeCell.id).map((child) => ({
            id: child.id,
            name: child.name,
            status: child.status,
            indexLabel: cellIndexLabel(state.cells, child.id),
          }))
        : [],
    [activeIsGroup, activeCell.id, state.cells],
  )
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [newProjectOpen, setNewProjectOpen] = useState(false)
  const [codeReveal, setCodeReveal] = useState<CodeRevealRequest | null>(null)
  const openProjectInputRef = useRef<HTMLInputElement>(null)

  // Desktop chrome CSS (drag strip / traffic lights). Do not auto-resize the
  // OS window when helpers open — that path crashed; window stays user-sized.
  useEffect(() => {
    markDesktopDocument()
  }, [])

  // Drag-resize the editor cell inside the fixed OS window (never auto-fits the frame).
  const editorResize = useEditorCellResize(state.helperDock)

  // Scale mono font so 80ch fills the cell width; collapse side helpers when
  // they would drop below --panel-width rather than leave them cramped.
  useEditorFontScale(
    {
      sidePanelOpen: state.sidePanelOpen,
      helperDock: state.helperDock,
      preferredFramePx: editorResize.preferredFramePx,
    },
    api.collapseSidePanel,
  )

  const closePalette = useCallback(() => setPaletteOpen(false), [])

  // If history/load left a subcell selected under a collapsed stage, expand so
  // Cells list + nav stay aligned (cellNavSequence already expanded for index).
  useEffect(() => {
    if (navState.cells === state.cells) return
    api.revealActiveCell()
  }, [api, navState.cells, state.cells])

  const goPrevCell = useCallback(() => {
    const id = neighborInPipeline(state.cells, activeCell.id, -1)
    if (id) api.selectCell(id)
  }, [api, state.cells, activeCell.id])

  const goNextCell = useCallback(() => {
    const id = neighborInPipeline(state.cells, activeCell.id, 1)
    if (id) api.selectCell(id)
  }, [api, state.cells, activeCell.id])

  const saveProject = useCallback(() => {
    if (state.projectRoot && state.filesSource === 'disk') {
      void api.saveFolderProject().then((result) => {
        if (!result.ok) {
          window.alert(`Could not save folder project: ${result.error}`)
        }
      })
      return
    }
    const json = exportProjectJson(state)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = projectFileName(state.meta.name)
    anchor.click()
    URL.revokeObjectURL(url)
  }, [state, api])

  const pickOpenProject = useCallback(() => {
    openProjectInputRef.current?.click()
  }, [])

  const pickOpenFolder = useCallback(() => {
    void api.openFolder().then((result) => {
      if (!result.ok) {
        if (result.cancelled) return
        window.alert(`Could not open folder: ${result.error}`)
      }
    })
  }, [api])

  const beginNewProject = useCallback(() => {
    setPaletteOpen(false)
    setNewProjectOpen(true)
  }, [])

  const resolveNewProject = useCallback(
    (result: NewProjectDialogResult) => {
      setNewProjectOpen(false)
      if (result.action === 'cancel') return
      if (result.action === 'use-existing') {
        void api.openFolder().then((opened) => {
          if (!opened.ok) {
            if (opened.cancelled) return
            // Web without directory picker: fall back to .cello file import.
            if (/desktop app|directory picking|Chromium/i.test(opened.error)) {
              pickOpenProject()
              return
            }
            window.alert(`Could not open folder: ${opened.error}`)
          }
        })
        return
      }
      void api
        .createFolderProject(result.name, result.parent)
        .then((created) => {
          if (created.ok) return
          if (created.cancelled) return
          if (created.inMemoryName) {
            api.newProject(undefined, created.inMemoryName)
            return
          }
          if (created.error.startsWith('WEB_IN_MEMORY:')) {
            api.newProject(
              undefined,
              created.error.slice('WEB_IN_MEMORY:'.length) || result.name,
            )
            return
          }
          window.alert(`Could not create project folder: ${created.error}`)
        })
        .catch((err) => {
          window.alert(
            `Could not create project folder: ${err instanceof Error ? err.message : String(err)}`,
          )
        })
    },
    [api, pickOpenProject],
  )

  const onOpenProjectFile = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : ''
        const result = api.openProjectJson(text)
        if (!result.ok) {
          console.warn('Cello open project failed:', result.error)
          window.alert(`Could not open project: ${result.error}`)
        }
      }
      reader.readAsText(file)
    },
    [api],
  )

  const runPaletteCommand = useCallback(
    (id: CommandId) => {
      if (id.startsWith('panel:')) {
        const panel = id.slice('panel:'.length) as PanelId
        api.setPanel(panel)
        setPaletteOpen(false)
        return
      }
      if (id === 'prev-cell') {
        goPrevCell()
        setPaletteOpen(false)
        return
      }
      if (id === 'next-cell') {
        goNextCell()
        setPaletteOpen(false)
        return
      }
      if (id === 'toggle-explain') {
        api.toggleSidePanel('explain')
        setPaletteOpen(false)
        return
      }
      if (id === 'run') {
        setPaletteOpen(false)
        void api.runCell(activeCell.id)
        return
      }
      if (id === 'run-all') {
        setPaletteOpen(false)
        void api.runAll()
        return
      }
      if (id === 'cancel-run') {
        setPaletteOpen(false)
        void api.cancelRun()
        return
      }
      if (id === 'reset') {
        setPaletteOpen(false)
        void api.resetKernel()
        return
      }
      if (id === 'toggle-language') {
        api.setLanguage(nextKernelLanguage(state.language))
        setPaletteOpen(false)
        return
      }
      if (id === 'toggle-cell-language') {
        const cellLang = resolveCellLanguage(activeCell, state.language)
        api.setCellLanguage(nextKernelLanguage(cellLang), activeCell.id)
        setPaletteOpen(false)
        return
      }
      if (id === 'new-project') {
        beginNewProject()
        return
      }
      if (id === 'save-project') {
        setPaletteOpen(false)
        saveProject()
        return
      }
      if (id === 'open-project') {
        setPaletteOpen(false)
        pickOpenProject()
        return
      }
      if (id === 'open-folder') {
        setPaletteOpen(false)
        pickOpenFolder()
        return
      }
      if (id === 'load-sample') {
        setPaletteOpen(false)
        api.loadSampleProject()
        return
      }
    },
    [
      api,
      activeCell,
      state.language,
      goPrevCell,
      goNextCell,
      saveProject,
      pickOpenProject,
      pickOpenFolder,
      beginNewProject,
    ],
  )

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.shiftKey && (event.key === 'p' || event.key === 'P')) {
        event.preventDefault()
        setPaletteOpen((open) => !open)
        return
      }

      // ⌘/Ctrl+S — save folder project (cello.json + .cello/) or download .cello.
      if (mod && !event.shiftKey && (event.key === 's' || event.key === 'S')) {
        event.preventDefault()
        saveProject()
        return
      }

      // ⌘/Ctrl+F — open Find helper (not browser page search).
      if (mod && !event.shiftKey && (event.key === 'f' || event.key === 'F')) {
        event.preventDefault()
        api.setPanel('find')
        return
      }

      // ⌘/Ctrl+. — stop the running cell (also while typing in the editor).
      if (mod && !event.shiftKey && !event.altKey && event.key === '.') {
        event.preventDefault()
        void api.cancelRun()
        return
      }

      // Alt+↑ / Alt+↓ — jump cells (also handled inside the textarea).
      if (event.altKey && !mod && !paletteOpen) {
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          goPrevCell()
          return
        }
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          goNextCell()
          return
        }
      }

      if (!(mod) || event.key !== 'Enter') return
      // CellEditor already handles this shortcut inside the textarea.
      const target = event.target
      if (
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      void runCell()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [api, runCell, goPrevCell, goNextCell, paletteOpen, saveProject])

  const exportScript = () => {
    const blob = new Blob([api.exportScript()], { type: 'text/plain' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = state.scriptPath
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="app-shell">
      {/*
        Electron title-bar drag strip. Height is env(titlebar-area-height) with
        Windows/Linux WCO; 38px on macOS (is-desktop-darwin); 0px in the browser.
      */}
      <div className="window-chrome-drag" aria-hidden="true" />
      <input
        ref={openProjectInputRef}
        type="file"
        accept=".cello,application/json"
        className="visually-hidden"
        aria-hidden
        tabIndex={-1}
        onChange={onOpenProjectFile}
      />
      <div
        className={`workspace ${state.sidePanelOpen ? 'panel-open' : 'panel-collapsed'}`}
        data-dock={state.helperDock}
      >
        <div className="workspace-cluster">
          <CellEditor
            cell={activeCell}
            indexLabel={indexLabel}
            index={index}
            total={total}
            language={resolveCellLanguage(activeCell, state.language)}
            rLintEnabled={state.rLintEnabled}
            env={state.env}
            kernelHint={
              (() => {
                const cellLang = resolveCellLanguage(activeCell, state.language)
                if (cellLang === 'javascript') return 'JS'
                const label = languageLabel(cellLang)
                if (!state.kernelStatus.available && cellLang === state.language) {
                  return `${label} unavailable`
                }
                const suffix =
                  cellLang !== state.language ? ` · project ${languageLabel(state.language)}` : ''
                return state.kernelStatus.available && cellLang === state.language
                  ? `${label} ${state.kernelStatus.version ?? ''}`.trim()
                  : `${label}${suffix}`
              })()
            }
            kernelDetail={
              resolveCellLanguage(activeCell, state.language) !== 'javascript' &&
              !state.kernelStatus.available &&
              resolveCellLanguage(activeCell, state.language) === state.language
                ? (state.kernelStatus.message ?? undefined)
                : undefined
            }
            groupSummaryText={
              activeIsGroup ? groupSummary(state.cells, activeCell.id) : undefined
            }
            groupChildren={activeGroupChildren}
            groupStatus={
              activeIsGroup ? groupStatus(state.cells, activeCell.id) : undefined
            }
            onSelectChild={(cellId) => api.selectCell(cellId)}
            revealRequest={codeReveal}
            historyCodeDiff={state.historyCodeDiff}
            onClearHistoryDiff={api.clearHistoryCodeDiff}
            onChange={api.updateActiveCode}
            onRename={(name) => api.renameCell(activeCell.id, name)}
            onRun={() => void api.runCell(activeCell.id)}
            onPrevCell={goPrevCell}
            onNextCell={goNextCell}
            canGoPrev={canGoPrev}
            canGoNext={canGoNext}
            toolbar={
              <div className="cell-toolbar" role="toolbar" aria-label="Cell actions">
                {isExplanationStale(activeCell) ? (
                  <button
                    type="button"
                    className="explain-stale-mark cell-stale-mark"
                    title="Explanation may be out of date — open Explain"
                    aria-label="Explanation stale — open Explain"
                    onClick={() => api.setPanel('explain')}
                  >
                    Stale
                  </button>
                ) : null}
                <label
                  className="tool-lang"
                  title="Cell kernel (project primary stays in Settings)"
                >
                  <span className="visually-hidden">Cell language</span>
                  <select
                    value={resolveCellLanguage(activeCell, state.language)}
                    onChange={(event) =>
                      api.setCellLanguage(event.target.value as KernelLanguage, activeCell.id)
                    }
                    aria-label="Cell language"
                    disabled={activeIsGroup}
                  >
                    <option value="r">R</option>
                    <option value="python">Python</option>
                    <option value="julia">Julia</option>
                    <option value="javascript">JS</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="tool-icon primary"
                  onClick={() => void api.runCell(activeCell.id)}
                  title={activeIsGroup ? 'Run stage' : 'Run cell'}
                  aria-label={activeIsGroup ? 'Run stage' : 'Run cell'}
                >
                  ▶
                </button>
                <button
                  type="button"
                  className="tool-icon stop"
                  onClick={() => void api.cancelRun()}
                  disabled={!api.isRunning}
                  title="Stop run (⌘/Ctrl+.)"
                  aria-label="Stop run"
                >
                  ■
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={() => void api.runAll()}
                  title="Run all"
                  aria-label="Run all"
                >
                  ⏭
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={goPrevCell}
                  disabled={!canGoPrev}
                  title="Previous cell"
                  aria-label="Previous cell"
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={goNextCell}
                  disabled={!canGoNext}
                  title="Next cell"
                  aria-label="Next cell"
                >
                  ↓
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={() => api.addCell(activeCell.id)}
                  title={activeIsGroup ? 'Add subcell' : 'Add cell'}
                  aria-label="Add cell"
                >
                  +
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={() => api.addGroup(activeCell.id)}
                  title="Add stage"
                  aria-label="Add stage"
                >
                  ▤
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={() => api.deleteCell(activeCell.id)}
                  title={activeIsGroup ? 'Delete stage' : 'Delete cell'}
                  aria-label="Delete cell"
                >
                  ×
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={() => void api.resetKernel()}
                  title="Reset kernel"
                  aria-label="Reset kernel"
                >
                  ↺
                </button>
                <button
                  type="button"
                  className={`tool-icon${state.sidePanelOpen && state.activePanel === 'explain' ? ' is-active' : ''}`}
                  onClick={() => api.toggleSidePanel('explain')}
                  title="Explain"
                  aria-label="Explain cell"
                  aria-pressed={state.sidePanelOpen && state.activePanel === 'explain'}
                >
                  ¶
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={() => setPaletteOpen(true)}
                  title="Command palette"
                  aria-label="Open command palette"
                >
                  ⌘
                </button>
                <button
                  type="button"
                  className="tool-icon"
                  onClick={exportScript}
                  title="Export script"
                  aria-label="Export script"
                >
                  ⇩
                </button>
              </div>
            }
            sidePanel={
              <SidePanel
                api={api}
                onRevealCode={(request) => setCodeReveal(request)}
              />
            }
            editorResize={editorResize}
          />
        </div>
      </div>

      {paletteOpen ? (
        <CommandPalette
          language={state.language}
          rscriptPath={state.kernelStatus.rscriptOverride ?? null}
          rscriptResolved={state.kernelStatus.rscriptPath ?? null}
          pythonPath={state.kernelStatus.pythonOverride ?? null}
          pythonResolved={state.kernelStatus.pythonPath ?? null}
          juliaPath={state.kernelStatus.juliaOverride ?? null}
          juliaResolved={state.kernelStatus.juliaPath ?? null}
          kernelAvailable={state.kernelStatus.available}
          kernelMessage={state.kernelStatus.message}
          helperDock={state.helperDock}
          rLintEnabled={state.rLintEnabled}
          theme={state.theme}
          onClose={closePalette}
          onRun={runPaletteCommand}
          onNewProject={beginNewProject}
          onSetRscriptPath={api.setRscriptPath}
          onSetPythonPath={api.setPythonPath}
          onSetJuliaPath={api.setJuliaPath}
          onSetHelperDock={api.setHelperDock}
          onSetRLintEnabled={api.setRLintEnabled}
          onSetTheme={api.setTheme}
        />
      ) : null}
      {newProjectOpen ? <NewProjectDialog onResolve={resolveNewProject} /> : null}
    </div>
  )
}
