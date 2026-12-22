import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { buildFlowGraph, toMermaid } from '../lib/flowGraph'
import {
  DEFAULT_FLOW_MODE,
  applyFlowMermaidEdit,
  isCustomFlow,
  resetFlowMermaid,
  resolveFlowMermaid,
  type FlowMermaidCustom,
  type FlowMode,
} from '../lib/flowMermaid'
import {
  cellIdFromFlowEventTarget,
  renderMermaidSvg,
  syncFlowNodeFocusMarks,
} from '../lib/mermaidRuntime'
import type { AppTheme, Cell, KernelLanguage } from '../types'
import { PanelExpandButton, PanelExpandOverlay } from './PanelExpandOverlay'

interface FlowGraphProps {
  cells: Cell[]
  language: KernelLanguage
  activeCellId: string
  /** null = auto; string = custom-locked Mermaid source. */
  flowMermaid: FlowMermaidCustom
  onFlowMermaidChange: (next: FlowMermaidCustom) => void
  onSelect: (cellId: string) => void
  /** Re-render Mermaid when the app theme flips dark ↔ bright. */
  theme?: AppTheme
  /** Flow is empty until a project folder is open. */
  folderOpen?: boolean
}

type PreviewState =
  | { status: 'idle' | 'loading' }
  | { status: 'ready'; svg: string; usedFallback: boolean; error?: string }
  | { status: 'error'; error: string }

/** Preview zoom range for Mermaid Flow (+/− toolbar). Max raised past the old 250% ceiling. */
export const FLOW_ZOOM_MIN = 0.5
export const FLOW_ZOOM_MAX = 5
export const FLOW_ZOOM_STEP = 0.15
export const FLOW_ZOOM_DEFAULT = 1

function clampFlowZoom(next: number): number {
  const rounded = Math.round(next * 100) / 100
  return Math.min(FLOW_ZOOM_MAX, Math.max(FLOW_ZOOM_MIN, rounded))
}

