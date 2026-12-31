import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  configureKernel,
  evalOnKernel,
  fetchKernelStatus,
  interruptKernel,
  isProcessLanguage,
  processLanguageOrDefault,
  resetKernel as resetProcessKernel,
  runAllOnKernel,
  type KernelStatus,
} from '../lib/kernelClient'
import {
  applyTheme,
  loadSettings,
  saveSettings,
  type AppTheme,
  type HelperDock,
} from '../lib/settings'
import { createSharedBag, runCellCode, type RunArtifacts } from '../lib/runtime'
import {
  CANCEL_RETRY_DELAYS_MS,
  buildCancelledConsole,
  cancelledBetweenCellsLines,
  cancelledConsoleLines,
} from '../lib/cancelRun'
import {
  createComment,
  emptyExplanationTemplate,
  linkedExplanationCodeHash,
} from '../lib/explanation'
import {
  addFileChild,
  defaultProjectFiles,
  defaultProjectName,
  deleteFileNode,
  emptyProjectFiles,
  hydratePersistedCell,
  parseProject,
  pathFromRoot,
  renameFileNode,
  type CelloProjectV1,
} from '../lib/projectFile'
import {
  folderManifestAsV1,
  normalizeFolderScriptPath,
  parseFolderManifest,
  planFolderSaveWrites,
  MANIFEST_NAME,
  SIDECAR_DIR,
} from '../lib/folderProject'
import {
  ARTIFACTS_FILE,
  HISTORY_FILE,
  RUNS_DIR,
  UI_FILE,
  mergeParsedSidecar,
  planSidecarWrites,
  sidecarAbsolute,
} from '../lib/folderSidecar'
import {
  createProjectFolder,
  diskEntriesToProjectFiles,
  folderDisplayName,
  joinProjectPath,
  listProjectFolder,
  openProjectFolder,
  openProjectFolderAt,
  readProjectText,
  setKernelProjectCwd,
  writeProjectText,
  type OpenFolderResult,
} from '../lib/projectFs'
import {
  createId,
  cellsToScript,
  defaultScriptPath,
  emptyScript,
  languageLabel,
  resolveCellLanguage,
  scriptToCells,
  starterScript,
} from '../lib/script'
import { bootFlowMermaid, resolveStartupMode } from '../lib/startup'
import {
  emptyEnvByLanguage,
  envForLanguage,
  resolveEnvDisplayLanguage,
  withLanguageEnv,
  withLanguageEnvBatch,
} from '../lib/envByLanguage'
import { showSidecarForOpen } from '../lib/folderOpenListing'
import {
  childrenOf,
  codeCellsInOrder,
  expandAncestors,
  insertCellAfter,
  isGroupCell,
  moveCellAmongSiblings,
  normalizeCellHierarchy,
  preferredOutputPanel,
  removeCellTree,
  toggleGroupCollapsed as toggleCollapsedInList,
} from '../lib/cellGroups'
import {
  latestPanelItemForCell,
  mergeHistoryAfterRun,
  mergePanelAfterRun,
  packageRunOutputs,
} from '../lib/runArtifacts'
import {
  applyCodeHistoryRevert,
  applyTypedHistoryRevert,
  restoreCellCode,
  sourceCodeForConsole,
  sourceCodeForPlot,
  sourceCodeForTable,
} from '../lib/panelRestore'
import { historyCodeDiffFromRestore } from '../lib/historyDiff'
import { saveWorkspace } from '../lib/storage'
import type {
  Cell,
  HistoryEntry,
  KernelLanguage,
  PanelId,
  WorkspaceState,
} from '../types'

function buildFromProject(
  project: CelloProjectV1,
  extras?: Partial<Pick<WorkspaceState, 'kernelStatus' | 'consoleLines' | 'sidePanelOpen'>>,
): WorkspaceState {
  const normalized = normalizeCellHierarchy(project.cells.map((cell) => hydratePersistedCell(cell)))
  const activeCellId = normalized.some((c) => c.id === project.activeCellId)
    ? project.activeCellId
    : normalized[0].id
  // Persist may keep a subcell selected while its stage is collapsed — reveal it
  // so the nav ribbon ←/→ index against a real visible sequence.
  const cells = expandAncestors(normalized, activeCellId)
  return {
    cells,
    activeCellId,
    activePanel: project.activePanel,
    sidePanelOpen: extras?.sidePanelOpen ?? false,
    helperDock: loadSettings().helperDock,
    rLintEnabled: loadSettings().rLintEnabled,
    theme: loadSettings().theme,
    language: project.language,
    kernelStatus: extras?.kernelStatus ?? {
      available: false,
      version: null,
      message: 'Checking kernel…',
    },
    history: [],
    historyIndex: -1,
    plots: [],
    activePlotId: null,
    tables: [],
    activeTableId: null,
    consoleEntries: [],
    activeConsoleId: null,
    env: [],
    envByLanguage: emptyEnvByLanguage(),
    consoleLines: extras?.consoleLines ?? ['Ready. Run a cell with ⌘/Ctrl+Enter.'],
    files: project.files.length > 0 ? project.files : emptyProjectFiles(project.meta.name, project.language),
    meta: project.meta,
    scriptPath: project.scriptPath,
    projectRoot: null,
    filesSource: 'virtual',
    saveOutputs: false,
    hideSidecar: true,
    flowMermaid: null,
    historyCodeDiff: null,
  }
}

/** Empty / welcome workspace — one blank cell, no sales sample mockup. */
function buildEmpty(language: KernelLanguage = 'r', name = defaultProjectName()): WorkspaceState {
  const cells = scriptToCells(emptyScript(language))
  const now = Date.now()
  return {
    cells,
    activeCellId: cells[0].id,
    activePanel: 'cells',
    sidePanelOpen: false,
    helperDock: loadSettings().helperDock,
    rLintEnabled: loadSettings().rLintEnabled,
    theme: loadSettings().theme,
    language,
    kernelStatus: {
      available: false,
      version: null,
      message: 'Checking kernel…',
      rscriptPath: null,
      rscriptOverride: loadSettings().rscriptPath,
      pythonPath: null,
      pythonOverride: loadSettings().pythonPath,
      juliaPath: null,
      juliaOverride: loadSettings().juliaPath,
    },
    history: [],
    historyIndex: -1,
    plots: [],
    activePlotId: null,
    tables: [],
    activeTableId: null,
    consoleEntries: [],
    activeConsoleId: null,
    env: [],
    envByLanguage: emptyEnvByLanguage(),
    consoleLines: [
      'Welcome. Open a folder (⌘/Ctrl+Shift+P → Open folder…) or start a New project.',
    ],
    files: emptyProjectFiles(name, language),
    meta: { name, createdAt: now, updatedAt: now },
    scriptPath: defaultScriptPath(language),
    projectRoot: null,
    filesSource: 'virtual',
    saveOutputs: false,
    hideSidecar: true,
    flowMermaid: null,
    historyCodeDiff: null,
  }
}

/** Explicit sample/mockup (sales starter) — never used on automatic boot. */
function buildSample(language: KernelLanguage = 'r', name = defaultProjectName()): WorkspaceState {
  const cells = scriptToCells(starterScript(language))
  const now = Date.now()
  return {
    cells,
    activeCellId: cells[0].id,
    activePanel: 'cells',
    sidePanelOpen: false,
    helperDock: loadSettings().helperDock,
    rLintEnabled: loadSettings().rLintEnabled,
    theme: loadSettings().theme,
    language,
    kernelStatus: {
      available: false,
      version: null,
      message: 'Checking kernel…',
      rscriptPath: null,
      rscriptOverride: loadSettings().rscriptPath,
      pythonPath: null,
      pythonOverride: loadSettings().pythonPath,
      juliaPath: null,
      juliaOverride: loadSettings().juliaPath,
    },
    history: [],
    historyIndex: -1,
    plots: [],
    activePlotId: null,
    tables: [],
    activeTableId: null,
    consoleEntries: [],
    activeConsoleId: null,
    env: [],
    envByLanguage: emptyEnvByLanguage(),
    consoleLines: ['Loaded sample project. Run a cell with ⌘/Ctrl+Enter.'],
    files: defaultProjectFiles(name, language),
    meta: { name, createdAt: now, updatedAt: now },
    scriptPath: defaultScriptPath(language),
    projectRoot: null,
    filesSource: 'virtual',
    saveOutputs: false,
    hideSidecar: true,
    flowMermaid: null,
    historyCodeDiff: null,
  }
}

function buildInitial(): WorkspaceState {
  // Never auto-load the sample/mockup. Last folder is restored after mount.
  // Flow stays empty until that folder restore supplies this folder's sidecar.
  return {
    ...buildEmpty('r'),
    flowMermaid: bootFlowMermaid({ folderRestored: false }),
  }
}

function rememberLastProjectFolder(root: string | null): void {
  if (!root || root.startsWith('web:')) {
    saveSettings({ lastProjectFolder: null })
    return
  }
  saveSettings({ lastProjectFolder: root })
}

function kernelStatusFromHost(
  status: KernelStatus,
  fallback?: Partial<WorkspaceState['kernelStatus']>,
): WorkspaceState['kernelStatus'] {
  return {
    available: status.available,
    version: status.version,
    message: status.message ?? status.error ?? null,
    rscriptPath: status.rscriptPath ?? fallback?.rscriptPath ?? null,
    rscriptOverride: status.rscriptOverride ?? fallback?.rscriptOverride ?? null,
    pythonPath: status.pythonPath ?? fallback?.pythonPath ?? null,
    pythonOverride: status.pythonOverride ?? fallback?.pythonOverride ?? null,
    juliaPath: status.juliaPath ?? fallback?.juliaPath ?? null,
    juliaOverride: status.juliaOverride ?? fallback?.juliaOverride ?? null,
  }
}

async function syncProcessKernel(language: KernelLanguage): Promise<KernelStatus | null> {
  if (!isProcessLanguage(language)) return null
  const settings = loadSettings()
  return configureKernel({
    language,
    rscriptPath: settings.rscriptPath,
    pythonPath: settings.pythonPath,
    juliaPath: settings.juliaPath,
  })
}

