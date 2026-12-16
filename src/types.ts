export type PanelId =
  | 'cells'
  | 'explain'
  | 'plot'
  | 'files'
  | 'env'
  | 'data'
  | 'structure'
  | 'ai'
  | 'console'
  | 'find'

export type KernelLanguage = 'r' | 'python' | 'julia' | 'javascript'

/** Where the ribbon helper cluster sits relative to the main editor. */
export type HelperDock = 'left' | 'right' | 'top' | 'bottom'

/** App UI theme — dark cello-wood (default) or bright/light counterpart. */
export type AppTheme = 'dark' | 'bright'

export type CellStatus = 'idle' | 'running' | 'ok' | 'error'

/**
 * `code` — runnable subcell (default / legacy).
 * `group` — major stage: summarizes children; holds no runnable source.
 */
export type CellKind = 'code' | 'group'

/** Feedback on a cell explanation — shaped for later AI audit loops. */
export interface ExplanationComment {
  id: string
  body: string
  createdAt: number
  /** `user` from humans; reserve `ai` (or other labels) for agent replies later. */
  author: 'user' | 'ai' | (string & {})
}

export interface Cell {
  id: string
  name: string
  code: string
  /** Container vs runnable; omit/`code` in older saves. */
  kind: CellKind
  /**
   * Parent group id for subcells; `null` for top-level stages and ungrouped code.
   * Groups always have `parentId: null`.
   */
  parentId: string | null
  /** Groups only: hide children in Cells panel / nav when true. */
  collapsed: boolean
  /**
   * Optional per-cell kernel. When omitted, the cell inherits the project
   * primary `WorkspaceState.language`. Process kernels hand off tables via
   * `.cello/bridge` (`cello.export` / `cello.load`), not shared memory.
   */
  language?: KernelLanguage
  status: CellStatus
  error?: string
  lastRunAt?: number
  /** Console stream for this cell only (panel shows selected cell). */
  consoleLines?: string[]
  /** Markdown purpose doc (focus auditing). Seeded with section template when empty. */
  explanation: string
  /**
   * Fingerprint of cell `code` last linked to the explanation (write / audit / re-sync).
   * When current code hashes differently, the explanation is stale.
   */
  explanationCodeHash?: string
  /** Comments / feedback on the explanation; persist with the workspace. */
  comments: ExplanationComment[]
}

/** Code-history entry: prior cell source / code runs (sidecar + restore links). */
export interface HistoryEntry {
  id: string
  cellId: string
  cellName: string
  code: string
  previousCode: string
  timestamp: number
  status: 'ok' | 'error'
  error?: string
  /** Linked outputs live in Plot / Console / Data panel histories. */
  outputText?: string
  plotId?: string
  dataId?: string
  consoleId?: string
}

/**
 * Ephemeral editor mark after a History dropdown restore/preview that changes
 * cell source — diff is vs the editor content at the moment of the pick.
 */
export interface HistoryCodeDiff {
  cellId: string
  before: string
  after: string
}

export type {
  PlotFacet,
  PlotGroup,
  PlotKind,
  PlotSeries,
  PlotThemeName,
} from '../shared/plotTypes'

import type {
  PlotFacet,
  PlotGroup,
  PlotKind,
  PlotSeries,
  PlotThemeName,
} from '../shared/plotTypes'

export interface PlotSpec {
  id: string
  cellId: string
  title: string
  kind: PlotKind
  /** Category labels (bar/line) or bin labels when pre-binned. */
  labels: string[]
  /** Primary numeric series (bar/line/hist/density). */
  values: number[]
  /** Scatter / continuous x. */
  x?: number[]
  /** Scatter / continuous y. */
  y?: number[]
  /** Multi-series overlays. */
  series?: PlotSeries[]
  /** Box / violin groups. */
  groups?: PlotGroup[]
  /** Heatmap grid (row-major). */
  matrix?: number[][]
  /** Heatmap column labels. */
  xLabels?: string[]
  /** Heatmap row labels. */
  yLabels?: string[]
  xLabel?: string
  yLabel?: string
  /** Palette override; defaults to cello-wood. */
  colors?: string[]
  theme?: PlotThemeName
  /** Show legend when multi-series / groups warrant it (default true when useful). */
  legend?: boolean
  /** Histogram bin count hint. */
  bins?: number
  /** Small-multiples facets. */
  facets?: PlotFacet[]
  /** data:image/png;base64,… for native R/Python graphics. */
  imageData?: string
  createdAt: number
  /** Cell source that produced this plot — restored when browsing Plot history. */
  sourceCode?: string
  historyId?: string
}

