import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { FlowGraphView } from '../FlowGraph'
import { PanelExpandButton, PanelExpandOverlay } from '../PanelExpandOverlay'
import {
  buildCellAssistSystemPrompt,
  agentWorkingLabel,
  completeAiAgentTurn,
  listAiKeyStatus,
  NO_EXPLAIN_COMMENTS_REPLY,
  NO_KEY_MESSAGE,
  resolveActiveAiProvider,
  type AiAgentProgress,
} from '../../lib/aiClient.ts'
import {
  buildAddressCommentsPrompt,
  collectExplainComments,
} from '../../lib/aiExplainComments.ts'
import { aiProviderDef } from '../../lib/aiProviders.ts'
import {
  detailFromPreview,
  detailIsTooLarge,
  resolveEnvPreviewName,
  toggleEnvPreview,
} from '../../lib/envPreview'
import { formatPanelTimestamp } from '../../lib/formatTimestamp'
import {
  artifactScopeIds,
  cellIndexLabel,
  groupStatus,
  groupSummary,
  isGroupCell,
  visibleCells,
} from '../../lib/cellGroups'
import { resolveEnvDisplayLanguage } from '../../lib/envByLanguage'
import { countDiscardedByTruncate } from '../../lib/panelRestore'
import { isExplanationStale } from '../../lib/explanation'
import { languageLabel } from '../../lib/script'
import { useOverflowFade } from '../../hooks/useOverflowFade'
import type { WorkspaceApi } from '../../hooks/useWorkspace'
import type { DataTable, EnvBinding, EnvDetail, PanelId, PlotSpec } from '../../types'
import { StructuredPlot } from '../plots/PlotCharts'
import { ExplainPanel } from './ExplainPanel'
import { FilesPanel } from './FilesPanel'
import { FindPanel, type CodeRevealRequest } from './FindPanel'
import { PanelHistorySelect } from './PanelHistorySelect'
import {
  agentGreetingText,
  agentHistoryPreview,
  appendAgentHistoryEntry,
  captureAgentProjectFiles,
  keepAgentHistoryEntries,
  keepAgentHistoryOnOpen,
  laterAgentHistoryCount,
  loadAgentHistory,
  projectFilesAreBlankUntitled,
  projectFilesHaveRunnableCode,
  recallAgentChatSession,
  recallAgentUiSession,
  rememberAgentChatSession,
  rememberAgentUiSession,
  restoreAgentProjectFiles,
  revertAgentHistory,
  saveAgentHistory,
  startNewAgentChat,
  visibleAgentTurn,
  type AgentHistoryEntry,
  type AgentLastTurn,
} from '../../lib/aiAgentChat.ts'
import { defaultAiProjectFs } from '../../lib/aiProjectFiles.ts'

/**
 * Ribbon order (2026-12-03):
 * Cells (primary nav) → Console / Data / Plot / Env (run + inspect loop) →
 * Find (cross-cell search; Cmd/Ctrl+F — mid ribbon, not lead) →
 * Flow / Explain / Files (structure & project) → Agent (assistive).
 */
const RIBBON_ITEMS: { id: PanelId; label: string; short: string }[] = [
  { id: 'cells', label: 'Cells', short: 'Ce' },
  { id: 'console', label: 'Console', short: 'Co' },
  { id: 'data', label: 'Data', short: 'Da' },
  { id: 'plot', label: 'Plot', short: 'Pl' },
  { id: 'env', label: 'Env', short: 'En' },
  { id: 'find', label: 'Find', short: 'Fd' },
  { id: 'structure', label: 'Flow', short: 'Fl' },
  { id: 'explain', label: 'Explain', short: 'Ex' },
  { id: 'files', label: 'Files', short: 'Fi' },
  { id: 'ai', label: 'Agent', short: 'Ag' },
]

interface SidePanelProps {
  api: WorkspaceApi
  onRevealCode?: (request: CodeRevealRequest) => void
}

export function SidePanel({ api, onRevealCode }: SidePanelProps) {
  const { state, activeCell, toggleSidePanel, collapseSidePanel } = api
  const open = state.sidePanelOpen
  const bodyRef = useRef<HTMLDivElement>(null)
  const explainStale = isExplanationStale(activeCell)
  const agent = useAgentHistory(api)
  const [addressCommentsTick, setAddressCommentsTick] = useState(0)

  const isFlow = open && state.activePanel === 'structure'
  const { moreBelow } = useOverflowFade(bodyRef)

  return (
    <aside
      className={`side-shell ${open ? 'is-open' : 'is-collapsed'}${isFlow ? ' is-flow' : ''}`}
      data-panel={open ? state.activePanel : undefined}
      aria-label={open ? `${state.activePanel} panel` : 'Panel ribbon'}
    >
      {/*
        DOM order: panel slot, then ribbon. CSS flex-direction (per data-dock)
        keeps the ribbon on the outer edge and the panel adjacent to the cell.
      */}
      <div
        className="side-panel-slot"
        aria-hidden={!open}
        inert={!open ? true : undefined}
      >
        <div className="side-panel">
          <PanelHeader
            panel={state.activePanel}
            onCollapse={collapseSidePanel}
            explainStale={explainStale}
          />
          <div
            className="side-panel-scroll"
            data-more-below={moreBelow ? 'true' : 'false'}
          >
            <div className="side-panel-scroll-main">
              <div
                ref={bodyRef}
                className={`side-panel-body${isFlow ? ' is-flow' : ''}`}
              >
                {state.activePanel === 'cells' && <CellsPanel api={api} />}
                {state.activePanel === 'explain' && (
                  <ExplainPanel
                    api={api}
                    onAddressComments={() => {
                      api.setPanel('ai')
                      setAddressCommentsTick((tick) => tick + 1)
                    }}
                  />
                )}
                {state.activePanel === 'plot' && <PlotPanel api={api} />}
                {state.activePanel === 'files' && <FilesPanel api={api} />}
                {state.activePanel === 'env' && <EnvPanel api={api} />}
                {state.activePanel === 'data' && <DataPanel api={api} />}
                {state.activePanel === 'structure' && <StructurePanel api={api} />}
                {state.activePanel === 'console' && <ConsolePanel api={api} />}
                {state.activePanel === 'find' && (
                  <FindPanel api={api} onRevealCode={onRevealCode} />
                )}
                <div hidden={state.activePanel !== 'ai'}>
                  <AiPanel api={api} agent={agent} addressCommentsTick={addressCommentsTick} />
                </div>
              </div>
              <div className="side-panel-fade" aria-hidden="true" />
            </div>
            {state.activePanel === 'cells' && <CodeHistoryBar api={api} />}
            {state.activePanel === 'plot' && <PlotHistoryBar api={api} />}
            {state.activePanel === 'data' && <DataHistoryBar api={api} />}
            {state.activePanel === 'console' && <ConsoleHistoryBar api={api} />}
            {state.activePanel === 'ai' && <AgentHistoryBar agent={agent} />}
          </div>
        </div>
      </div>

      <nav className="side-ribbon" aria-label="Panel options">
        {RIBBON_ITEMS.map((item) => {
          const active = open && state.activePanel === item.id
          const isPrimary = item.id === 'cells'
          const showStale = item.id === 'explain' && explainStale
          return (
            <button
              key={item.id}
              type="button"
              className={`ribbon-item ${active ? 'is-active' : ''} ${isPrimary ? 'is-primary' : ''}${showStale ? ' has-stale' : ''}`}
              aria-pressed={active}
              title={
                showStale
                  ? 'Explain — docs may be out of date'
                  : isPrimary
                    ? `${item.label} — start here`
                    : item.label
              }
              onClick={() => toggleSidePanel(item.id)}
            >
              <span className="ribbon-short">{item.short}</span>
              <span className="ribbon-label">{item.label}</span>
              {showStale ? <span className="ribbon-stale-dot" aria-hidden="true" /> : null}
            </button>
          )
        })}
      </nav>
    </aside>
  )
}