function applyRunToState(
  prev: WorkspaceState,
  args: {
    cellId: string
    cellName: string
    code: string
    result: RunArtifacts
    /** Kernel that produced `result.env` — keeps sibling language caches. */
    language: KernelLanguage
  },
): WorkspaceState {
  const { cellId, cellName, code, result, language } = args
  const envState = withLanguageEnv(prev.envByLanguage, language, result.env, language)
  if (result.cancelled) {
    const cancelled = buildCancelledConsole({
      cellId,
      cellName,
      code,
      result,
      previousConsole: latestPanelItemForCell(prev.consoleEntries, cellId) ?? null,
    })
    return {
      ...prev,
      cells: prev.cells.map((item) =>
        item.id === cellId
          ? {
              ...item,
              status: 'idle' as const,
              error: undefined,
              consoleLines: [...(item.consoleLines ?? []), ...cancelled.lines].slice(-200),
            }
          : item,
      ),
      consoleEntries: mergePanelAfterRun(prev.consoleEntries, cancelled.entry, cancelled.reused),
      activeConsoleId: cancelled.entry.id,
      env: envState.env,
      envByLanguage: envState.envByLanguage,
      consoleLines: [...prev.consoleLines, `▸ ${cellName}`, ...cancelled.lines].slice(-200),
      activePanel: 'console',
      sidePanelOpen: true,
    }
  }
  const previousEntry = [...prev.history].reverse().find((entry) => entry.cellId === cellId)
  const previousPlot = latestPanelItemForCell(prev.plots, cellId)
  const previousTable = latestPanelItemForCell(prev.tables, cellId)
  const previousConsole = latestPanelItemForCell(prev.consoleEntries, cellId)
  const packaged = packageRunOutputs({
    cellId,
    cellName,
    code,
    previousEntry: previousEntry ?? null,
    previousPlot: previousPlot ?? null,
    previousTable: previousTable ?? null,
    previousConsole: previousConsole ?? null,
    result,
    language,
  })
  const displayError = packaged.historyEntry.error

  const plots = mergePanelAfterRun(prev.plots, packaged.plot, packaged.plotReused)
  const tables = mergePanelAfterRun(prev.tables, packaged.table, packaged.tableReused)
  const consoleEntries = mergePanelAfterRun(
    prev.consoleEntries,
    packaged.consoleEntry,
    packaged.consoleReused,
  )
  const history = mergeHistoryAfterRun(
    prev.history,
    packaged.historyEntry,
    packaged.historyReused,
  )
  const historyIndex = history.findIndex((entry) => entry.id === packaged.historyEntry.id)
  let activePanel = prev.activePanel
  let sidePanelOpen = prev.sidePanelOpen
  if (packaged.plot) {
    activePanel = 'plot'
    sidePanelOpen = true
  } else if (packaged.table) {
    activePanel = 'data'
    sidePanelOpen = true
  } else if (result.error) {
    activePanel = 'console'
    sidePanelOpen = true
  }

  const cellConsoleChunk = packaged.consoleEntry.text.split('\n')
  const cellPlotId =
    packaged.plot?.id ??
    [...plots].reverse().find((plot) => plot.cellId === cellId)?.id ??
    null
  const cellTableId =
    packaged.table?.id ??
    [...tables].reverse().find((table) => table.cellId === cellId)?.id ??
    null

  return {
    ...prev,
    cells: prev.cells.map((item) =>
      item.id === cellId
        ? {
            ...item,
            status: displayError ? 'error' : 'ok',
            error: displayError,
            lastRunAt: Date.now(),
            consoleLines: [...(item.consoleLines ?? []), ...cellConsoleChunk].slice(-200),
          }
        : item,
    ),
    historyCodeDiff: null,
    history,
    historyIndex: historyIndex >= 0 ? historyIndex : history.length - 1,
    plots,
    activePlotId: cellPlotId,
    tables,
    activeTableId: cellTableId,
    consoleEntries,
    activeConsoleId: packaged.consoleEntry.id,
    env: envState.env,
    envByLanguage: envState.envByLanguage,
    consoleLines: [
      ...prev.consoleLines,
      `▸ ${cellName}`,
      ...cellConsoleChunk,
    ].slice(-200),
    activePanel,
    sidePanelOpen,
  }
}