export interface DataTable {
  id: string
  cellId: string
  name: string
  columns: string[]
  rows: Record<string, string | number | boolean | null>[]
  createdAt: number
  /** Cell source that produced this table — restored when browsing Data history. */
  sourceCode?: string
  historyId?: string
}

/** Per-run console snapshot for the Console panel history dropdown. */
export interface ConsoleEntry {
  id: string
  cellId: string
  text: string
  timestamp: number
  status: 'ok' | 'error' | 'cancelled'
  sourceCode: string
  historyId?: string
}

/** Truncated inline preview payload for an Environment binding (from env snapshot). */
export type EnvDetail =
  | { form: 'scalar'; text: string }
  | { form: 'vector'; values: string[]; truncated: boolean; total: number }
  | {
      form: 'list'
      entries: { name: string; preview: string }[]
      truncated: boolean
      total: number
    }
  | {
      form: 'table'
      columns: string[]
      rows: Record<string, string | number | boolean | null>[]
      truncated: boolean
      totalRows: number
      totalCols: number
    }
  | { form: 'function'; text: string }
  | { form: 'summary'; text: string; tooLarge: boolean }

export interface EnvBinding {
  name: string
  kind: 'number' | 'string' | 'boolean' | 'array' | 'object' | 'function' | 'null' | 'undefined'
  preview: string
  /** Optional richer contents for the Environment inline preview pane. */
  detail?: EnvDetail
}

export interface ProjectFile {
  id: string
  name: string
  kind: 'file' | 'folder'
  children?: ProjectFile[]
}

export interface ProjectMeta {
  name: string
  createdAt: number
  updatedAt: number
}

export interface WorkspaceState {
  cells: Cell[]
  activeCellId: string
  activePanel: PanelId
  sidePanelOpen: boolean
  /** Ribbon helpers dock relative to the editor (app setting; default right). */
  helperDock: HelperDock
  /** Client-side R structural lint (app setting; default off). */
  rLintEnabled: boolean
  /** UI theme (app setting; default dark cello-wood). */
  theme: AppTheme
  language: KernelLanguage
  kernelStatus: {
    available: boolean
    version: string | null
    message: string | null
    rscriptPath?: string | null
    rscriptOverride?: string | null
    pythonPath?: string | null
    pythonOverride?: string | null
    juliaPath?: string | null
    juliaOverride?: string | null
  }
  history: HistoryEntry[]
  historyIndex: number
  plots: PlotSpec[]
  activePlotId: string | null
  tables: DataTable[]
  activeTableId: string | null
  consoleEntries: ConsoleEntry[]
  activeConsoleId: string | null
  /**
   * Env panel / completions bindings for the selected cell's kernel.
   * Derived from `envByLanguage` — do not treat as the only snapshot in
   * polyglot projects.
   */
  env: EnvBinding[]
  /**
   * Per-kernel Environment snapshots (R / Python / Julia / JS). Running a
   * Python cell must not clear the cached R bindings (and vice versa).
   */
  envByLanguage: Partial<Record<KernelLanguage, EnvBinding[]>>
  consoleLines: string[]
  /** Project file tree shown in the Files ribbon panel (virtual or disk listing). */
  files: ProjectFile[]
  /** Durable project metadata (name + timestamps) for `.cello` / `cello.json` save. */
  meta: ProjectMeta
  scriptPath: string
  /**
   * Absolute path of an opened folder project (structure B), or null for
   * in-memory / downloadable `.cello` projects.
   */
  projectRoot: string | null
  /** `disk` when Files panel lists a real folder; `virtual` for the legacy tree. */
  filesSource: 'virtual' | 'disk'
  /** Opt-in: persist run artifacts under `.cello/runs` when saving a folder project. */
  saveOutputs: boolean
  /** Hide `.cello/` in the Files panel (default true). */
  hideSidecar: boolean
  /**
   * Flow Mermaid custom lock (ephemeral graph → stored in `.cello/ui.json`).
   * `null` = auto-regenerate from cells; string = user-edited source until Reset.
   */
  flowMermaid: string | null
  /**
   * Ephemeral: after browsing/reverting a helper History entry that restores
   * cell source, mark what changed vs the editor content before the pick.
   * Not persisted to project / sidecar.
   */
  historyCodeDiff: HistoryCodeDiff | null
}
