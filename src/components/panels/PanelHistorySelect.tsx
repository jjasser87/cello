import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import {
  historyRevertConfirmCopy,
  type HistorySeriesKind,
} from '../../lib/panelRestore'

export interface PanelHistoryOption {
  id: string
  label: string
}

interface PanelHistorySelectProps {
  /** Accessible name for the <select>. */
  ariaLabel: string
  options: PanelHistoryOption[]
  value: string
  onSelect: (id: string) => void
  onRevert: () => void
  canRevert: boolean
  revertTitle: string
  /**
   * How many newer entries Revert would permanently delete for this cell.
   * When > 0, Revert asks for confirmation with a clear count.
   */
  discardCount: number
  /** Series kind — drives confirmation copy (code / plot / table / console). */
  seriesKind: HistorySeriesKind
}

/**
 * Compact history control for helper panels (Plot / Console / Data / Cells).
 * Lives at the bottom of the panel chrome — browse via select; Revert
 * restores that point and deletes newer entries for the cell (with confirm).
 */
export function PanelHistorySelect({
  ariaLabel,
  options,
  value,
  onSelect,
  onRevert,
  canRevert,
  revertTitle,
  discardCount,
  seriesKind,
}: PanelHistorySelectProps) {
  const [confirmOpen, setConfirmOpen] = useState(false)

  if (options.length === 0) return null

  const confirm = historyRevertConfirmCopy(seriesKind, Math.max(0, discardCount))

  const requestRevert = () => {
    if (!canRevert) return
    if (discardCount > 0) {
      setConfirmOpen(true)
      return
    }
    onRevert()
  }

  return (
    <>
      <div className="panel-history-bar" role="group" aria-label={ariaLabel}>
        <label className="panel-history-label">
          <span className="panel-history-caption muted">History</span>
          <select
            className="panel-history-select"
            aria-label={ariaLabel}
            value={value}
            onChange={(event) => onSelect(event.target.value)}
          >
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="history-revert-btn"
          disabled={!canRevert}
          title={revertTitle}
          onClick={requestRevert}
        >
          Revert
        </button>
      </div>
      {confirmOpen ? (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.body}
          confirmLabel={confirm.confirmLabel}
          onConfirm={() => {
            setConfirmOpen(false)
            onRevert()
          }}
          onCancel={() => setConfirmOpen(false)}
        />
      ) : null}
    </>
  )
}