function PanelHeader({
  panel,
  onCollapse,
  explainStale,
}: {
  panel: PanelId
  onCollapse: () => void
  explainStale: boolean
}) {
  const titles: Record<PanelId, { title: string; blurb: string }> = {
    cells: {
      title: 'Cells',
      blurb: 'Order determines script flow — code history at the bottom.',
    },
    explain: {
      title: 'Explain',
      blurb: explainStale
        ? 'Purpose doc for this cell — code changed since last update.'
        : 'Purpose doc for this cell.',
    },
    plot: { title: 'Plot', blurb: 'Output for the selected cell — history at the bottom.' },
    files: { title: 'Files', blurb: 'Project tree.' },
    env: { title: 'Environment', blurb: 'Bindings in the selected cell’s kernel.' },
    data: { title: 'Data', blurb: 'Output for the selected cell — history at the bottom.' },
    structure: { title: 'Script flow', blurb: 'Mermaid graph of how cells connect — Edit to customize.' },
    console: { title: 'Console', blurb: 'Output for the selected cell — history at the bottom.' },
    find: { title: 'Find', blurb: 'Search names, code, and explanations across cells.' },
    ai: {
      title: 'Agent',
      blurb: 'Reads and edits the open project folder. Needs a folder project.',
    },
  }
  const copy = titles[panel]
  return (
    <div className="panel-header">
      <div>
        <h2>{copy.title}</h2>
        <p>{copy.blurb}</p>
      </div>
      <button type="button" className="collapse-btn" onClick={onCollapse} title="Collapse panel">
        Collapse
      </button>
    </div>
  )
}

function CellsPanel({ api }: SidePanelProps) {
  const {
    state,
    selectCell,
    renameCell,
    moveCell,
    addCell,
    addGroup,
    toggleGroupCollapsed,
    deleteCell,
  } = api
  const shown = visibleCells(state.cells)

  return (
    <div className="stack-list">
      {shown.map((cell) => {
        const label = cellIndexLabel(state.cells, cell.id)
        const nested = Boolean(cell.parentId)
        const group = isGroupCell(cell)
        const status = group ? groupStatus(state.cells, cell.id) : cell.status
        return (
          <div
            key={cell.id}
            className={`stack-item ${cell.id === state.activeCellId ? 'is-active' : ''}${
              nested ? ' is-nested' : ''
            }${group ? ' is-group' : ''}`}
          >
            <div className="stack-main">
              {group ? (
                <button
                  type="button"
                  className="stack-collapse"
                  title={cell.collapsed ? 'Expand stage' : 'Collapse stage'}
                  aria-label={cell.collapsed ? 'Expand stage' : 'Collapse stage'}
                  aria-expanded={!cell.collapsed}
                  onClick={() => toggleGroupCollapsed(cell.id)}
                >
                  {cell.collapsed ? '▸' : '▾'}
                </button>
              ) : (
                <span className="stack-nest-spacer" aria-hidden="true" />
              )}
              <button
                type="button"
                className="stack-select"
                onClick={() => selectCell(cell.id)}
              >
                <span className="mono">#{label}</span>
              </button>
              <span className="stack-name-col">
                <input
                  value={cell.name}
                  onFocus={() => selectCell(cell.id)}
                  onChange={(event) => renameCell(cell.id, event.target.value)}
                />
                {group ? (
                  <span className="stack-group-summary">{groupSummary(state.cells, cell.id)}</span>
                ) : null}
              </span>
              <span className={`status-dot status-${status}`} />
            </div>
            <div className="stack-ops">
              <button type="button" onClick={() => moveCell(cell.id, -1)} title="Move cell up">
                ↑
              </button>
              <button type="button" onClick={() => moveCell(cell.id, 1)} title="Move cell down">
                ↓
              </button>
              <button
                type="button"
                onClick={() => deleteCell(cell.id)}
                title={group ? 'Delete stage' : 'Delete cell'}
              >
                ×
              </button>
            </div>
          </div>
        )
      })}
      <button type="button" className="ghost-block" onClick={() => addCell(state.activeCellId)}>
        + Add cell
      </button>
      <button type="button" className="ghost-block" onClick={() => addGroup(state.activeCellId)}>
        + Add stage
      </button>
    </div>
  )
}