export function useWorkspace() {
  const [state, setState] = useState<WorkspaceState>(buildInitial)
  const sharedRef = useRef(createSharedBag())
  const stateRef = useRef(state)
  stateRef.current = state
  const runLock = useRef(false)
  const cancelRequested = useRef(false)
  const runToken = useRef(0)

  const persistable = useMemo(
    () => ({
      cells: state.cells,
      activeCellId: state.activeCellId,
      activePanel: state.activePanel,
      sidePanelOpen: false,
      // App setting (also in localStorage settings); included so the object
      // satisfies WorkspaceState for saveWorkspace typing.
      helperDock: state.helperDock,
      rLintEnabled: state.rLintEnabled,
      theme: state.theme,
      language: state.language,
      kernelStatus: state.kernelStatus,
      scriptPath: state.scriptPath,
      history: [] as WorkspaceState['history'],
      historyIndex: -1,
      plots: [] as WorkspaceState['plots'],
      activePlotId: null,
      tables: [] as WorkspaceState['tables'],
      activeTableId: null,
      consoleEntries: [] as WorkspaceState['consoleEntries'],
      activeConsoleId: null,
      env: [] as WorkspaceState['env'],
      envByLanguage: emptyEnvByLanguage(),
      consoleLines: [] as string[],
      // localStorage stays memory-mode; never persist a live disk listing.
      files:
        state.filesSource === 'disk'
          ? emptyProjectFiles(state.meta.name, state.language)
          : state.files,
      meta: state.meta,
      projectRoot: null,
      filesSource: 'virtual' as const,
      saveOutputs: false,
      hideSidecar: true,
      flowMermaid: state.flowMermaid,
      historyCodeDiff: null,
    }),
    [
      state.cells,
      state.filesSource,
      state.activeCellId,
      state.activePanel,
      state.helperDock,
      state.rLintEnabled,
      state.theme,
      state.language,
      state.kernelStatus,
      state.scriptPath,
      state.files,
      state.meta,
      state.flowMermaid,
    ],
  )

  const saveErrorRef = useRef<string | null>(null)

  useEffect(() => {
    const result = saveWorkspace(persistable)
    if (!result.ok) {
      saveErrorRef.current = result.error
      console.warn('Cello autosave failed:', result.error)
    } else {
      saveErrorRef.current = null
    }
  }, [persistable])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const settings = loadSettings()
      const language = stateRef.current.language
      let status: KernelStatus
      try {
        status = isProcessLanguage(language)
          ? await configureKernel({
              language,
              rscriptPath: settings.rscriptPath,
              pythonPath: settings.pythonPath,
              juliaPath: settings.juliaPath,
            })
          : await fetchKernelStatus()
      } catch {
        status = await fetchKernelStatus()
      }
      if (cancelled) return
      const label = languageLabel(isProcessLanguage(language) ? language : status.language)
      setState((prev) => ({
        ...prev,
        kernelStatus: kernelStatusFromHost(status, {
          rscriptOverride: settings.rscriptPath,
          pythonOverride: settings.pythonPath,
          juliaOverride: settings.juliaPath,
        }),
        consoleLines: [
          ...prev.consoleLines,
          status.available
            ? `${label} kernel ready${status.version ? ` (${label} ${status.version})` : ''}${
                language === 'python' && status.pythonPath
                  ? ` · ${status.pythonPath}`
                  : language === 'julia' && status.juliaPath
                    ? ` · ${status.juliaPath}`
                    : language === 'r' && status.rscriptPath
                      ? ` · ${status.rscriptPath}`
                      : ''
              }.`
            : isProcessLanguage(language)
              ? `${label} kernel unavailable — ${status.message ?? status.error ?? 'unknown reason'}.`
              : `Process kernel idle (using in-browser JS).`,
        ].slice(-200),
      }))
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const activeCell = useMemo(
    () => state.cells.find((cell) => cell.id === state.activeCellId) ?? state.cells[0],
    [state.cells, state.activeCellId],
  )

  const scriptText = useMemo(
    () => cellsToScript(state.cells, state.language),
    [state.cells, state.language],
  )

  const setPanel = useCallback((panel: PanelId) => {
    setState((prev) => ({ ...prev, activePanel: panel, sidePanelOpen: true }))
  }, [])

  const toggleSidePanel = useCallback((panel: PanelId) => {
    setState((prev) => {
      if (prev.sidePanelOpen && prev.activePanel === panel) {
        return { ...prev, sidePanelOpen: false }
      }
      return { ...prev, activePanel: panel, sidePanelOpen: true }
    })
  }, [])

  const collapseSidePanel = useCallback(() => {
    setState((prev) => ({ ...prev, sidePanelOpen: false }))
  }, [])

  /** Expand collapsed parents of the current selection (nav / Cells list sync). */
  const revealActiveCell = useCallback(() => {
    setState((prev) => {
      const cells = expandAncestors(prev.cells, prev.activeCellId)
      if (cells === prev.cells) return prev
      return { ...prev, cells }
    })
  }, [])

  const selectCell = useCallback((cellId: string, panel?: PanelId) => {
    setState((prev) => {
      const cells = expandAncestors(prev.cells, cellId)
      const selected = cells.find((cell) => cell.id === cellId)
      // Stages have no own artifacts — surface the latest child outputs/errors.
      const artifactIds =
        selected && isGroupCell(selected)
          ? new Set(childrenOf(cells, cellId).map((child) => child.id))
          : new Set([cellId])
      const cellPlots = prev.plots.filter((plot) => artifactIds.has(plot.cellId))
      const cellTables = prev.tables.filter((table) => artifactIds.has(table.cellId))
      const cellConsole = prev.consoleEntries.filter((entry) =>
        artifactIds.has(entry.cellId),
      )
      const cellHistory = prev.history.filter((entry) => artifactIds.has(entry.cellId))
      const latestHistory = cellHistory[cellHistory.length - 1]
      // Env follows the selected cell's kernel — do not keep a sibling language's
      // last-run snapshot (that looked like Cello "deleted" the environment).
      const displayLang = resolveEnvDisplayLanguage(selected, cells, prev.language)
      // Keep Flow/Files/Env/… as-is. On Plot/Data/Console, prefer the panel that
      // matches this cell's artifacts so plot cells that also load a table (demo
      // 5.1) surface Plot after Run all instead of staying on Data.
      const activePanel =
        panel ??
        (preferredOutputPanel({
          currentPanel: prev.activePanel,
          hasPlot: cellPlots.length > 0,
          hasTable: cellTables.length > 0,
          hasConsole: cellConsole.length > 0,
        }) as typeof prev.activePanel)
      return {
        ...prev,
        cells,
        activeCellId: cellId,
        activePanel,
        sidePanelOpen: panel ? true : prev.sidePanelOpen,
        activePlotId: cellPlots[cellPlots.length - 1]?.id ?? null,
        activeTableId: cellTables[cellTables.length - 1]?.id ?? null,
        activeConsoleId: cellConsole[cellConsole.length - 1]?.id ?? null,
        historyIndex: latestHistory
          ? prev.history.findIndex((entry) => entry.id === latestHistory.id)
          : -1,
        env: envForLanguage(prev.envByLanguage, displayLang),
        // Diff marks are for the restored cell — leave when jumping away.
        historyCodeDiff:
          prev.historyCodeDiff && prev.historyCodeDiff.cellId === cellId
            ? prev.historyCodeDiff
            : null,
      }
    })
  }, [])

  const updateActiveCode = useCallback((code: string) => {
    setState((prev) => {
      const active = prev.cells.find((cell) => cell.id === prev.activeCellId)
      if (active && isGroupCell(active)) return prev
      return {
        ...prev,
        cells: prev.cells.map((cell) =>
          cell.id === prev.activeCellId
            ? { ...cell, code, status: 'idle', error: undefined }
            : cell,
        ),
        // Typing dismisses history diff decorations.
        historyCodeDiff: null,
      }
    })
  }, [])

  const clearHistoryCodeDiff = useCallback(() => {
    setState((prev) => (prev.historyCodeDiff ? { ...prev, historyCodeDiff: null } : prev))
  }, [])

  const renameCell = useCallback((cellId: string, name: string) => {
    setState((prev) => ({
      ...prev,
      cells: prev.cells.map((cell) => (cell.id === cellId ? { ...cell, name } : cell)),
    }))
  }, [])

  const updateExplanation = useCallback((cellId: string, explanation: string) => {
    setState((prev) => ({
      ...prev,
      cells: prev.cells.map((cell) => {
        if (cell.id !== cellId) return cell
        const explanationCodeHash = linkedExplanationCodeHash(cell.code, explanation)
        return {
          ...cell,
          explanation,
          ...(explanationCodeHash
            ? { explanationCodeHash }
            : { explanationCodeHash: undefined }),
        }
      }),
    }))
  }, [])

  /** Re-link explanation to current source without editing the Markdown. */
  const syncExplanationToCode = useCallback((cellId: string) => {
    setState((prev) => ({
      ...prev,
      cells: prev.cells.map((cell) => {
        if (cell.id !== cellId) return cell
        const explanationCodeHash = linkedExplanationCodeHash(cell.code, cell.explanation)
        return {
          ...cell,
          ...(explanationCodeHash
            ? { explanationCodeHash }
            : { explanationCodeHash: undefined }),
        }
      }),
    }))
  }, [])

  const addExplanationComment = useCallback((cellId: string, body: string) => {
    const trimmed = body.trim()
    if (!trimmed) return
    const comment = createComment(trimmed, 'user')
    setState((prev) => ({
      ...prev,
      cells: prev.cells.map((cell) =>
        cell.id === cellId ? { ...cell, comments: [...(cell.comments ?? []), comment] } : cell,
      ),
    }))
  }, [])

  const addCell = useCallback((afterId?: string) => {
    setState((prev) => {
      const after = afterId ?? prev.activeCellId
      const codeCount = codeCellsInOrder(prev.cells).length
      const cell: Cell = {
        id: createId('cell'),
        name: `Cell ${codeCount + 1}`,
        code: '',
        kind: 'code',
        parentId: null,
        collapsed: false,
        status: 'idle',
        explanation: emptyExplanationTemplate(),
        comments: [],
      }
      const inserted = insertCellAfter(prev.cells, cell, after)
      const cells = expandAncestors(inserted, cell.id)
      return {
        ...prev,
        cells,
        activeCellId: cell.id,
        activePanel: 'cells',
        sidePanelOpen: true,
      }
    })
  }, [])

  const addGroup = useCallback((afterId?: string) => {
    setState((prev) => {
      const after = afterId ?? prev.activeCellId
      const groupId = createId('group')
      const childId = createId('cell')
      const group: Cell = {
        id: groupId,
        name: 'New stage',
        code: '',
        kind: 'group',
        parentId: null,
        collapsed: false,
        status: 'idle',
        explanation: emptyExplanationTemplate(),
        comments: [],
      }
      const child: Cell = {
        id: childId,
        name: 'Subcell 1',
        code: '',
        kind: 'code',
        parentId: groupId,
        collapsed: false,
        status: 'idle',
        explanation: emptyExplanationTemplate(),
        comments: [],
      }
      // Insert group after the current block, then attach the first subcell.
      const withGroup = insertCellAfter(prev.cells, group, after)
      const cells = insertCellAfter(withGroup, child, groupId)
      return {
        ...prev,
        cells,
        activeCellId: groupId,
        activePanel: 'cells',
        sidePanelOpen: true,
      }
    })
  }, [])

  const toggleGroupCollapsed = useCallback((groupId: string) => {
    setState((prev) => {
      const cells = toggleCollapsedInList(prev.cells, groupId)
      const group = cells.find((cell) => cell.id === groupId)
      const active = cells.find((cell) => cell.id === prev.activeCellId)
      // If the active subcell is now hidden, select the stage itself.
      const activeCellId =
        group?.collapsed && active?.parentId === groupId ? groupId : prev.activeCellId
      return { ...prev, cells, activeCellId }
    })
  }, [])

  const deleteCell = useCallback((cellId: string) => {
    setState((prev) => {
      const target = prev.cells.find((cell) => cell.id === cellId)
      const removedIds = new Set<string>([cellId])
      if (target && isGroupCell(target)) {
        for (const cell of prev.cells) {
          if (cell.parentId === cellId) removedIds.add(cell.id)
        }
      }
      const remaining = removeCellTree(prev.cells, cellId)
      const cells =
        remaining.length === 0
          ? [
              {
                id: createId('cell'),
                name: 'Untitled',
                code: '',
                kind: 'code' as const,
                parentId: null,
                collapsed: false,
                status: 'idle' as const,
                explanation: emptyExplanationTemplate(),
                comments: [],
              },
            ]
          : remaining
      const deletedIndex = prev.cells.findIndex((c) => c.id === cellId)
      const activeStillThere = cells.some((cell) => cell.id === prev.activeCellId)
      const activeCellId = activeStillThere
        ? prev.activeCellId
        : remaining.length === 0
          ? cells[0].id
          : cells[Math.max(0, Math.min(deletedIndex, cells.length) - 1)]?.id ?? cells[0].id
      const history = prev.history.filter((entry) => !removedIds.has(entry.cellId))
      const historyIndex =
        history.length === 0 ? -1 : Math.min(prev.historyIndex, history.length - 1)
      const plots = prev.plots.filter((plot) => !removedIds.has(plot.cellId))
      const tables = prev.tables.filter((table) => !removedIds.has(table.cellId))
      const consoleEntries = prev.consoleEntries.filter(
        (entry) => !removedIds.has(entry.cellId),
      )
      return {
        ...prev,
        cells,
        activeCellId,
        history,
        historyIndex,
        plots,
        tables,
        consoleEntries,
        activePlotId: plots.find((plot) => plot.cellId === activeCellId)?.id
          ?? plots[plots.length - 1]?.id
          ?? null,
        activeTableId: tables.find((table) => table.cellId === activeCellId)?.id
          ?? tables[tables.length - 1]?.id
          ?? null,
        activeConsoleId: consoleEntries.find((entry) => entry.cellId === activeCellId)?.id
          ?? consoleEntries[consoleEntries.length - 1]?.id
          ?? null,
      }
    })
  }, [])

  const moveCell = useCallback((cellId: string, direction: -1 | 1) => {
    setState((prev) => {
      const cells = moveCellAmongSiblings(prev.cells, cellId, direction)
      if (cells === prev.cells) return prev
      return { ...prev, cells }
    })
  }, [])

  const setLanguage = useCallback((language: KernelLanguage) => {
    setState((prev) => {
      if (prev.language === language) return prev
      sharedRef.current = createSharedBag()
      const cells = scriptToCells(emptyScript(language))
      const scriptPath = defaultScriptPath(language)
      const switchNote = `Switched project primary to ${languageLabel(language)}. Cells reset to a blank Untitled cell.`
      return {
        ...prev,
        language,
        cells,
        activeCellId: cells[0].id,
        scriptPath,
        files:
          prev.filesSource === 'disk'
            ? prev.files
            : emptyProjectFiles(prev.meta.name, language),
        history: [],
        historyIndex: -1,
        plots: [],
        tables: [],
        consoleEntries: [],
        env: [],
        envByLanguage: emptyEnvByLanguage(),
        activePlotId: null,
        activeTableId: null,
        activeConsoleId: null,
        consoleLines: [...prev.consoleLines, switchNote].slice(-200),
        activePanel: 'cells',
        sidePanelOpen: false,
        flowMermaid: null,
        historyCodeDiff: null,
      }
    })
    if (isProcessLanguage(language)) {
      void syncProcessKernel(language)
        .then(async (status) => {
          if (!status) return
          setState((prev) => ({
            ...prev,
            kernelStatus: kernelStatusFromHost(status, prev.kernelStatus),
          }))
          await resetProcessKernel().catch(() => {
            /* status banner already covers unavailability */
          })
        })
        .catch(() => {
          /* ignore */
        })
    }
  }, [])

  /**
   * Set (or clear) the active cell's kernel without wiping the project.
   * Pass `null` / omit override to inherit the project primary language.
   */
  const setCellLanguage = useCallback(
    (language: KernelLanguage | null, cellId?: string) => {
      setState((prev) => {
        const id = cellId ?? prev.activeCellId
        const cell = prev.cells.find((item) => item.id === id)
        if (!cell || isGroupCell(cell)) return prev
        const nextLanguage = language
        const current = cell.language
        if (nextLanguage === null) {
          if (current === undefined) return prev
          return {
            ...prev,
            cells: prev.cells.map((item) => {
              if (item.id !== id) return item
              const { language: _drop, ...rest } = item
              return rest
            }),
            consoleLines: [
              ...prev.consoleLines,
              `Cell “${cell.name}” inherits project language (${languageLabel(prev.language)}).`,
            ].slice(-200),
          }
        }
        // Matching the project primary clears the override (lean cello.json).
        if (nextLanguage === prev.language) {
          if (current === undefined) return prev
          return {
            ...prev,
            cells: prev.cells.map((item) => {
              if (item.id !== id) return item
              const { language: _drop, ...rest } = item
              void _drop
              return rest
            }),
            consoleLines: [
              ...prev.consoleLines,
              `Cell “${cell.name}” uses project language (${languageLabel(prev.language)}).`,
            ].slice(-200),
          }
        }
        if (current === nextLanguage) return prev
        return {
          ...prev,
          cells: prev.cells.map((item) =>
            item.id === id ? { ...item, language: nextLanguage } : item,
          ),
          consoleLines: [
            ...prev.consoleLines,
            `Cell “${cell.name}” → ${languageLabel(nextLanguage)} (project primary stays ${languageLabel(prev.language)}).`,
          ].slice(-200),
        }
      })
      if (language && isProcessLanguage(language)) {
        void syncProcessKernel(language)
          .then((status) => {
            if (!status) return
            setState((prev) => ({
              ...prev,
              kernelStatus: kernelStatusFromHost(status, prev.kernelStatus),
            }))
          })
          .catch(() => {
            /* ignore */
          })
      }
    },
    [],
  )

  const newProject = useCallback((language?: KernelLanguage, name = 'untitled') => {
    sharedRef.current = createSharedBag()
    const lang = language ?? stateRef.current.language
    void setKernelProjectCwd(null)
    // In-memory new project does not clear lastProjectFolder — next boot
    // still prefers the most recently opened disk folder.
    setState((prev) => {
      const fresh = buildEmpty(lang, name.trim() || 'untitled')
      return {
        ...fresh,
        kernelStatus: prev.kernelStatus,
        consoleLines: [
          `New project “${fresh.meta.name}” (${languageLabel(lang)}).`,
        ],
        activePanel: 'files',
        sidePanelOpen: true,
      }
    })
    if (isProcessLanguage(lang)) {
      void syncProcessKernel(lang)
        .then(async (status) => {
          if (status) {
            setState((prev) => ({
              ...prev,
              kernelStatus: kernelStatusFromHost(status, prev.kernelStatus),
            }))
          }
          await resetProcessKernel().catch(() => {
            /* status banner already covers unavailability */
          })
        })
        .catch(() => {
          /* ignore */
        })
    }
  }, [])

  const openProjectJson = useCallback((raw: string): { ok: true } | { ok: false; error: string } => {
    const parsed = parseProject(raw)
    if (!parsed.ok) return parsed
    sharedRef.current = createSharedBag()
    void setKernelProjectCwd(null)
    setState((prev) => {
      const next = buildFromProject(parsed.project, {
        kernelStatus: prev.kernelStatus,
        consoleLines: [
          `Opened project “${parsed.project.meta.name}” (${parsed.project.cells.length} cells).`,
        ],
        sidePanelOpen: true,
      })
      return { ...next, activePanel: 'files', sidePanelOpen: true }
    })
    if (isProcessLanguage(parsed.project.language)) {
      void syncProcessKernel(parsed.project.language)
        .then(async (status) => {
          if (status) {
            setState((prev) => ({
              ...prev,
              kernelStatus: kernelStatusFromHost(status, prev.kernelStatus),
            }))
          }
          await resetProcessKernel().catch(() => {
            /* ignore */
          })
        })
        .catch(() => {
          /* ignore */
        })
    }
    return { ok: true }
  }, [])

  const loadSampleProject = useCallback((language?: KernelLanguage) => {
    sharedRef.current = createSharedBag()
    const lang = language ?? stateRef.current.language
    void setKernelProjectCwd(null)
    setState((prev) => {
      const sample = buildSample(lang, 'sample')
      return {
        ...sample,
        kernelStatus: prev.kernelStatus,
        consoleLines: [
          `Loaded sample project (${languageLabel(lang)}). Open a folder anytime for a real project.`,
        ],
        activePanel: 'cells',
        sidePanelOpen: false,
      }
    })
    if (isProcessLanguage(lang)) {
      void syncProcessKernel(lang)
        .then(async (status) => {
          if (status) {
            setState((prev) => ({
              ...prev,
              kernelStatus: kernelStatusFromHost(status, prev.kernelStatus),
            }))
          }
          await resetProcessKernel().catch(() => {
            /* ignore */
          })
        })
        .catch(() => {
          /* ignore */
        })
    }
  }, [])

  const refreshDiskFiles = useCallback(async () => {
    const root = stateRef.current.projectRoot
    if (!root || stateRef.current.filesSource !== 'disk') return
    const listed = await listProjectFolder(root, {
      showSidecar: !stateRef.current.hideSidecar,
    })
    if (!listed.ok) {
      setState((prev) => ({
        ...prev,
        consoleLines: [...prev.consoleLines, `Could not list folder: ${listed.error}`].slice(-200),
      }))
      return
    }
    const name = folderDisplayName(root)
    setState((prev) => ({
      ...prev,
      files: diskEntriesToProjectFiles(name, listed.entries, {
        showSidecar: !prev.hideSidecar,
      }),
    }))
  }, [])

  const applyOpenedFolder = useCallback(async (
    picked: Extract<OpenFolderResult, { ok: true }>,
  ): Promise<{ ok: true; created: boolean } | { ok: false; error: string }> => {
    const parsed = picked.manifestText
      ? parseFolderManifest(picked.manifestText)
      : { ok: false as const, error: 'Missing cello.json' }
    if (!parsed.ok) {
      return { ok: false, error: parsed.error }
    }

    // Existing folders may have scriptPath pointing at cello.json (File panel click).
    // Normalize so Active script / Save target the language source without a new folder.
    const normalizedScriptPath = normalizeFolderScriptPath(
      parsed.project.scriptPath,
      parsed.project.language,
    )
    const asV1 = folderManifestAsV1({
      ...parsed.project,
      scriptPath: normalizedScriptPath,
    })
    sharedRef.current = createSharedBag()
    // Web virtual roots (web:…) cannot set a real kernel cwd.
    if (!picked.root.startsWith('web:')) {
      await setKernelProjectCwd(picked.root)
    } else {
      await setKernelProjectCwd(null)
    }

    // Restore structure B sidecar first so the disk listing can honor
    // ui.json `hideSidecar` (polyglot demo sets false so `.cello/` is visible).
    const isWebRoot = picked.root.startsWith('web:')
    const [historyFile, uiFile, artifactsFile] = isWebRoot
      ? [
          { ok: false as const, error: 'web' },
          { ok: false as const, error: 'web' },
          { ok: false as const, error: 'web' },
        ]
      : await Promise.all([
          readProjectText(sidecarAbsolute(picked.root, HISTORY_FILE)),
          readProjectText(sidecarAbsolute(picked.root, UI_FILE)),
          readProjectText(sidecarAbsolute(picked.root, RUNS_DIR, ARTIFACTS_FILE)),
        ])
    const sidecar = mergeParsedSidecar({
      historyText: historyFile.ok ? historyFile.text : null,
      uiText: uiFile.ok ? uiFile.text : null,
      artifactsText: artifactsFile.ok ? artifactsFile.text : null,
    })
    const hideSidecar = sidecar.ui.hideSidecar ?? true
    const showSidecar = showSidecarForOpen(hideSidecar)

    const folderName = folderDisplayName(picked.root)
    const listed = isWebRoot
      ? { ok: false as const, error: 'web' }
      : await listProjectFolder(picked.root, { showSidecar })
    const diskFiles = listed.ok
      ? diskEntriesToProjectFiles(folderName, listed.entries, { showSidecar })
      : [
          {
            id: 'disk:',
            name: folderName,
            kind: 'folder' as const,
            children: [{ id: `disk:${MANIFEST_NAME}`, name: MANIFEST_NAME, kind: 'file' as const }],
          },
        ]

    setState((prev) => {
      const next = buildFromProject(asV1, {
        kernelStatus: prev.kernelStatus,
        consoleLines: [
          picked.created
            ? `Initialized Cello project in ${picked.root} (wrote ${MANIFEST_NAME} + ${SIDECAR_DIR}/).`
            : `Opened folder project “${parsed.project.meta.name}” · ${picked.root}`,
        ],
        sidePanelOpen: true,
      })
      const activeFromUi =
        sidecar.ui.activeCellId &&
        next.cells.some((cell) => cell.id === sidecar.ui.activeCellId)
          ? sidecar.ui.activeCellId
          : next.activeCellId
      const cells = expandAncestors(next.cells, activeFromUi)
      const activeCell = cells.find((cell) => cell.id === activeFromUi)
      const displayLang = resolveEnvDisplayLanguage(activeCell, cells, next.language)
      return {
        ...next,
        cells,
        files: isWebRoot
          ? [
              {
                id: 'disk:',
                name: folderName.replace(/^web:/, '') || parsed.project.meta.name,
                kind: 'folder' as const,
                children: [
                  { id: `disk:${MANIFEST_NAME}`, name: MANIFEST_NAME, kind: 'file' as const },
                ],
              },
            ]
          : diskFiles,
        projectRoot: isWebRoot ? null : picked.root,
        filesSource: isWebRoot ? 'virtual' : 'disk',
        scriptPath: normalizedScriptPath,
        saveOutputs: sidecar.ui.saveOutputs ?? false,
        hideSidecar,
        helperDock: sidecar.ui.helperDock ?? next.helperDock,
        flowMermaid: bootFlowMermaid({
          folderRestored: true,
          folderFlowMermaid: sidecar.ui.flowMermaid,
        }),
        activeCellId: activeFromUi,
        activePanel: sidecar.ui.activePanel ?? 'files',
        sidePanelOpen: true,
        history: sidecar.history,
        historyIndex: sidecar.historyIndex,
        plots: sidecar.plots,
        tables: sidecar.tables,
        consoleEntries: sidecar.consoleEntries,
        activePlotId: sidecar.activePlotId,
        activeTableId: sidecar.activeTableId,
        activeConsoleId: sidecar.activeConsoleId,
        env: envForLanguage(next.envByLanguage, displayLang),
        meta: {
          ...next.meta,
          name: parsed.project.meta.name || folderName.replace(/^web:/, ''),
        },
      }
    })

    rememberLastProjectFolder(isWebRoot ? null : picked.root)

    if (isProcessLanguage(parsed.project.language)) {
      void syncProcessKernel(parsed.project.language)
        .then(async (status) => {
          if (status) {
            setState((prev) => ({
              ...prev,
              kernelStatus: kernelStatusFromHost(status, prev.kernelStatus),
            }))
          }
          await resetProcessKernel().catch(() => {
            /* ignore */
          })
        })
        .catch(() => {
          /* ignore */
        })
    }
    return { ok: true, created: picked.created }
  }, [])

  const openFolder = useCallback(async (): Promise<
    { ok: true; created: boolean } | { ok: false; error: string; cancelled?: boolean }
  > => {
    const picked = await openProjectFolder()
    if (!picked.ok) {
      return {
        ok: false,
        error: picked.error,
        cancelled: picked.cancelled,
      }
    }
    return applyOpenedFolder(picked)
  }, [applyOpenedFolder])

  // Startup: reopen last folder when remembered; otherwise stay empty (no sample).
  useEffect(() => {
    let cancelled = false
    const settings = loadSettings()
    if (resolveStartupMode(settings) !== 'folder') return
    const folder = settings.lastProjectFolder
    if (!folder) return

    void openProjectFolderAt(folder).then(async (picked) => {
      if (cancelled) return
      if (!picked.ok) {
        rememberLastProjectFolder(null)
        setState((prev) => ({
          ...buildEmpty(prev.language),
          kernelStatus: prev.kernelStatus,
          helperDock: prev.helperDock,
          rLintEnabled: prev.rLintEnabled,
          theme: prev.theme,
          flowMermaid: bootFlowMermaid({ folderRestored: false }),
          consoleLines: [
            `Could not reopen last folder (${folder}): ${picked.error}. Starting empty.`,
          ],
        }))
        return
      }
      const result = await applyOpenedFolder(picked)
      if (cancelled) return
      if (!result.ok) {
        rememberLastProjectFolder(null)
        setState((prev) => ({
          ...buildEmpty(prev.language),
          kernelStatus: prev.kernelStatus,
          helperDock: prev.helperDock,
          rLintEnabled: prev.rLintEnabled,
          theme: prev.theme,
          flowMermaid: bootFlowMermaid({ folderRestored: false }),
          consoleLines: [
            `Could not restore last folder: ${result.error}. Starting empty.`,
          ],
        }))
      }
    })

    return () => {
      cancelled = true
    }
  }, [applyOpenedFolder])

  const createFolderProject = useCallback(async (
    name: string,
    parent: string,
  ): Promise<
    | { ok: true; created: boolean }
    | { ok: false; error: string; cancelled?: boolean; inMemoryName?: string }
  > => {
    const picked = await createProjectFolder(name, parent)
    if (!picked.ok) {
      if (picked.error.startsWith('WEB_IN_MEMORY:')) {
        return {
          ok: false,
          error: picked.error,
          inMemoryName: picked.error.slice('WEB_IN_MEMORY:'.length) || name,
        }
      }
      return {
        ok: false,
        error: picked.error,
        cancelled: picked.cancelled,
      }
    }
    return applyOpenedFolder(picked)
  }, [applyOpenedFolder])

  const saveFolderProject = useCallback(async (): Promise<
    { ok: true } | { ok: false; error: string }
  > => {
    const snapshot = stateRef.current
    if (!snapshot.projectRoot || snapshot.filesSource !== 'disk') {
      return { ok: false, error: 'No folder project is open' }
    }

    if (snapshot.cells.length === 0) {
      return { ok: false, error: 'Nothing to save — project has no cells' }
    }

    // Lean manifest + per-language kernel mirrors (analysis.R / .py / .jl even
    // when scriptPath was cello.json / missing). Existing folders keep working.
    const planned = planFolderSaveWrites(snapshot)
    const sidecar = planSidecarWrites(snapshot)
    const files = [...planned.files, ...sidecar.files]

    for (const file of files) {
      const abs = joinProjectPath(snapshot.projectRoot, file.relativePath)
      const written = await writeProjectText(abs, file.contents)
      if (!written.ok) {
        return {
          ok: false,
          error: `Could not write ${file.relativePath}: ${written.error}`,
        }
      }
    }

    const sideBits = files
      .map((file) => file.relativePath)
      .filter((rel) => rel !== MANIFEST_NAME)
    setState((prev) => ({
      ...prev,
      meta: { ...prev.meta, updatedAt: Date.now() },
      // Keep Active script aligned with the kernel source we flushed (not cello.json).
      scriptPath: planned.scriptPath,
      consoleLines: [
        ...prev.consoleLines,
        `Saved ${MANIFEST_NAME} (${snapshot.cells.length} cells) + ${sideBits.join(', ')}.`,
      ].slice(-200),
    }))
    await refreshDiskFiles()
    return { ok: true }
  }, [refreshDiskFiles])

  /**
   * Re-read cello.json (and listing) after an Agent file edit so the editor
   * matches disk. Keeps the current project root and kernel cwd.
   */
  const reloadFolderProjectFromDisk = useCallback(async (): Promise<
    { ok: true } | { ok: false; error: string }
  > => {
    const snapshot = stateRef.current
    const root = snapshot.projectRoot
    if (!root || snapshot.filesSource !== 'disk') {
      return { ok: false, error: 'No folder project is open' }
    }
    const manifest = await readProjectText(joinProjectPath(root, MANIFEST_NAME))
    if (!manifest.ok) {
      return { ok: false, error: manifest.error }
    }
    const parsed = parseFolderManifest(manifest.text)
    if (!parsed.ok) return parsed

    const normalizedScriptPath = normalizeFolderScriptPath(
      parsed.project.scriptPath,
      parsed.project.language,
    )
    const asV1 = folderManifestAsV1({
      ...parsed.project,
      scriptPath: normalizedScriptPath,
    })
    const nextCells = buildFromProject(asV1, {
      kernelStatus: snapshot.kernelStatus,
      consoleLines: snapshot.consoleLines,
      sidePanelOpen: snapshot.sidePanelOpen,
    })
    const activeCellId = nextCells.cells.some((cell) => cell.id === snapshot.activeCellId)
      ? snapshot.activeCellId
      : nextCells.activeCellId

    const uiFile = await readProjectText(sidecarAbsolute(root, UI_FILE))
    const sidecarUi = mergeParsedSidecar({
      historyText: null,
      uiText: uiFile.ok ? uiFile.text : null,
      artifactsText: null,
    }).ui

    setState((prev) => ({
      ...prev,
      cells: expandAncestors(nextCells.cells, activeCellId),
      activeCellId,
      language: parsed.project.language,
      scriptPath: normalizedScriptPath,
      meta: {
        ...parsed.project.meta,
        name: parsed.project.meta.name || prev.meta.name,
      },
      flowMermaid:
        typeof sidecarUi.flowMermaid === 'string' ? sidecarUi.flowMermaid : prev.flowMermaid,
    }))
    await refreshDiskFiles()
    return { ok: true }
  }, [refreshDiskFiles])

  const setFlowMermaid = useCallback((flowMermaid: string | null) => {
    setState((prev) => (prev.flowMermaid === flowMermaid ? prev : { ...prev, flowMermaid }))
  }, [])

  const setHideSidecar = useCallback((hideSidecar: boolean) => {
    setState((prev) => ({ ...prev, hideSidecar }))
    queueMicrotask(() => {
      void refreshDiskFiles()
    })
  }, [refreshDiskFiles])

  const setSaveOutputs = useCallback((saveOutputs: boolean) => {
    setState((prev) => ({ ...prev, saveOutputs }))
  }, [])

  const renameProject = useCallback((name: string) => {
    const trimmed = name.trim()
    if (!trimmed) return
    setState((prev) => {
      const files =
        prev.files[0]?.kind === 'folder'
          ? [{ ...prev.files[0], name: trimmed }, ...prev.files.slice(1)]
          : prev.files
      return {
        ...prev,
        files,
        meta: { ...prev.meta, name: trimmed, updatedAt: Date.now() },
      }
    })
  }, [])

  const renameProjectFile = useCallback((id: string, name: string) => {
    setState((prev) => {
      // Disk mode is listing-only for now (rename lands with later FS write APIs).
      if (prev.filesSource === 'disk') return prev
      const files = renameFileNode(prev.files, id, name)
      const root = files[0]
      const meta =
        root?.kind === 'folder' && root.id === id
          ? { ...prev.meta, name: root.name, updatedAt: Date.now() }
          : { ...prev.meta, updatedAt: Date.now() }
      // Keep scriptPath in sync when the active file is renamed.
      const path = pathFromRoot(files, id)
      let scriptPath = prev.scriptPath
      if (path && prev.scriptPath) {
        const oldPath = pathFromRoot(prev.files, id)
        if (oldPath && oldPath === prev.scriptPath) scriptPath = path
      }
      return { ...prev, files, meta, scriptPath }
    })
  }, [])

  const addProjectFile = useCallback(
    (parentId: string, kind: 'file' | 'folder', name: string) => {
      setState((prev) => {
        if (prev.filesSource === 'disk') return prev
        return {
          ...prev,
          files: addFileChild(prev.files, parentId, kind, name),
          meta: { ...prev.meta, updatedAt: Date.now() },
        }
      })
    },
    [],
  )

  const deleteProjectFile = useCallback((id: string) => {
    setState((prev) => {
      if (prev.filesSource === 'disk') return prev
      // Never delete the project root.
      if (prev.files[0]?.id === id) return prev
      return {
        ...prev,
        files: deleteFileNode(prev.files, id),
        meta: { ...prev.meta, updatedAt: Date.now() },
      }
    })
  }, [])

  const selectProjectFile = useCallback((id: string) => {
    setState((prev) => {
      // Disk nodes encode relative path in the id: `disk:path/to/file`.
      if (id.startsWith('disk:')) {
        const rel = id.slice('disk:'.length)
        if (!rel) return prev
        return {
          ...prev,
          scriptPath: rel,
          activePanel: 'files',
          sidePanelOpen: true,
        }
      }
      const path = pathFromRoot(prev.files, id)
      if (path === null || path === '') return prev
      return {
        ...prev,
        scriptPath: path,
        activePanel: 'files',
        sidePanelOpen: true,
      }
    })
  }, [])

  const runCell = useCallback(async (cellId?: string) => {
    if (runLock.current) return
    const snapshot = stateRef.current
    const id = cellId ?? snapshot.activeCellId
    const cell = snapshot.cells.find((item) => item.id === id)
    if (!cell) return

    // Running a group executes its subcells in order (same as a scoped Run all).
    if (isGroupCell(cell)) {
      const kids = codeCellsInOrder(snapshot.cells).filter((item) => item.parentId === id)
      if (kids.length === 0) return
      runLock.current = true
      cancelRequested.current = false
      runToken.current += 1
    cancelRequested.current = false
    runToken.current += 1
      setState((prev) => ({
        ...prev,
        cells: expandAncestors(
          prev.cells.map((item) =>
            item.parentId === id || item.id === id
              ? { ...item, status: 'running' as const, error: undefined }
              : item,
          ),
          kids[0].id,
        ),
      }))
      try {
        for (const kid of kids) {
          if (cancelRequested.current) break
          const latest = stateRef.current
          const kidLang = resolveCellLanguage(kid, latest.language)
          let result: RunArtifacts
          try {
            if (isProcessLanguage(kidLang)) {
              result = await evalOnKernel(kid.code, kid.id, kidLang)
            } else {
              result = runCellCode(kid.code, sharedRef.current, { cellId: kid.id })
            }
          } catch (err) {
            result = {
              logs: [],
              plot: null,
              table: null,
              env: envForLanguage(stateRef.current.envByLanguage, kidLang),
              error: err instanceof Error ? err.message : String(err),
            }
          }
          // Select the producing/failing child so Plot/Data/Console match.
          setState((prev) => {
            const applied = applyRunToState(prev, {
              cellId: kid.id,
              cellName: kid.name,
              code: kid.code,
              result,
              language: kidLang,
            })
            return {
              ...applied,
              activeCellId: kid.id,
              cells: expandAncestors(applied.cells, kid.id),
            }
          })
          if (result.error || result.cancelled) break
        }
      } finally {
        // Skipped siblings stay `running` after an early break — clear them.
        setState((prev) => ({
          ...prev,
          cells: prev.cells.map((item) => {
            if (item.id === id) {
              return { ...item, status: 'idle' as const, error: undefined }
            }
            if (item.parentId === id && item.status === 'running') {
              return { ...item, status: 'idle' as const, error: undefined }
            }
            return item
          }),
        }))
        runLock.current = false
      }
      return
    }

    runLock.current = true
    cancelRequested.current = false
    runToken.current += 1
    setState((prev) => ({
      ...prev,
      cells: prev.cells.map((item) =>
        item.id === id ? { ...item, status: 'running', error: undefined } : item,
      ),
    }))

    try {
      let result: RunArtifacts
      const cellLang = resolveCellLanguage(cell, snapshot.language)
      if (isProcessLanguage(cellLang)) {
        result = await evalOnKernel(cell.code, id, cellLang)
      } else {
        result = runCellCode(cell.code, sharedRef.current, { cellId: id })
      }

      setState((prev) =>
        applyRunToState(prev, {
          cellId: id,
          cellName: cell.name,
          code: cell.code,
          result,
          language: cellLang,
        }),
      )
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      const cellLang = resolveCellLanguage(cell, snapshot.language)
      const result: RunArtifacts = {
        logs: [],
        plot: null,
        table: null,
        env: envForLanguage(snapshot.envByLanguage, cellLang),
        error: message,
      }
      setState((prev) =>
        applyRunToState(prev, {
          cellId: id,
          cellName: cell.name,
          code: cell.code,
          result,
          language: cellLang,
        }),
      )
    } finally {
      runLock.current = false
    }
  }, [])

  const runAll = useCallback(async () => {
    if (runLock.current) return
    runLock.current = true
    cancelRequested.current = false
    runToken.current += 1
    const snapshot = stateRef.current
    const cells = codeCellsInOrder(snapshot.cells)
    const priorHistory = snapshot.history
    const cellLangs = cells.map((cell) => resolveCellLanguage(cell, snapshot.language))
    const allProcess = cellLangs.every((lang) => isProcessLanguage(lang))

    setState((prev) => ({
      ...prev,
      cells: prev.cells.map((cell) =>
        isGroupCell(cell)
          ? cell
          : { ...cell, status: 'running' as const, error: undefined },
      ),
    }))

    try {
      if (allProcess) {
        const { results, stopped, cancelled } = await runAllOnKernel(
          cells.map((cell, index) => ({
            id: cell.id,
            code: cell.code,
            language: cellLangs[index] as 'r' | 'python' | 'julia',
          })),
        )

        setState((prev) => {
          let historyCursor = [...priorHistory]
          let plots = [...prev.plots]
          let tables = [...prev.tables]
          let consoleEntries = [...prev.consoleEntries]
          const consoleExtra: string[] = []
          const statusById = new Map<
            string,
            { status: Cell['status']; error?: string; env: RunArtifacts['env'] }
          >()
          let lastConsoleId: string | null = null
          let lastHistoryId: string | null = null

          results.forEach((result, index) => {
            const cell = cells[index]
            if (!cell) return
            if (result.cancelled) {
              const cancelledRun = buildCancelledConsole({
                cellId: cell.id,
                cellName: cell.name,
                code: cell.code,
                result,
                previousConsole: latestPanelItemForCell(consoleEntries, cell.id) ?? null,
              })
              consoleEntries = mergePanelAfterRun(
                consoleEntries,
                cancelledRun.entry,
                cancelledRun.reused,
              )
              lastConsoleId = cancelledRun.entry.id
              statusById.set(cell.id, { status: 'idle', env: result.env })
              consoleExtra.push(`▸ ${cell.name}`, ...cancelledRun.lines)
              return
            }
            const previousEntry = [...historyCursor]
              .reverse()
              .find((entry) => entry.cellId === cell.id)
            const packaged = packageRunOutputs({
              cellId: cell.id,
              cellName: cell.name,
              code: cell.code,
              previousEntry: previousEntry ?? null,
              previousPlot: latestPanelItemForCell(plots, cell.id) ?? null,
              previousTable: latestPanelItemForCell(tables, cell.id) ?? null,
              previousConsole: latestPanelItemForCell(consoleEntries, cell.id) ?? null,
              result,
              language: cellLangs[index],
            })
            historyCursor = mergeHistoryAfterRun(
              historyCursor,
              packaged.historyEntry,
              packaged.historyReused,
            )
            plots = mergePanelAfterRun(plots, packaged.plot, packaged.plotReused)
            tables = mergePanelAfterRun(tables, packaged.table, packaged.tableReused)
            consoleEntries = mergePanelAfterRun(
              consoleEntries,
              packaged.consoleEntry,
              packaged.consoleReused,
            )
            lastConsoleId = packaged.consoleEntry.id
            lastHistoryId = packaged.historyEntry.id
            statusById.set(cell.id, {
              status: packaged.historyEntry.error ? 'error' : 'ok',
              error: packaged.historyEntry.error,
              env: result.env,
            })
            consoleExtra.push(`▸ ${cell.name}`, packaged.consoleEntry.text)
          })

          if (cancelled && !results.some((result) => result.cancelled)) {
            // Cancel landed between cells — no kernel eval carried the notice.
            consoleExtra.push(...cancelledBetweenCellsLines(false))
          }

          const last = results[results.length - 1]
          let activePanel = prev.activePanel
          let sidePanelOpen = prev.sidePanelOpen
          if (last?.plot) {
            activePanel = 'plot'
            sidePanelOpen = true
          } else if (last?.table) {
            activePanel = 'data'
            sidePanelOpen = true
          } else if (last?.error || cancelled) {
            activePanel = 'console'
            sidePanelOpen = true
          }

          const lastCellId = cells[results.length - 1]?.id
          const lastCellPlots = lastCellId
            ? plots.filter((plot) => plot.cellId === lastCellId)
            : []
          const lastCellTables = lastCellId
            ? tables.filter((table) => table.cellId === lastCellId)
            : []
          const lastCellConsole = lastCellId
            ? consoleEntries.filter((entry) => entry.cellId === lastCellId)
            : []

          const lastHistoryIndex = lastHistoryId
            ? historyCursor.findIndex((entry) => entry.id === lastHistoryId)
            : historyCursor.length - 1

          const envUpdates = results.flatMap((result, index) => {
            const cell = cells[index]
            if (!cell) return []
            return [{ language: cellLangs[index] ?? snapshot.language, env: result.env }]
          })
          const lastLang =
            cellLangs[results.length - 1] ??
            (cells[results.length - 1]
              ? resolveCellLanguage(cells[results.length - 1], snapshot.language)
              : snapshot.language)
          const envState = withLanguageEnvBatch(prev.envByLanguage, envUpdates, lastLang)

          return {
            ...prev,
            env: envState.env,
            envByLanguage: envState.envByLanguage,
            plots,
            tables,
            consoleEntries,
            activePlotId: lastCellPlots[lastCellPlots.length - 1]?.id ?? null,
            activeTableId: lastCellTables[lastCellTables.length - 1]?.id ?? null,
            activeConsoleId: lastCellConsole[lastCellConsole.length - 1]?.id ?? lastConsoleId,
            history: historyCursor,
            historyIndex:
              lastHistoryIndex >= 0 ? lastHistoryIndex : historyCursor.length - 1,
            consoleLines: [
              ...prev.consoleLines,
              cancelled
                ? 'Kernel reset. Running all cells in order (cancelled)…'
                : stopped
                  ? 'Kernel reset. Running all cells in order (stopped on error)…'
                  : 'Kernel reset. Running all cells in order…',
              ...consoleExtra,
            ].slice(-200),
            activePanel,
            sidePanelOpen,
            cells: prev.cells.map((cell) => {
              const batch = statusById.get(cell.id)
              if (!batch) {
                return { ...cell, status: 'idle', error: undefined }
              }
              const result = results[cells.findIndex((item) => item.id === cell.id)]
              const chunk = result
                ? result.cancelled
                  ? cancelledConsoleLines(result)
                  : result.logs.length
                    ? result.logs
                    : [result.error ? `Error: ${result.error}` : '(no output)']
                : []
              return {
                ...cell,
                status: batch.status,
                error: batch.error,
                lastRunAt: Date.now(),
                consoleLines: [...(cell.consoleLines ?? []), ...chunk].slice(-200),
              }
            }),
          }
        })
      } else {
        sharedRef.current = createSharedBag()
        const shared = sharedRef.current

        type Batch = {
          cellId: string
          language: KernelLanguage
          status: Cell['status']
          error?: string
          /** Null for a cancelled cell — no new code-history entry. */
          historyEntry: HistoryEntry | null
          historyReused: boolean
          plot: ReturnType<typeof packageRunOutputs>['plot']
          plotReused: boolean
          table: ReturnType<typeof packageRunOutputs>['table']
          tableReused: boolean
          consoleEntry: ReturnType<typeof packageRunOutputs>['consoleEntry']
          consoleReused: boolean
          env: RunArtifacts['env']
          logs: string[]
          cancelled?: boolean
        }

        const batches: Batch[] = []
        let historyCursor = [...priorHistory]
        let plotCursor = [...stateRef.current.plots]
        let tableCursor = [...stateRef.current.tables]
        let consoleCursor = [...stateRef.current.consoleEntries]
        let stopped = false
        let cancelledBetween = false

        for (let index = 0; index < cells.length; index += 1) {
          if (cancelRequested.current) {
            cancelledBetween = true
            stopped = true
            break
          }
          const cell = cells[index]
          const cellLang = cellLangs[index] ?? snapshot.language
          const previousEntry = [...historyCursor]
            .reverse()
            .find((entry) => entry.cellId === cell.id)
          let result: RunArtifacts
          try {
            if (isProcessLanguage(cellLang)) {
              result = await evalOnKernel(cell.code, cell.id, cellLang)
            } else {
              result = runCellCode(cell.code, shared, { cellId: cell.id })
            }
          } catch (err) {
            result = {
              logs: [],
              plot: null,
              table: null,
              env: envForLanguage(stateRef.current.envByLanguage, cellLang),
              error: err instanceof Error ? err.message : String(err),
            }
          }
          if (result.cancelled) {
            const cancelledRun = buildCancelledConsole({
              cellId: cell.id,
              cellName: cell.name,
              code: cell.code,
              result,
              previousConsole: latestPanelItemForCell(consoleCursor, cell.id) ?? null,
            })
            consoleCursor = mergePanelAfterRun(
              consoleCursor,
              cancelledRun.entry,
              cancelledRun.reused,
            )
            batches.push({
              cellId: cell.id,
              language: cellLang,
              status: 'idle',
              historyEntry: null,
              historyReused: false,
              plot: null,
              plotReused: false,
              table: null,
              tableReused: false,
              consoleEntry: cancelledRun.entry,
              consoleReused: cancelledRun.reused,
              env: result.env,
              logs: cancelledRun.lines,
              cancelled: true,
            })
            stopped = true
            break
          }
          const packaged = packageRunOutputs({
            cellId: cell.id,
            cellName: cell.name,
            code: cell.code,
            previousEntry: previousEntry ?? null,
            previousPlot: latestPanelItemForCell(plotCursor, cell.id) ?? null,
            previousTable: latestPanelItemForCell(tableCursor, cell.id) ?? null,
            previousConsole: latestPanelItemForCell(consoleCursor, cell.id) ?? null,
            result,
            language: cellLang,
          })
          historyCursor = mergeHistoryAfterRun(
            historyCursor,
            packaged.historyEntry,
            packaged.historyReused,
          )
          plotCursor = mergePanelAfterRun(plotCursor, packaged.plot, packaged.plotReused)
          tableCursor = mergePanelAfterRun(tableCursor, packaged.table, packaged.tableReused)
          consoleCursor = mergePanelAfterRun(
            consoleCursor,
            packaged.consoleEntry,
            packaged.consoleReused,
          )
          batches.push({
            cellId: cell.id,
            language: cellLang,
            status: packaged.historyEntry.error ? 'error' : 'ok',
            error: packaged.historyEntry.error,
            historyEntry: packaged.historyEntry,
            historyReused: packaged.historyReused,
            plot: packaged.plot,
            plotReused: packaged.plotReused,
            table: packaged.table,
            tableReused: packaged.tableReused,
            consoleEntry: packaged.consoleEntry,
            consoleReused: packaged.consoleReused,
            env: result.env,
            logs: result.logs,
          })
          if (packaged.historyEntry.error) {
            stopped = true
            break
          }
        }

        setState((prev) => {
          let history = [...prev.history]
          let plots = [...prev.plots]
          let tables = [...prev.tables]
          let consoleEntries = [...prev.consoleEntries]
          for (const batch of batches) {
            if (batch.historyEntry) {
              history = mergeHistoryAfterRun(
                history,
                batch.historyEntry,
                batch.historyReused,
              )
            }
            plots = mergePanelAfterRun(plots, batch.plot, batch.plotReused)
            tables = mergePanelAfterRun(tables, batch.table, batch.tableReused)
            consoleEntries = mergePanelAfterRun(
              consoleEntries,
              batch.consoleEntry,
              batch.consoleReused,
            )
          }
          const last = batches[batches.length - 1]
          let activePanel = prev.activePanel
          let sidePanelOpen = prev.sidePanelOpen
          if (last?.plot) {
            activePanel = 'plot'
            sidePanelOpen = true
          } else if (last?.table) {
            activePanel = 'data'
            sidePanelOpen = true
          } else if (last?.error || last?.cancelled || cancelledBetween) {
            activePanel = 'console'
            sidePanelOpen = true
          }

          const wasCancelled = cancelledBetween || batches.some((batch) => batch.cancelled)
          const consoleLines = [
            ...prev.consoleLines,
            wasCancelled
              ? 'Kernel reset. Running all cells in order (cancelled)…'
              : stopped
                ? 'Kernel reset. Running all cells in order (stopped on error)…'
                : 'Kernel reset. Running all cells in order…',
            ...batches.flatMap((batch) => {
              const cell = prev.cells.find((item) => item.id === batch.cellId)
              return [`▸ ${cell?.name ?? batch.cellId}`, batch.consoleEntry.text]
            }),
            ...(cancelledBetween ? cancelledBetweenCellsLines(false) : []),
          ].slice(-200)

          const statusById = new Map(batches.map((batch) => [batch.cellId, batch]))

          const lastCellId = last?.cellId
          const lastCellPlots = lastCellId
            ? plots.filter((plot) => plot.cellId === lastCellId)
            : []
          const lastCellTables = lastCellId
            ? tables.filter((table) => table.cellId === lastCellId)
            : []
          const lastCellConsole = lastCellId
            ? consoleEntries.filter((entry) => entry.cellId === lastCellId)
            : []

          const lastHistoryId = last?.historyEntry?.id
          const lastHistoryIndex = lastHistoryId
            ? history.findIndex((entry) => entry.id === lastHistoryId)
            : history.length - 1

          const envState = withLanguageEnvBatch(
            prev.envByLanguage,
            batches.map((batch) => ({ language: batch.language, env: batch.env })),
            last?.language ?? snapshot.language,
          )

          return {
            ...prev,
            env: envState.env,
            envByLanguage: envState.envByLanguage,
            plots,
            tables,
            consoleEntries,
            activePlotId: lastCellPlots[lastCellPlots.length - 1]?.id ?? null,
            activeTableId: lastCellTables[lastCellTables.length - 1]?.id ?? null,
            activeConsoleId: lastCellConsole[lastCellConsole.length - 1]?.id ?? null,
            history,
            historyIndex: lastHistoryIndex >= 0 ? lastHistoryIndex : history.length - 1,
            consoleLines,
            activePanel,
            sidePanelOpen,
            cells: prev.cells.map((cell) => {
              const batch = statusById.get(cell.id)
              if (!batch) {
                return { ...cell, status: 'idle', error: undefined }
              }
              const chunk = batch.logs.length
                ? batch.logs
                : [batch.error ? `Error: ${batch.error}` : '(no output)']
              return {
                ...cell,
                status: batch.status,
                error: batch.error,
                lastRunAt: Date.now(),
                consoleLines: [...(cell.consoleLines ?? []), ...chunk].slice(-200),
              }
            }),
          }
        })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setState((prev) => ({
        ...prev,
        cells: prev.cells.map((cell) => ({
          ...cell,
          status: 'error',
          error: message,
        })),
        consoleLines: [...prev.consoleLines, `Error: ${message}`].slice(-200),
        activePanel: 'console',
        sidePanelOpen: true,
      }))
    } finally {
      runLock.current = false
    }
  }, [])

  /**
   * Stop the running cell / run-all. Process kernels are interrupted on the host
   * (SIGINT, else kill + respawn); multi-cell runs also stop before the next cell.
   * Retries briefly when Stop beats the eval request to the host.
   */
  const cancelRun = useCallback(async () => {
    if (!runLock.current) return
    cancelRequested.current = true
    const token = runToken.current
    for (const delay of [0, ...CANCEL_RETRY_DELAYS_MS]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      if (!runLock.current || runToken.current !== token) return
      try {
        const outcome = await interruptKernel()
        if (outcome.interrupted) return
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setState((prev) => ({
          ...prev,
          consoleLines: [...prev.consoleLines, `Cancel failed: ${message}`].slice(-200),
        }))
        return
      }
    }
  }, [])

  const resetKernel = useCallback(async () => {
    sharedRef.current = createSharedBag()
    if (isProcessLanguage(stateRef.current.language)) {
      try {
        await resetProcessKernel()
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setState((prev) => ({
          ...prev,
          consoleLines: [
            ...prev.consoleLines,
            `${languageLabel(stateRef.current.language)} reset failed: ${message}`,
          ].slice(-200),
        }))
      }
    }
    setState((prev) => ({
      ...prev,
      env: [],
      envByLanguage: emptyEnvByLanguage(),
      plots: [],
      tables: [],
      consoleEntries: [],
      activePlotId: null,
      activeTableId: null,
      activeConsoleId: null,
      consoleLines: ['Kernel cleared.'],
      cells: prev.cells.map((cell) => ({
        ...cell,
        status: 'idle',
        error: undefined,
        consoleLines: [],
      })),
    }))
  }, [])

  /** Browse code history — restores the cell source for that run. */
  const setHistoryIndex = useCallback((index: number) => {
    setState((prev) => {
      if (index < 0 || index >= prev.history.length) return prev
      const entry = prev.history[index]
      const cellExists = prev.cells.some((cell) => cell.id === entry.cellId)
      if (!cellExists) {
        return {
          ...prev,
          historyIndex: index,
          historyCodeDiff: null,
          consoleLines: [
            ...prev.consoleLines,
            `warn: cannot restore — cell "${entry.cellName}" no longer exists`,
          ].slice(-200),
        }
      }
      const before = prev.cells.find((cell) => cell.id === entry.cellId)?.code ?? ''
      const restored = restoreCellCode(prev.cells, entry.cellId, entry.code)
      return {
        ...prev,
        historyIndex: index,
        activeCellId: entry.cellId,
        cells: expandAncestors(restored, entry.cellId),
        historyCodeDiff: historyCodeDiffFromRestore(entry.cellId, before, entry.code),
      }
    })
  }, [])

  const restoreHistoryCode = useCallback(() => {
    setState((prev) => {
      const entry = prev.history[prev.historyIndex]
      if (!entry) return prev
      const cellExists = prev.cells.some((cell) => cell.id === entry.cellId)
      if (!cellExists) {
        return {
          ...prev,
          historyCodeDiff: null,
          consoleLines: [
            ...prev.consoleLines,
            `warn: cannot restore — cell "${entry.cellName}" no longer exists`,
          ].slice(-200),
        }
      }
      const before = prev.cells.find((cell) => cell.id === entry.cellId)?.code ?? ''
      const restored = restoreCellCode(prev.cells, entry.cellId, entry.code)
      return {
        ...prev,
        cells: expandAncestors(restored, entry.cellId),
        activeCellId: entry.cellId,
        historyCodeDiff: historyCodeDiffFromRestore(entry.cellId, before, entry.code),
      }
    })
  }, [])

  /**
   * Revert code history to an entry: restore that source and delete every newer
   * history entry for the cell (plus linked plot/console/data priors).
   */
  const revertCodeHistory = useCallback((entryId: string) => {
    setState((prev) => {
      const next = applyCodeHistoryRevert(prev, entryId)
      if (!next) {
        return {
          ...prev,
          consoleLines: [
            ...prev.consoleLines,
            'warn: cannot revert — history entry missing or cell deleted',
          ].slice(-200),
        }
      }
      const before = prev.cells.find((cell) => cell.id === next.activeCellId)?.code ?? ''
      const after = next.cells.find((cell) => cell.id === next.activeCellId)?.code ?? before
      const dropped =
        prev.history.filter((e) => e.cellId === next.activeCellId).length -
        next.history.filter((e) => e.cellId === next.activeCellId).length
      return {
        ...prev,
        ...next,
        cells: expandAncestors(next.cells, next.activeCellId),
        historyCodeDiff: historyCodeDiffFromRestore(next.activeCellId, before, after),
        consoleLines: [
          ...prev.consoleLines,
          dropped > 0
            ? `Reverted code history — removed ${dropped} newer version${dropped === 1 ? '' : 's'}.`
            : 'Reverted code history (already at this version).',
        ].slice(-200),
      }
    })
  }, [])

  /** Browse prior plots — restores the cell source that produced the plot. */
  const setActivePlotId = useCallback((plotId: string) => {
    setState((prev) => {
      const plot = prev.plots.find((item) => item.id === plotId)
      if (!plot) return prev
      const source = sourceCodeForPlot(plot, prev.history)
      const before = prev.cells.find((cell) => cell.id === plot.cellId)?.code ?? ''
      const historyIndex = plot.historyId
        ? prev.history.findIndex((entry) => entry.id === plot.historyId)
        : prev.history.findIndex((entry) => entry.plotId === plot.id)
      const restored = source ? restoreCellCode(prev.cells, plot.cellId, source) : prev.cells
      return {
        ...prev,
        activePlotId: plotId,
        activeCellId: plot.cellId,
        cells: expandAncestors(restored, plot.cellId),
        historyIndex: historyIndex >= 0 ? historyIndex : prev.historyIndex,
        historyCodeDiff: historyCodeDiffFromRestore(plot.cellId, before, source),
      }
    })
  }, [])

  /** Browse prior tables — restores the cell source that produced the table. */
  const setActiveTableId = useCallback((tableId: string) => {
    setState((prev) => {
      const table = prev.tables.find((item) => item.id === tableId)
      if (!table) return prev
      const source = sourceCodeForTable(table, prev.history)
      const before = prev.cells.find((cell) => cell.id === table.cellId)?.code ?? ''
      const historyIndex = table.historyId
        ? prev.history.findIndex((entry) => entry.id === table.historyId)
        : prev.history.findIndex((entry) => entry.dataId === table.id)
      const restored = source ? restoreCellCode(prev.cells, table.cellId, source) : prev.cells
      return {
        ...prev,
        activeTableId: tableId,
        activeCellId: table.cellId,
        cells: expandAncestors(restored, table.cellId),
        historyIndex: historyIndex >= 0 ? historyIndex : prev.historyIndex,
        historyCodeDiff: historyCodeDiffFromRestore(table.cellId, before, source),
      }
    })
  }, [])

  /** Browse prior console runs — restores the cell source for that run. */
  const setActiveConsoleId = useCallback((consoleId: string) => {
    setState((prev) => {
      const entry = prev.consoleEntries.find((item) => item.id === consoleId)
      if (!entry) return prev
      const source = sourceCodeForConsole(entry, prev.history)
      const before = prev.cells.find((cell) => cell.id === entry.cellId)?.code ?? ''
      const historyIndex = entry.historyId
        ? prev.history.findIndex((item) => item.id === entry.historyId)
        : -1
      const restored = source ? restoreCellCode(prev.cells, entry.cellId, source) : prev.cells
      return {
        ...prev,
        activeConsoleId: consoleId,
        activeCellId: entry.cellId,
        cells: expandAncestors(restored, entry.cellId),
        historyIndex: historyIndex >= 0 ? historyIndex : prev.historyIndex,
        historyCodeDiff: historyCodeDiffFromRestore(entry.cellId, before, source),
      }
    })
  }, [])

  /** Revert plot prior: restore code and drop newer plots for this cell. */
  const revertPlotHistory = useCallback((plotId: string) => {
    setState((prev) => {
      const plot = prev.plots.find((item) => item.id === plotId)
      if (!plot) return prev
      const source = sourceCodeForPlot(plot, prev.history)
      const before = prev.cells.find((cell) => cell.id === plot.cellId)?.code ?? ''
      const result = applyTypedHistoryRevert({
        items: prev.plots,
        keepId: plotId,
        cellId: plot.cellId,
        sourceCode: source,
        cells: prev.cells,
        history: prev.history,
        historyId: plot.historyId,
      })
      if (!result) return prev
      const dropped =
        prev.plots.filter((p) => p.cellId === plot.cellId).length -
        result.items.filter((p) => p.cellId === plot.cellId).length
      return {
        ...prev,
        plots: result.items,
        cells: expandAncestors(result.cells, result.activeCellId),
        activePlotId: result.activeId,
        activeCellId: result.activeCellId,
        historyIndex:
          result.historyIndex >= 0 ? result.historyIndex : prev.historyIndex,
        historyCodeDiff: historyCodeDiffFromRestore(plot.cellId, before, source),
        consoleLines: [
          ...prev.consoleLines,
          dropped > 0
            ? `Reverted plot history — removed ${dropped} newer plot${dropped === 1 ? '' : 's'}.`
            : 'Reverted plot (already at this version).',
        ].slice(-200),
      }
    })
  }, [])

  /** Revert data prior: restore code and drop newer tables for this cell. */
  const revertTableHistory = useCallback((tableId: string) => {
    setState((prev) => {
      const table = prev.tables.find((item) => item.id === tableId)
      if (!table) return prev
      const source = sourceCodeForTable(table, prev.history)
      const before = prev.cells.find((cell) => cell.id === table.cellId)?.code ?? ''
      const result = applyTypedHistoryRevert({
        items: prev.tables,
        keepId: tableId,
        cellId: table.cellId,
        sourceCode: source,
        cells: prev.cells,
        history: prev.history,
        historyId: table.historyId,
      })
      if (!result) return prev
      const dropped =
        prev.tables.filter((t) => t.cellId === table.cellId).length -
        result.items.filter((t) => t.cellId === table.cellId).length
      return {
        ...prev,
        tables: result.items,
        cells: expandAncestors(result.cells, result.activeCellId),
        activeTableId: result.activeId,
        activeCellId: result.activeCellId,
        historyIndex:
          result.historyIndex >= 0 ? result.historyIndex : prev.historyIndex,
        historyCodeDiff: historyCodeDiffFromRestore(table.cellId, before, source),
        consoleLines: [
          ...prev.consoleLines,
          dropped > 0
            ? `Reverted data history — removed ${dropped} newer table${dropped === 1 ? '' : 's'}.`
            : 'Reverted data (already at this version).',
        ].slice(-200),
      }
    })
  }, [])

  /** Revert console prior: restore code and drop newer runs for this cell. */
  const revertConsoleHistory = useCallback((consoleId: string) => {
    setState((prev) => {
      const entry = prev.consoleEntries.find((item) => item.id === consoleId)
      if (!entry) return prev
      const source = sourceCodeForConsole(entry, prev.history)
      const before = prev.cells.find((cell) => cell.id === entry.cellId)?.code ?? ''
      const result = applyTypedHistoryRevert({
        items: prev.consoleEntries,
        keepId: consoleId,
        cellId: entry.cellId,
        sourceCode: source,
        cells: prev.cells,
        history: prev.history,
        historyId: entry.historyId,
      })
      if (!result) return prev
      const dropped =
        prev.consoleEntries.filter((c) => c.cellId === entry.cellId).length -
        result.items.filter((c) => c.cellId === entry.cellId).length
      return {
        ...prev,
        consoleEntries: result.items,
        cells: expandAncestors(result.cells, result.activeCellId),
        activeConsoleId: result.activeId,
        activeCellId: result.activeCellId,
        historyIndex:
          result.historyIndex >= 0 ? result.historyIndex : prev.historyIndex,
        historyCodeDiff: historyCodeDiffFromRestore(entry.cellId, before, source),
        consoleLines: [
          ...prev.consoleLines,
          dropped > 0
            ? `Reverted console history — removed ${dropped} newer run${dropped === 1 ? '' : 's'}.`
            : 'Reverted console (already at this version).',
        ].slice(-200),
      }
    })
  }, [])

  const exportScript = useCallback(() => scriptText, [scriptText])

  const importScript = useCallback((text: string) => {
    sharedRef.current = createSharedBag()
    const cells = scriptToCells(text)
    // `# %%` is shared by R / Python / Julia — keep current process kernel when set.
    const language: KernelLanguage = /^\s*#\s*%%/m.test(text)
      ? stateRef.current.language === 'python' || stateRef.current.language === 'julia'
        ? stateRef.current.language
        : 'r'
      : /^\s*\/\/\s*%%/m.test(text)
        ? 'javascript'
        : stateRef.current.language
    setState((prev) => ({
      ...prev,
      language,
      cells,
      activeCellId: cells[0].id,
      scriptPath: defaultScriptPath(language),
      history: [],
      historyIndex: -1,
      plots: [],
      tables: [],
      consoleEntries: [],
      env: [],
      envByLanguage: emptyEnvByLanguage(),
      activePlotId: null,
      activeTableId: null,
      activeConsoleId: null,
      consoleLines: [
        `Imported script with ${
          language === 'javascript' ? '// %%' : '# %%'
        } cell markers.`,
      ],
      activePanel: 'cells',
      sidePanelOpen: false,
      flowMermaid: null,
      historyCodeDiff: null,
      meta: { ...prev.meta, updatedAt: Date.now() },
    }))
  }, [])

  const setRscriptPath = useCallback(async (rscriptPath: string | null) => {
    const saved = saveSettings({ rscriptPath })
    try {
      const status = await configureKernel({
        language: processLanguageOrDefault(stateRef.current.language),
        rscriptPath: saved.rscriptPath,
        pythonPath: saved.pythonPath,
        juliaPath: saved.juliaPath,
      })
      setState((prev) => ({
        ...prev,
        kernelStatus: kernelStatusFromHost(status, {
          rscriptOverride: saved.rscriptPath,
          pythonOverride: saved.pythonPath,
          juliaOverride: saved.juliaPath,
        }),
        consoleLines: [
          ...prev.consoleLines,
          saved.rscriptPath
            ? status.available || prev.language !== 'r'
              ? `R path set to ${status.rscriptPath ?? saved.rscriptPath}.`
              : `R path set to ${saved.rscriptPath}, but kernel failed: ${status.message ?? status.error ?? 'unknown'}.`
            : status.available || prev.language !== 'r'
              ? `R path cleared — using ${status.rscriptPath ?? 'auto-discovery'}.`
              : `R path cleared — ${status.message ?? status.error ?? 'R still unavailable'}.`,
        ].slice(-200),
      }))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setState((prev) => ({
        ...prev,
        kernelStatus: {
          ...prev.kernelStatus,
          available: prev.language === 'r' ? false : prev.kernelStatus.available,
          message: prev.language === 'r' ? message : prev.kernelStatus.message,
          rscriptOverride: saved.rscriptPath,
        },
        consoleLines: [...prev.consoleLines, `Could not apply R path: ${message}`].slice(-200),
      }))
    }
  }, [])

  const setPythonPath = useCallback(async (pythonPath: string | null) => {
    const saved = saveSettings({ pythonPath })
    try {
      const status = await configureKernel({
        language: processLanguageOrDefault(stateRef.current.language),
        rscriptPath: saved.rscriptPath,
        pythonPath: saved.pythonPath,
        juliaPath: saved.juliaPath,
      })
      setState((prev) => ({
        ...prev,
        kernelStatus: kernelStatusFromHost(status, {
          rscriptOverride: saved.rscriptPath,
          pythonOverride: saved.pythonPath,
          juliaOverride: saved.juliaPath,
        }),
        consoleLines: [
          ...prev.consoleLines,
          saved.pythonPath
            ? status.available || prev.language !== 'python'
              ? `Python path set to ${status.pythonPath ?? saved.pythonPath}.`
              : `Python path set to ${saved.pythonPath}, but kernel failed: ${status.message ?? status.error ?? 'unknown'}.`
            : status.available || prev.language !== 'python'
              ? `Python path cleared — using ${status.pythonPath ?? 'auto-discovery'}.`
              : `Python path cleared — ${status.message ?? status.error ?? 'Python still unavailable'}.`,
        ].slice(-200),
      }))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setState((prev) => ({
        ...prev,
        kernelStatus: {
          ...prev.kernelStatus,
          available: prev.language === 'python' ? false : prev.kernelStatus.available,
          message: prev.language === 'python' ? message : prev.kernelStatus.message,
          pythonOverride: saved.pythonPath,
        },
        consoleLines: [...prev.consoleLines, `Could not apply Python path: ${message}`].slice(
          -200,
        ),
      }))
    }
  }, [])

  const setJuliaPath = useCallback(async (juliaPath: string | null) => {
    const saved = saveSettings({ juliaPath })
    try {
      const status = await configureKernel({
        language: processLanguageOrDefault(stateRef.current.language),
        rscriptPath: saved.rscriptPath,
        pythonPath: saved.pythonPath,
        juliaPath: saved.juliaPath,
      })
      setState((prev) => ({
        ...prev,
        kernelStatus: kernelStatusFromHost(status, {
          rscriptOverride: saved.rscriptPath,
          pythonOverride: saved.pythonPath,
          juliaOverride: saved.juliaPath,
        }),
        consoleLines: [
          ...prev.consoleLines,
          saved.juliaPath
            ? status.available || prev.language !== 'julia'
              ? `Julia path set to ${status.juliaPath ?? saved.juliaPath}.`
              : `Julia path set to ${saved.juliaPath}, but kernel failed: ${status.message ?? status.error ?? 'unknown'}.`
            : status.available || prev.language !== 'julia'
              ? `Julia path cleared — using ${status.juliaPath ?? 'auto-discovery'}.`
              : `Julia path cleared — ${status.message ?? status.error ?? 'Julia still unavailable'}.`,
        ].slice(-200),
      }))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setState((prev) => ({
        ...prev,
        kernelStatus: {
          ...prev.kernelStatus,
          available: prev.language === 'julia' ? false : prev.kernelStatus.available,
          message: prev.language === 'julia' ? message : prev.kernelStatus.message,
          juliaOverride: saved.juliaPath,
        },
        consoleLines: [...prev.consoleLines, `Could not apply Julia path: ${message}`].slice(
          -200,
        ),
      }))
    }
  }, [])

  const setHelperDock = useCallback((helperDock: HelperDock) => {
    const saved = saveSettings({ helperDock })
    setState((prev) => ({ ...prev, helperDock: saved.helperDock }))
  }, [])

  const setRLintEnabled = useCallback((rLintEnabled: boolean) => {
    const saved = saveSettings({ rLintEnabled })
    setState((prev) => ({ ...prev, rLintEnabled: saved.rLintEnabled }))
  }, [])

  const setTheme = useCallback((theme: AppTheme) => {
    const saved = saveSettings({ theme })
    applyTheme(saved.theme)
    setState((prev) => ({ ...prev, theme: saved.theme }))
  }, [])

  return {
    state,
    activeCell,
    scriptText,
    setPanel,
    toggleSidePanel,
    collapseSidePanel,
    selectCell,
    revealActiveCell,
    updateActiveCode,
    renameCell,
    updateExplanation,
    syncExplanationToCode,
    addExplanationComment,
    addCell,
    addGroup,
    toggleGroupCollapsed,
    deleteCell,
    moveCell,
    setLanguage,
    setCellLanguage,
    setRscriptPath,
    setPythonPath,
    setJuliaPath,
    setHelperDock,
    setRLintEnabled,
    setTheme,
    newProject,
    loadSampleProject,
    openProjectJson,
    openFolder,
    createFolderProject,
    saveFolderProject,
    refreshDiskFiles,
    reloadFolderProjectFromDisk,
    setFlowMermaid,
    setHideSidecar,
    setSaveOutputs,
    renameProject,
    renameProjectFile,
    addProjectFile,
    deleteProjectFile,
    selectProjectFile,
    runCell,
    runAll,
    cancelRun,
    isRunning: state.cells.some((cell) => cell.status === 'running'),
    resetKernel,
    setHistoryIndex,
    restoreHistoryCode,
    revertCodeHistory,
    clearHistoryCodeDiff,
    setActivePlotId,
    setActiveTableId,
    setActiveConsoleId,
    revertPlotHistory,
    revertTableHistory,
    revertConsoleHistory,
    exportScript,
    importScript,
  }
}

export type WorkspaceApi = ReturnType<typeof useWorkspace>
