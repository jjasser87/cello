import { useEffect, useMemo, useRef, useState } from 'react'
import { cellIndexLabel } from '../../lib/cellGroups'
import { fieldLabel, findInCells, type FindHit } from '../../lib/findInCells'
import type { WorkspaceApi } from '../../hooks/useWorkspace'

export interface CodeRevealRequest {
  cellId: string
  start: number
  end: number
  /** Bumps so the same range can be re-applied. */
  token: number
}

interface FindPanelProps {
  api: WorkspaceApi
  onRevealCode?: (request: CodeRevealRequest) => void
}

export function FindPanel({ api, onRevealCode }: FindPanelProps) {
  const { state, selectCell, setPanel } = api
  const [query, setQuery] = useState('')
  const [activeId, setActiveId] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    // Focus the query field whenever Find becomes the open helper.
    if (state.sidePanelOpen && state.activePanel === 'find') {
      inputRef.current?.focus()
      inputRef.current?.select()
    }
  }, [state.sidePanelOpen, state.activePanel])

  const hits = useMemo(
    () => findInCells(state.cells, query),
    [state.cells, query],
  )

  const reveal = (hit: FindHit) => {
    setActiveId(hit.id)
    if (hit.field === 'explanation') {
      selectCell(hit.cellId)
      setPanel('explain')
      return
    }
    selectCell(hit.cellId)
    if (hit.field === 'code' && onRevealCode) {
      onRevealCode({
        cellId: hit.cellId,
        start: hit.start,
        end: hit.end,
        token: Date.now(),
      })
    }
  }

  const trimmed = query.trim()
  const emptyQuery = trimmed.length === 0

  return (
    <div className="find-panel">
      <div className="find-search">
        <input
          ref={inputRef}
          type="search"
          value={query}
          placeholder="Search cells, code, explain…"
          aria-label="Find in project cells"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveId(null)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && hits.length > 0) {
              event.preventDefault()
              const next =
                hits.find((hit) => hit.id === activeId) ??
                hits[0]
              reveal(next)
            }
          }}
        />
        <kbd className="find-kbd" title="Open Find">
          ⌘/Ctrl+F
        </kbd>
      </div>

      {emptyQuery ? (
        <div className="empty-state">
          Type to search cell names, source, and explanations across the project.
        </div>
      ) : hits.length === 0 ? (
        <div className="empty-state">No matches for “{trimmed}”.</div>
      ) : (
        <>
          <p className="muted small find-meta">
            {hits.length}
            {hits.length >= 200 ? '+' : ''} match{hits.length === 1 ? '' : 'es'}
          </p>
          <ul className="find-results" role="listbox" aria-label="Find results">
            {hits.map((hit) => {
              const selected = hit.id === activeId
              const label =
                hit.cellName.trim() ||
                `Cell ${cellIndexLabel(state.cells, hit.cellId)}`
              return (
                <li key={hit.id}>
                  <button
                    type="button"
                    className={`find-hit${selected ? ' is-active' : ''}`}
                    role="option"
                    aria-selected={selected}
                    onClick={() => reveal(hit)}
                  >
                    <span className="find-hit-head">
                      <span className="mono find-hit-index">#{hit.indexLabel}</span>
                      <span className="find-hit-name">{label}</span>
                      <span className="find-hit-field muted">
                        {fieldLabel(hit.field)}
                        {hit.field !== 'name' ? ` · L${hit.line}` : ''}
                      </span>
                    </span>
                    <span className="find-hit-preview mono">
                      {hit.previewStart > 0
                        ? hit.preview.slice(0, hit.previewStart)
                        : null}
                      <mark>
                        {hit.preview.slice(hit.previewStart, hit.previewEnd)}
                      </mark>
                      {hit.preview.slice(hit.previewEnd)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}