function historyOptionLabel(index: number, total: number, stamp: number, detail?: string) {
  const base = `#${index + 1}/${total} · ${formatPanelTimestamp(stamp)}`
  return detail ? `${base} · ${detail}` : base
}

function CodeHistoryBar({ api }: SidePanelProps) {
  const { state, setHistoryIndex, revertCodeHistory } = api
  const scope = new Set(artifactScopeIds(state.cells, state.activeCellId))
  const cellHistory = state.history.filter((entry) => scope.has(entry.cellId))
  if (cellHistory.length === 0) return null

  const current =
    state.historyIndex >= 0 ? state.history[state.historyIndex] : undefined
  let localIndex = cellHistory.length - 1
  if (current && scope.has(current.cellId)) {
    const match = cellHistory.findIndex((entry) => entry.id === current.id)
    if (match >= 0) localIndex = match
  }
  const entry = cellHistory[localIndex]
  if (!entry) return null

  const options = cellHistory
    .map((item, index) => {
      const preview = item.code.trim().split('\n')[0]?.slice(0, 36) || '(empty)'
      return {
        id: item.id,
        label: historyOptionLabel(
          index,
          cellHistory.length,
          item.timestamp,
          item.status === 'error' ? `err · ${preview}` : preview,
        ),
      }
    })
    .reverse()

  const discardCount = countDiscardedByTruncate(cellHistory, entry.cellId, entry.id)
  const canRevert = discardCount > 0

  return (
    <PanelHistorySelect
      ariaLabel="Code history for this cell"
      options={options}
      value={entry.id}
      onSelect={(id) => {
        const globalIndex = state.history.findIndex((item) => item.id === id)
        if (globalIndex >= 0) setHistoryIndex(globalIndex)
      }}
      onRevert={() => revertCodeHistory(entry.id)}
      canRevert={canRevert}
      discardCount={discardCount}
      seriesKind="code"
      revertTitle={
        canRevert
          ? `Restore this source and delete ${discardCount} newer code history ${discardCount === 1 ? 'entry' : 'entries'} for this cell`
          : 'Already at the latest code version'
      }
    />
  )
}

function PlotVisual({ plot, large = false }: { plot: PlotSpec; large?: boolean }) {
  if (plot.kind === 'image') {
    if (plot.imageData) {
      return (
        <img
          key={plot.id}
          className={`plot-image${large ? ' is-expanded' : ''}`}
          src={plot.imageData}
          alt={plot.title}
        />
      )
    }
    return (
      <EmptyState text="This plot image is missing its PNG payload. Re-run the cell to capture it again." />
    )
  }
  return <StructuredPlot plot={plot} large={large} />
}

function resolveCellPlots(api: WorkspaceApi) {
  const { state } = api
  const scope = new Set(artifactScopeIds(state.cells, state.activeCellId))
  const cellPlots = state.plots.filter((item) => scope.has(item.cellId))
  const plot =
    cellPlots.find((item) => item.id === state.activePlotId) ??
    cellPlots[cellPlots.length - 1]
  const localIndex = plot ? cellPlots.findIndex((item) => item.id === plot.id) : -1
  return { cellPlots, plot, localIndex }
}

function PlotHistoryBar({ api }: SidePanelProps) {
  const { setActivePlotId, revertPlotHistory } = api
  const { cellPlots, plot } = resolveCellPlots(api)
  if (!plot || cellPlots.length === 0) return null

  const options = cellPlots
    .map((item, index) => ({
      id: item.id,
      label: historyOptionLabel(index, cellPlots.length, item.createdAt, item.title),
    }))
    .reverse()

  const discardCount = countDiscardedByTruncate(cellPlots, plot.cellId, plot.id)
  const canRevert = discardCount > 0

  return (
    <PanelHistorySelect
      ariaLabel="Plot history for this cell"
      options={options}
      value={plot.id}
      onSelect={setActivePlotId}
      onRevert={() => revertPlotHistory(plot.id)}
      canRevert={canRevert}
      discardCount={discardCount}
      seriesKind="plot"
      revertTitle={
        canRevert
          ? `Restore this plot’s code and delete ${discardCount} newer ${discardCount === 1 ? 'plot' : 'plots'} for this cell`
          : 'Already at the latest plot'
      }
    />
  )
}

function PlotPanel({ api }: SidePanelProps) {
  const { setActivePlotId } = api
  const [expanded, setExpanded] = useState(false)
  const { cellPlots, plot, localIndex } = resolveCellPlots(api)

  if (!plot) {
    return (
      <EmptyState text="No plot for this cell. Use native graphics (plot / ggplot / matplotlib), or cello.plot(…) — this panel opens automatically." />
    )
  }

  return (
    <div className="plot-panel">
      <div className="panel-output-meta">
        <strong>{plot.title}</strong>
        <div className="muted">
          Plot {localIndex + 1} / {cellPlots.length} · {formatPanelTimestamp(plot.createdAt)}
        </div>
      </div>

      <div className="panel-preview-tools">
        <PanelExpandButton onClick={() => setExpanded(true)} title="Open plot in larger window" />
      </div>

      <PlotVisual plot={plot} />

      {expanded ? (
        <PanelExpandOverlay
          label="Expanded Plot"
          title={
            <span>
              <strong>{plot.title}</strong>
              <span className="muted small">
                {' '}
                · Plot {localIndex + 1} / {cellPlots.length}
              </span>
            </span>
          }
          toolbar={
            <div className="flow-preview-tools">
              <button
                type="button"
                onClick={() => {
                  const prev = cellPlots[localIndex - 1]
                  if (prev) setActivePlotId(prev.id)
                }}
                disabled={localIndex <= 0}
                title="Previous plot"
                aria-label="Previous plot"
              >
                ←
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = cellPlots[localIndex + 1]
                  if (next) setActivePlotId(next.id)
                }}
                disabled={localIndex >= cellPlots.length - 1}
                title="Next plot"
                aria-label="Next plot"
              >
                →
              </button>
            </div>
          }
          onClose={() => setExpanded(false)}
        >
          <PlotVisual plot={plot} large />
        </PanelExpandOverlay>
      ) : null}
    </div>
  )
}

