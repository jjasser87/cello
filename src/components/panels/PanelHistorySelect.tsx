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
}

/**
 * Compact history control for helper panels (Plot / Console / Data).
 * Lives at the bottom of the panel chrome — browse via select; Revert
 * restores that point and deletes newer entries for the cell.
 */
export function PanelHistorySelect({
  ariaLabel,
  options,
  value,
  onSelect,
  onRevert,
  canRevert,
  revertTitle,
}: PanelHistorySelectProps) {
  if (options.length === 0) return null

  return (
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
        onClick={onRevert}
      >
        Revert
      </button>
    </div>
  )
}