export function FlowGraphView({
  cells,
  language,
  activeCellId,
  flowMermaid,
  onFlowMermaidChange,
  onSelect,
  theme = 'dark',
  folderOpen = false,
}: FlowGraphProps) {
  const [mode, setMode] = useState<FlowMode>(DEFAULT_FLOW_MODE)
  const [preview, setPreview] = useState<PreviewState>({ status: 'idle' })
  const [expanded, setExpanded] = useState(false)
  const [zoom, setZoom] = useState(FLOW_ZOOM_DEFAULT)
  const renderId = useId().replace(/:/g, '')
  const hostRef = useRef<HTMLDivElement>(null)
  const expandHostRef = useRef<HTMLDivElement>(null)

  const autoGraph = useMemo(() => buildFlowGraph(cells, language), [cells, language])
  const autoMermaid = useMemo(
    () => toMermaid(autoGraph.nodes, autoGraph.edges, activeCellId, cells),
    [autoGraph.nodes, autoGraph.edges, activeCellId, cells],
  )
  const custom = isCustomFlow(flowMermaid)
  const source = resolveFlowMermaid(autoMermaid, flowMermaid)

  useEffect(() => {
    if (!folderOpen || mode !== 'preview' || cells.length === 0) return

    let cancelled = false
    const run = async () => {
      setPreview({ status: 'loading' })
      const primaryId = `cello-flow-${renderId}`
      const primary = await renderMermaidSvg(primaryId, source)

      if (cancelled) return

      if (primary.ok) {
        setPreview({
          status: 'ready',
          svg: primary.svg,
          usedFallback: false,
        })
        return
      }

      // Custom chart parse/render failure → show error + fall back to auto so
      // the panel never goes blank.
      if (custom) {
        const fallbackId = `cello-flow-auto-${renderId}`
        const fallback = await renderMermaidSvg(fallbackId, autoMermaid)
        if (cancelled) return
        if (fallback.ok) {
          setPreview({
            status: 'ready',
            svg: fallback.svg,
            usedFallback: true,
            error: primary.error,
          })
          return
        }
        setPreview({
          status: 'error',
          error: `${primary.error} (auto fallback also failed: ${fallback.error})`,
        })
        return
      }

      setPreview({ status: 'error', error: primary.error })
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [folderOpen, mode, source, autoMermaid, custom, cells.length, renderId, theme])

  const onSelectRef = useRef(onSelect)

  useEffect(() => {
    onSelectRef.current = onSelect
  }, [onSelect])

  useEffect(() => {
    if (preview.status !== 'ready') return
    const hosts = [hostRef.current, expandHostRef.current].filter(Boolean) as HTMLDivElement[]
    for (const host of hosts) {
      syncFlowNodeFocusMarks(host, activeCellId)
    }

    const cleanups: Array<() => void> = []
    for (const host of hosts) {
      const onActivate = (event: Event) => {
        if (event instanceof KeyboardEvent && event.key !== 'Enter' && event.key !== ' ') {
          return
        }
        const cellId = cellIdFromFlowEventTarget(host, event.target)
        if (!cellId) return
        event.preventDefault()
        event.stopPropagation()
        onSelectRef.current(cellId)
      }
      host.addEventListener('click', onActivate)
      host.addEventListener('keydown', onActivate)
      cleanups.push(() => {
        host.removeEventListener('click', onActivate)
        host.removeEventListener('keydown', onActivate)
      })
    }
    return () => {
      for (const cleanup of cleanups) cleanup()
    }
  }, [preview, activeCellId, expanded])

  if (!folderOpen) {
    return <div className="empty-state">Open a project folder to see Flow.</div>
  }

  if (cells.length === 0) {
    return <div className="empty-state">No cells yet. Add one to see Flow.</div>
  }

  const handleEdit = (text: string) => {
    onFlowMermaidChange(applyFlowMermaidEdit(text, autoMermaid))
  }

  const handleReset = () => {
    onFlowMermaidChange(resetFlowMermaid())
    setMode('preview')
  }

  const zoomOut = () => setZoom((z) => clampFlowZoom(z - FLOW_ZOOM_STEP))
  const zoomIn = () => setZoom((z) => clampFlowZoom(z + FLOW_ZOOM_STEP))
  const zoomReset = () => setZoom(FLOW_ZOOM_DEFAULT)

  return (
    <div className="flow-graph">
      <div className="flow-toolbar">
        <div className="flow-mode" role="group" aria-label="Flow mode">
          <button
            type="button"
            className={mode === 'edit' ? 'is-active' : ''}
            aria-pressed={mode === 'edit'}
            onClick={() => setMode('edit')}
          >
            Edit
          </button>
          <button
            type="button"
            className={mode === 'preview' ? 'is-active' : ''}
            aria-pressed={mode === 'preview'}
            onClick={() => setMode('preview')}
          >
            Preview
          </button>
        </div>
        <span className="mono muted small flow-source-badge">
          {custom ? 'custom · Mermaid' : 'auto · Mermaid TD'}
        </span>
        {custom ? (
          <button
            type="button"
            className="flow-reset"
            onClick={handleReset}
            title="Discard edits and regenerate from cells"
          >
            Reset to auto
          </button>
        ) : null}
      </div>

      {mode === 'edit' ? (
        <textarea
          className="flow-editor"
          value={source}
          onChange={(event) => handleEdit(event.target.value)}
          spellCheck={false}
          aria-label="Flow Mermaid source"
          placeholder={'flowchart TD\n  n_a["1. Cell"]\n  n_a --> n_b'}
        />
      ) : (
        <>
          {preview.status === 'ready' && preview.error ? (
            <div className="flow-parse-error" role="alert">
              Custom chart invalid — showing auto graph. {preview.error}
            </div>
          ) : null}
          {preview.status === 'error' ? (
            <div className="flow-parse-error" role="alert">
              {preview.error}
            </div>
          ) : null}

          <div className="flow-preview-tools">
            <button type="button" onClick={zoomOut} title="Zoom out" aria-label="Zoom out">
              −
            </button>
            <button type="button" onClick={zoomReset} title="Reset zoom" aria-label="Reset zoom">
              {Math.round(zoom * 100)}%
            </button>
            <button type="button" onClick={zoomIn} title="Zoom in" aria-label="Zoom in">
              +
            </button>
            <PanelExpandButton onClick={() => setExpanded(true)} title="Expand chart" />
          </div>

          <div
            className="flow-canvas flow-canvas-mermaid"
            role="img"
            aria-label="Cell connection graph"
          >
            {preview.status === 'loading' || preview.status === 'idle' ? (
              <div className="empty-state">Rendering Flow…</div>
            ) : preview.status === 'ready' ? (
              <div className="flow-mermaid-scroll">
                <div
                  ref={hostRef}
                  className="flow-mermaid-host"
                  style={{ transform: `scale(${zoom})`, transformOrigin: 'top left' }}
                  dangerouslySetInnerHTML={{ __html: preview.svg }}
                />
              </div>
            ) : (
              <div className="empty-state">No graph to preview.</div>
            )}
          </div>
        </>
      )}

      {expanded && preview.status === 'ready' ? (
        <PanelExpandOverlay
          label="Expanded Flow chart"
          title={
            <span className="mono muted small">
              {custom && !preview.usedFallback ? 'custom' : 'auto'} · Mermaid
            </span>
          }
          toolbar={
            <div className="flow-preview-tools">
              <button type="button" onClick={zoomOut} aria-label="Zoom out">
                −
              </button>
              <button type="button" onClick={zoomReset} aria-label="Reset zoom">
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" onClick={zoomIn} aria-label="Zoom in">
                +
              </button>
            </div>
          }
          onClose={() => setExpanded(false)}
        >
          <div
            ref={expandHostRef}
            className="flow-mermaid-host"
            style={{ transform: `scale(${zoom})`, transformOrigin: 'top left' }}
            dangerouslySetInnerHTML={{ __html: preview.svg }}
          />
        </PanelExpandOverlay>
      ) : null}
    </div>
  )
}