function EnvPanel({ api }: SidePanelProps) {
  const { env, cells, activeCellId, language } = api.state
  const active = cells.find((cell) => cell.id === activeCellId)
  const kernelLabel = languageLabel(resolveEnvDisplayLanguage(active, cells, language))
  const [previewName, setPreviewName] = useState<string | null>(null)
  // Derive against the current snapshot so a removed binding collapses the pane.
  const resolvedPreview = resolveEnvPreviewName(
    previewName,
    env.map((binding) => binding.name),
  )

  if (env.length === 0) {
    return (
      <EmptyState
        text={`${kernelLabel} environment is empty. Run cells in this language to populate bindings.`}
      />
    )
  }

  return (
    <div className="env-panel">
      <p className="muted small env-kernel-cue">{kernelLabel} kernel</p>
      <table className="data-table env-table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Kind</th>
            <th>Preview</th>
          </tr>
        </thead>
        <tbody>
          {env.map((binding) => {
            const open = binding.name === resolvedPreview
            const detail = open
              ? (binding.detail ?? detailFromPreview(binding.preview, binding.kind))
              : null
            return (
              <Fragment key={binding.name}>
                <tr
                  className={open ? 'is-selected' : undefined}
                  data-selected={open ? 'true' : undefined}
                >
                  <td className="mono">
                    <button
                      type="button"
                      className="env-binding-btn"
                      aria-expanded={open}
                      aria-controls={open ? 'env-preview-pane' : undefined}
                      onClick={() =>
                        setPreviewName((current) => toggleEnvPreview(current, binding.name))
                      }
                    >
                      {binding.name}
                    </button>
                  </td>
                  <td>{binding.kind}</td>
                  <td className="mono">{binding.preview}</td>
                </tr>
                {open && detail ? (
                  <tr className="env-preview-row">
                    <td colSpan={3} className="env-preview-cell">
                      <div
                        className="env-preview"
                        id="env-preview-pane"
                        role="region"
                        aria-label={`${binding.name} contents`}
                      >
                        <div className="env-preview-header">
                          <div className="env-preview-title">
                            <strong className="mono">{binding.name}</strong>
                            <span className="muted small">{binding.kind}</span>
                          </div>
                          <button
                            type="button"
                            className="env-preview-close"
                            aria-label="Close preview"
                            onClick={() => setPreviewName(null)}
                          >
                            ×
                          </button>
                        </div>
                        {detailIsTooLarge(detail) ? (
                          <p className="env-preview-cue muted small">
                            Too large — showing a truncated summary.
                          </p>
                        ) : null}
                        <div className="env-preview-body">
                          <EnvDetailView binding={binding} detail={detail} />
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function EnvDetailView({ binding, detail }: { binding: EnvBinding; detail: EnvDetail }) {
  switch (detail.form) {
    case 'scalar':
    case 'function':
    case 'summary':
      return <pre className="env-preview-text mono">{detail.text || binding.preview}</pre>
    case 'vector':
      return (
        <ol className="env-preview-vector mono" start={1}>
          {detail.values.map((value, index) => (
            <li key={index}>{value}</li>
          ))}
          {detail.truncated ? (
            <li className="muted">… {detail.total - detail.values.length} more (of {detail.total})</li>
          ) : null}
        </ol>
      )
    case 'list':
      return (
        <table className="data-table env-preview-list">
          <thead>
            <tr>
              <th>Name</th>
              <th>Value</th>
            </tr>
          </thead>
          <tbody>
            {detail.entries.map((entry) => (
              <tr key={entry.name}>
                <td className="mono">{entry.name}</td>
                <td className="mono">{entry.preview}</td>
              </tr>
            ))}
          </tbody>
          {detail.truncated ? (
            <tfoot>
              <tr>
                <td colSpan={2} className="muted small">
                  … {detail.total - detail.entries.length} more (of {detail.total})
                </td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      )
    case 'table':
      return (
        <div className="table-scroll env-preview-table">
          <table className="data-table">
            <thead>
              <tr>
                {detail.columns.map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {detail.rows.map((row, index) => (
                <tr key={index}>
                  {detail.columns.map((col) => (
                    <td key={col}>{formatCell(row[col])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {detail.truncated ? (
            <p className="muted small env-preview-table-meta">
              Showing {detail.rows.length}×{detail.columns.length} of {detail.totalRows}×
              {detail.totalCols}
            </p>
          ) : null}
        </div>
      )
    default:
      return <pre className="env-preview-text mono">{binding.preview}</pre>
  }
}

function DataTableView({ table }: { table: DataTable }) {
  return (
    <div className="table-scroll">
      <table className="data-table">
        <thead>
          <tr>
            {table.columns.map((col) => (
              <th key={col}>{col}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, index) => (
            <tr key={index}>
              {table.columns.map((col) => (
                <td key={col}>{formatCell(row[col])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function resolveCellTables(api: WorkspaceApi) {
  const { state } = api
  const scope = new Set(artifactScopeIds(state.cells, state.activeCellId))
  const cellTables = state.tables.filter((item) => scope.has(item.cellId))
  const table =
    cellTables.find((item) => item.id === state.activeTableId) ??
    cellTables[cellTables.length - 1]
  const localIndex = table ? cellTables.findIndex((item) => item.id === table.id) : -1
  return { cellTables, table, localIndex }
}

function DataHistoryBar({ api }: SidePanelProps) {
  const { setActiveTableId, revertTableHistory } = api
  const { cellTables, table } = resolveCellTables(api)
  if (!table || cellTables.length === 0) return null

  const options = cellTables
    .map((item, index) => ({
      id: item.id,
      label: historyOptionLabel(
        index,
        cellTables.length,
        item.createdAt,
        `${item.name} (${item.rows.length}×${item.columns.length})`,
      ),
    }))
    .reverse()

  const discardCount = countDiscardedByTruncate(cellTables, table.cellId, table.id)
  const canRevert = discardCount > 0

  return (
    <PanelHistorySelect
      ariaLabel="Data history for this cell"
      options={options}
      value={table.id}
      onSelect={setActiveTableId}
      onRevert={() => revertTableHistory(table.id)}
      canRevert={canRevert}
      discardCount={discardCount}
      seriesKind="data"
      revertTitle={
        canRevert
          ? `Restore this table’s code and delete ${discardCount} newer ${discardCount === 1 ? 'table' : 'tables'} for this cell`
          : 'Already at the latest table'
      }
    />
  )
}

function DataPanel({ api }: SidePanelProps) {
  const { setActiveTableId } = api
  const [expanded, setExpanded] = useState(false)
  const { cellTables, table, localIndex } = resolveCellTables(api)

  if (!table) {
    return (
      <EmptyState text="No table for this cell. Create a data.frame / tibble / matrix, or use cello.table() — this panel opens automatically." />
    )
  }

  return (
    <div className="data-panel">
      <div className="panel-output-meta">
        <strong>{table.name}</strong>
        <div className="muted">
          Table {localIndex + 1} / {cellTables.length} · {table.rows.length} rows ·{' '}
          {table.columns.length} cols · {formatPanelTimestamp(table.createdAt)}
        </div>
      </div>

      <div className="panel-preview-tools">
        <PanelExpandButton onClick={() => setExpanded(true)} title="Open table in larger window" />
      </div>

      <DataTableView table={table} />

      {expanded ? (
        <PanelExpandOverlay
          label="Expanded Data table"
          title={
            <span>
              <strong>{table.name}</strong>
              <span className="muted small">
                {' '}
                · {table.rows.length}×{table.columns.length} · Table {localIndex + 1} /{' '}
                {cellTables.length}
              </span>
            </span>
          }
          toolbar={
            <div className="flow-preview-tools">
              <button
                type="button"
                onClick={() => {
                  const prev = cellTables[localIndex - 1]
                  if (prev) setActiveTableId(prev.id)
                }}
                disabled={localIndex <= 0}
                title="Previous table"
                aria-label="Previous table"
              >
                ←
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = cellTables[localIndex + 1]
                  if (next) setActiveTableId(next.id)
                }}
                disabled={localIndex >= cellTables.length - 1}
                title="Next table"
                aria-label="Next table"
              >
                →
              </button>
            </div>
          }
          onClose={() => setExpanded(false)}
        >
          <DataTableView table={table} />
        </PanelExpandOverlay>
      ) : null}
    </div>
  )
}

function StructurePanel({ api }: SidePanelProps) {
  const { state, selectCell, setFlowMermaid } = api

  // Flow stays inside the fixed helper panel and scrolls there (with fade cue),
  // rather than growing the editor frame when the graph is tall.
  return (
    <div className="structure-panel">
      <div className="structure-file">
        <span className="mono">{state.scriptPath}</span>
      </div>
      <FlowGraphView
        cells={state.cells}
        language={state.language}
        activeCellId={state.activeCellId}
        flowMermaid={state.flowMermaid}
        onFlowMermaidChange={setFlowMermaid}
        onSelect={(cellId) => selectCell(cellId, 'structure')}
        theme={state.theme}
        folderOpen={state.filesSource === 'disk' && Boolean(state.projectRoot)}
      />
    </div>
  )
}

type AgentHistoryApi = {
  lastTurn: AgentLastTurn | null
  entries: AgentHistoryEntry[]
  selectedId: string | null
  busy: boolean
  setBusy: (busy: boolean) => void
  visibleTurn: AgentLastTurn | null
  pendingPrompt: string | null
  setPendingPrompt: (prompt: string | null) => void
  recordTurn: (
    turn: AgentLastTurn,
    files: Record<string, string> | null,
  ) => Promise<void>
  startNewChat: () => Promise<void>
  selectHistory: (id: string) => Promise<void>
  revertHistory: () => Promise<void>
  restoreLatestIfBrowsing: () => Promise<void>
  working: AiAgentProgress | null
  setWorking: (working: AiAgentProgress | null) => void
}

function useAgentHistory(api: WorkspaceApi): AgentHistoryApi {
  const { state, refreshDiskFiles, reloadFolderProjectFromDisk } = api
  const projectOpen = Boolean(state.projectRoot) && state.filesSource === 'disk'
  const sessionRoot = projectOpen ? state.projectRoot : null
  const recalled = recallAgentChatSession(sessionRoot)
  const recalledUi = recallAgentUiSession(sessionRoot)
  const [lastTurn, setLastTurn] = useState<AgentLastTurn | null>(recalled?.lastTurn ?? null)
  const [entries, setEntries] = useState<AgentHistoryEntry[]>(recalled?.entries ?? [])
  const [selectedId, setSelectedId] = useState<string | null>(
    recalled?.entries[recalled.entries.length - 1]?.id ?? null,
  )
  const [busy, setBusyState] = useState(recalledUi?.busy ?? false)
  const [pendingPrompt, setPendingPromptState] = useState<string | null>(
    recalledUi?.pendingPrompt ?? null,
  )
  const [working, setWorkingState] = useState<AiAgentProgress | null>(
    recalledUi?.working ?? null,
  )
  const [historyRoot, setHistoryRoot] = useState<string | null>(null)
  const entriesRef = useRef(entries)
  const selectedRef = useRef(selectedId)
  const uiRef = useRef({ pendingPrompt, busy, working })
  entriesRef.current = entries
  selectedRef.current = selectedId
  uiRef.current = { pendingPrompt, busy, working }

  const persistUi = useCallback(
    (next: { pendingPrompt: string | null; busy: boolean; working: AiAgentProgress | null }) => {
      uiRef.current = next
      rememberAgentUiSession(sessionRoot, next)
    },
    [sessionRoot],
  )
  const setBusy = useCallback(
    (next: boolean) => {
      setBusyState(next)
      persistUi({ ...uiRef.current, busy: next })
    },
    [persistUi],
  )
  const setPendingPrompt = useCallback(
    (next: string | null) => {
      setPendingPromptState(next)
      persistUi({ ...uiRef.current, pendingPrompt: next })
    },
    [persistUi],
  )
  const setWorking = useCallback(
    (next: AiAgentProgress | null) => {
      setWorkingState(next)
      persistUi({ ...uiRef.current, working: next })
    },
    [persistUi],
  )

  const persist = useCallback(
    async (nextLastTurn: AgentLastTurn | null, nextEntries: AgentHistoryEntry[]) => {
      let entriesToSave = nextEntries
      if (!entriesToSave.length && projectOpen && state.projectRoot) {
        const loaded = await loadAgentHistory(state.projectRoot, defaultAiProjectFs())
        entriesToSave = keepAgentHistoryEntries(entriesToSave, loaded.entries)
      }
      rememberAgentChatSession(sessionRoot, { lastTurn: nextLastTurn, entries: entriesToSave })
      if (!projectOpen || !state.projectRoot || historyRoot !== state.projectRoot) return
      await saveAgentHistory(
        state.projectRoot,
        { lastTurn: nextLastTurn, entries: entriesToSave },
        defaultAiProjectFs(),
      )
      if (entriesToSave !== nextEntries) setEntries(entriesToSave)
    },
    [historyRoot, projectOpen, sessionRoot, state.projectRoot],
  )

  const applyProjectFiles = useCallback(
    async (files: Record<string, string>) => {
      if (!projectOpen || !state.projectRoot) return
      const restored = await restoreAgentProjectFiles(
        state.projectRoot,
        files,
        defaultAiProjectFs(),
      )
      if (!restored.ok) return
      if (files['cello.json'] || files['.cello/ui.json']) {
        await reloadFolderProjectFromDisk()
      } else {
        await refreshDiskFiles()
      }
    },
    [projectOpen, refreshDiskFiles, reloadFolderProjectFromDisk, state.projectRoot],
  )

  useEffect(() => {
    let cancelled = false
    const root = projectOpen ? state.projectRoot : null
    setHistoryRoot(null)
    void (async () => {
      if (!root) {
        if (!cancelled) {
          const session = recallAgentChatSession(null)
          setLastTurn(session?.lastTurn ?? null)
          setEntries(session?.entries ?? [])
          setSelectedId(session?.entries[session.entries.length - 1]?.id ?? null)
          setHistoryRoot(null)
        }
        return
      }
      const loaded = await loadAgentHistory(root, defaultAiProjectFs())
      if (cancelled) return
      const session = recallAgentChatSession(root)
      const nextLastTurn = loaded.lastTurn ?? session?.lastTurn ?? null
      const files = await captureAgentProjectFiles(root, defaultAiProjectFs())
      if (cancelled) return
      const nextEntries = keepAgentHistoryOnOpen(
        loaded.entries,
        session?.entries ?? [],
        files,
      )
      if (nextEntries !== loaded.entries) {
        await saveAgentHistory(
          root,
          { lastTurn: nextLastTurn, entries: nextEntries },
          defaultAiProjectFs(),
        )
      }
      setLastTurn(nextLastTurn)
      setEntries(nextEntries)
      setSelectedId(nextEntries[nextEntries.length - 1]?.id ?? null)
      setHistoryRoot(root)
    })()
    return () => {
      cancelled = true
    }
  }, [projectOpen, state.projectRoot])

  const recordTurn = useCallback(
    async (turn: AgentLastTurn, files: Record<string, string> | null) => {
      const nextEntries = files
        ? appendAgentHistoryEntry(entriesRef.current, {
            timestamp: turn.timestamp,
            prompt: turn.prompt,
            reply: turn.reply,
            files,
          })
        : entriesRef.current
      const latestId = nextEntries[nextEntries.length - 1]?.id ?? null
      setLastTurn(turn)
      setEntries(nextEntries)
      setSelectedId(latestId)
      setPendingPrompt(null)
      await persist(turn, nextEntries)
    },
    [persist, setPendingPrompt],
  )

  const startNewChat = useCallback(async () => {
    const files =
      projectOpen && state.projectRoot
        ? await captureAgentProjectFiles(state.projectRoot, defaultAiProjectFs())
        : {}
    const next = startNewAgentChat(entriesRef.current, files)
    const latestId = next.entries[next.entries.length - 1]?.id ?? null
    setLastTurn(null)
    setEntries(next.entries)
    setSelectedId(latestId)
    setPendingPrompt(null)
    setWorking(null)
    rememberAgentChatSession(sessionRoot, next)
    await persist(null, next.entries)
  }, [persist, projectOpen, sessionRoot, setPendingPrompt, setWorking, state.projectRoot])

  const selectHistory = useCallback(
    async (id: string) => {
      const entry = entriesRef.current.find((item) => item.id === id)
      if (!entry) return
      setSelectedId(id)
      await applyProjectFiles(entry.files)
    },
    [applyProjectFiles],
  )

  const revertHistory = useCallback(async () => {
    const id = selectedRef.current
    if (!id) return
    const entry = entriesRef.current.find((item) => item.id === id)
    if (!entry) return
    const nextEntries = revertAgentHistory(entriesRef.current, id)
    const turn = { prompt: entry.prompt, reply: entry.reply, timestamp: entry.timestamp }
    setLastTurn(turn)
    setEntries(nextEntries)
    setSelectedId(id)
    await applyProjectFiles(entry.files)
    await persist(turn, nextEntries)
  }, [applyProjectFiles, persist])

  const restoreLatestIfBrowsing = useCallback(async () => {
    const latest = entriesRef.current[entriesRef.current.length - 1]
    if (!latest) return
    if (selectedRef.current && selectedRef.current !== latest.id) {
      setSelectedId(latest.id)
      await applyProjectFiles(latest.files)
    }
  }, [applyProjectFiles])

  return {
    lastTurn,
    entries,
    selectedId,
    busy,
    setBusy,
    visibleTurn: visibleAgentTurn(lastTurn, entries, selectedId),
    pendingPrompt,
    setPendingPrompt,
    recordTurn,
    startNewChat,
    selectHistory,
    revertHistory,
    restoreLatestIfBrowsing,
    working,
    setWorking,
  }
}

function AgentHistoryBar({ agent }: { agent: AgentHistoryApi }) {
  const { entries, selectedId, busy, selectHistory, revertHistory } = agent
  if (entries.length === 0) return null
  const latest = entries[entries.length - 1]
  const currentId = selectedId ?? latest?.id ?? ''
  const current = entries.find((entry) => entry.id === currentId) ?? latest
  if (!current) return null

  const options = entries
    .map((item, index) => ({
      id: item.id,
      label: historyOptionLabel(
        index,
        entries.length,
        item.timestamp,
        agentHistoryPreview(item),
      ),
    }))
    .reverse()

  const discardCount = laterAgentHistoryCount(entries, current.id)
  const canRevert = !busy && discardCount > 0

  return (
    <PanelHistorySelect
      ariaLabel="Agent history for this project"
      options={options}
      value={current.id}
      onSelect={(id) => {
        if (busy) return
        void selectHistory(id)
      }}
      onRevert={() => {
        void revertHistory()
      }}
      canRevert={canRevert}
      discardCount={discardCount}
      seriesKind="agent"
      revertTitle={
        canRevert
          ? `Restore this AI-created project and delete ${discardCount} newer Agent history ${discardCount === 1 ? 'entry' : 'entries'}`
          : 'Already at the latest Agent project state'
      }
    />
  )
}

function AiPanel({
  api,
  agent,
  addressCommentsTick = 0,
}: SidePanelProps & { agent: AgentHistoryApi; addressCommentsTick?: number }) {
  const { state, activeCell, refreshDiskFiles, reloadFolderProjectFromDisk } = api
  const [draft, setDraft] = useState('')
  const [keyReady, setKeyReady] = useState(() => listAiKeyStatus().some((s) => s.configured))
  const [providerLabel, setProviderLabel] = useState<string | null>(() => {
    const id = resolveActiveAiProvider()
    return id ? aiProviderDef(id).label : null
  })
  const projectOpen = Boolean(state.projectRoot) && state.filesSource === 'disk'
  const busy = agent.busy
  const working = agent.working
  const setWorking = agent.setWorking
  const handledCommentsTick = useRef(0)

  useEffect(() => {
    const refresh = () => {
      const statuses = listAiKeyStatus()
      setKeyReady(statuses.some((s) => s.configured))
      const id = resolveActiveAiProvider()
      setProviderLabel(id ? aiProviderDef(id).label : null)
    }
    refresh()
    const onFocus = () => refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const cellLanguage = languageLabel(
    resolveEnvDisplayLanguage(activeCell, state.cells, state.language),
  )
  const shown = agent.visibleTurn
  const pendingPrompt = agent.pendingPrompt

  const refreshProjectAfterWrites = async (writes: string[]) => {
    if (!writes.length) return
    if (
      writes.some(
        (path) =>
          path === 'cello.json' ||
          path.endsWith('/cello.json') ||
          path === '.cello/ui.json',
      )
    ) {
      await reloadFolderProjectFromDisk()
    } else {
      await refreshDiskFiles()
    }
  }

  const snapshotAfterWrites = async (writes: string[]) => {
    if (!writes.length || !projectOpen || !state.projectRoot) return null
    return captureAgentProjectFiles(state.projectRoot, defaultAiProjectFs())
  }

  const runPrompt = async (question: string) => {
    const trimmed = question.trim()
    if (!trimmed || busy) return

    agent.setBusy(true)
    setWorking({ phase: 'sent' })
    agent.setPendingPrompt(trimmed)
    setDraft('')

    const finish = async (reply: string, writes: string[] = []) => {
      await refreshProjectAfterWrites(writes)
      const files = await snapshotAfterWrites(writes)
      await agent.recordTurn(
        { prompt: trimmed, reply, timestamp: Date.now() },
        files && Object.keys(files).length ? files : null,
      )
    }

    try {
      await agent.restoreLatestIfBrowsing()
      const beforeFiles =
        projectOpen && state.projectRoot
          ? await captureAgentProjectFiles(state.projectRoot, defaultAiProjectFs())
          : null

      const comments = collectExplainComments(state.cells)
      if (trimmed === 'Address every comment left in the Explain helper.' || trimmed.startsWith('Address every comment left in the Explain helper.')) {
        if (!comments.length) {
          await finish(NO_EXPLAIN_COMMENTS_REPLY)
          return
        }
      }

      if (!listAiKeyStatus().some((s) => s.configured)) {
        setKeyReady(false)
        await finish(NO_KEY_MESSAGE)
        return
      }

      const system = buildCellAssistSystemPrompt({
        cellName: activeCell.name,
        language: cellLanguage,
        code: activeCell.code,
        explanation: activeCell.explanation,
        envNames: state.env.map((item) => item.name),
        projectRoot: projectOpen ? state.projectRoot : null,
        filesSource: state.filesSource,
      })

      const prior = agent.lastTurn
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: system },
          ...(prior
            ? [
                { role: 'user' as const, content: prior.prompt },
                { role: 'assistant' as const, content: prior.reply },
              ]
            : []),
          {
            role: 'user',
            content:
              trimmed.startsWith('Address every comment left in the Explain helper.') &&
              comments.length
                ? buildAddressCommentsPrompt(comments)
                : trimmed,
          },
        ],
        project: {
          projectRoot: projectOpen ? state.projectRoot : null,
          filesSource: state.filesSource,
        },
        priorPrompt: prior?.prompt ?? null,
        onProgress: setWorking,
      })

      if (!result.ok) {
        if (result.code === 'no_key') setKeyReady(false)
        if (state.projectRoot) {
          const afterFiles = await captureAgentProjectFiles(
            state.projectRoot,
            defaultAiProjectFs(),
          )
          const historyFiles = agent.entries[agent.entries.length - 1]?.files
          const restoreFiles =
            beforeFiles && projectFilesHaveRunnableCode(beforeFiles)
              ? beforeFiles
              : historyFiles && projectFilesHaveRunnableCode(historyFiles)
                ? historyFiles
                : null
          if (
            restoreFiles &&
            (result.writes?.length || projectFilesAreBlankUntitled(afterFiles))
          ) {
            await restoreAgentProjectFiles(
              state.projectRoot,
              restoreFiles,
              defaultAiProjectFs(),
            )
            await reloadFolderProjectFromDisk()
          }
        }
        await finish(result.error, [])
        return
      }

      setKeyReady(true)
      setProviderLabel(aiProviderDef(result.provider).label)
      const writeNote = result.writes.length
        ? `\n\nWrote: ${result.writes.join(', ')}`
        : ''
      await finish(`${result.text}${writeNote}`.trim(), result.writes)
    } catch (err) {
      await finish(err instanceof Error ? err.message : String(err), [])
    } finally {
      agent.setBusy(false)
      setWorking(null)
    }
  }

  useEffect(() => {
    if (!addressCommentsTick || addressCommentsTick === handledCommentsTick.current) return
    handledCommentsTick.current = addressCommentsTick
    void runPrompt('Address every comment left in the Explain helper.')
    // The Explain button asks the Agent to address comments once per click.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addressCommentsTick])

  return (
    <div className="ai-panel">
      <p className={`muted small ai-key-status${keyReady ? '' : ' is-warn'}`}>
        {keyReady
          ? `Using ${providerLabel ?? 'configured provider'} · Settings → AI providers`
          : 'No API key · open Settings (⌘/Ctrl+Shift+P) → AI providers'}
      </p>
      <p className={`muted small ai-key-status${projectOpen ? '' : ' is-warn'}`}>
        {projectOpen
          ? `Project folder open · Agent can read and edit files`
          : 'No folder open · Agent cannot read or edit files'}
      </p>
      <div className="ai-quick">
        <button
          type="button"
          className="ghost-block"
          disabled={busy}
          onClick={() =>
            void runPrompt(
              'Explain what this cell does, note risks or missing steps, and suggest one focused improvement. Do not rewrite the whole cell unless asked.',
            )
          }
        >
          Explain cell
        </button>
        <button
          type="button"
          className="ghost-block"
          disabled={busy}
          onClick={() => void agent.startNewChat()}
        >
          New Chat
        </button>
        <button
          type="button"
          className="ghost-block"
          disabled={busy}
          onClick={() => void runPrompt('Address every comment left in the Explain helper.')}
        >
          Address comments
        </button>
      </div>
      <div className="ai-thread">
        {pendingPrompt ? (
          <div className="ai-bubble ai-user">{pendingPrompt}</div>
        ) : shown ? (
          <>
            <div className="ai-bubble ai-user">{shown.prompt}</div>
            <div className="ai-bubble ai-agent">{shown.reply}</div>
          </>
        ) : (
          <div className="ai-bubble ai-agent">{agentGreetingText(projectOpen)}</div>
        )}
        {busy && working ? (
          <div className="ai-working" role="status" aria-live="polite">
            <span className="status-dot status-running" aria-hidden="true" />
            <span>{agentWorkingLabel(working)}</span>
          </div>
        ) : null}
      </div>
      <div className="ai-compose">
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={busy ? 'Waiting for reply…' : 'What can I help you with?'}
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void runPrompt(draft)
          }}
        />
        <button
          type="button"
          className="primary"
          onClick={() => void runPrompt(draft)}
          disabled={busy || !draft.trim()}
          aria-label="Send"
        >
          ↑
        </button>
      </div>
    </div>
  )
}

function resolveCellConsole(api: WorkspaceApi) {
  const { state } = api
  const scope = new Set(artifactScopeIds(state.cells, state.activeCellId))
  const cellRuns = state.consoleEntries.filter((entry) => scope.has(entry.cellId))
  const entry =
    cellRuns.find((item) => item.id === state.activeConsoleId) ??
    cellRuns[cellRuns.length - 1]
  const localIndex = entry ? cellRuns.findIndex((item) => item.id === entry.id) : -1
  return { cellRuns, entry, localIndex }
}

function ConsoleHistoryBar({ api }: SidePanelProps) {
  const { setActiveConsoleId, revertConsoleHistory } = api
  const { cellRuns, entry } = resolveCellConsole(api)
  if (!entry || cellRuns.length === 0) return null

  const options = cellRuns
    .map((item, index) => {
      const preview = item.text.trim().split('\n')[0]?.slice(0, 28) || '(no output)'
      const detail =
        item.status === 'error'
          ? `err · ${preview}`
          : item.status === 'cancelled'
            ? `cancelled · ${preview}`
            : preview
      return {
        id: item.id,
        label: historyOptionLabel(index, cellRuns.length, item.timestamp, detail),
      }
    })
    .reverse()

  const discardCount = countDiscardedByTruncate(cellRuns, entry.cellId, entry.id)
  const canRevert = discardCount > 0

  return (
    <PanelHistorySelect
      ariaLabel="Console history for this cell"
      options={options}
      value={entry.id}
      onSelect={setActiveConsoleId}
      onRevert={() => revertConsoleHistory(entry.id)}
      canRevert={canRevert}
      discardCount={discardCount}
      seriesKind="console"
      revertTitle={
        canRevert
          ? `Restore this run’s code and delete ${discardCount} newer console ${discardCount === 1 ? 'run' : 'runs'} for this cell`
          : 'Already at the latest run'
      }
    />
  )
}

function ConsolePanel({ api }: SidePanelProps) {
  const { cellRuns, entry, localIndex } = resolveCellConsole(api)

  if (!entry) {
    return <EmptyState text="No console output for this cell. Run it to capture kernel output." />
  }

  return (
    <div className="console-panel">
      <div className="panel-output-meta">
        <strong>Console run</strong>
        <div className="muted">
          Run {localIndex + 1} / {cellRuns.length} · {formatPanelTimestamp(entry.timestamp)}
          {entry.status === 'error' ? ' · error' : ''}
          {entry.status === 'cancelled' ? ' · cancelled' : ''}
        </div>
      </div>
      <pre className="console-full">{entry.text}</pre>
    </div>
  )
}

function EmptyState({ text }: { text: string }) {
  return <div className="empty-state">{text}</div>
}

function formatCell(value: string | number | boolean | null | undefined) {
  if (value === null || value === undefined) return '∅'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  return String(value)
}
