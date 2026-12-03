import type { HistoryCodeDiff } from '../types.ts'
import { diffLines } from './diff.ts'

export type { HistoryCodeDiff }

export type HistoryDiffLineKind = 'same' | 'add' | 'change'

export interface HistoryDiffRemoval {
  /** 0-based index in the restored document; `lineCount` means EOF. */
  beforeLine: number
  texts: string[]
}

/** Line backgrounds + removal anchors for the restored (after) document. */
export interface HistoryDiffDecoration {
  lineKinds: HistoryDiffLineKind[]
  removals: HistoryDiffRemoval[]
}

/**
 * Build editor decorations: what changed in `after` relative to `before`
 * (the live editor content at the moment of the history pick).
 */
export function decorateHistoryDiff(before: string, after: string): HistoryDiffDecoration {
  const lines = diffLines(before, after)
  const lineKinds: HistoryDiffLineKind[] = []
  const removals: HistoryDiffRemoval[] = []
  let pendingRemoves: string[] = []
  let afterIdx = 0

  const flushRemoves = () => {
    if (pendingRemoves.length === 0) return
    removals.push({ beforeLine: afterIdx, texts: pendingRemoves })
    pendingRemoves = []
  }

  for (const line of lines) {
    if (line.type === 'remove') {
      pendingRemoves.push(line.text)
      continue
    }
    if (line.type === 'add') {
      if (pendingRemoves.length > 0) {
        // Pair remove→add as a changed line; leftover deletes flush later.
        pendingRemoves.shift()
        lineKinds.push('change')
      } else {
        lineKinds.push('add')
      }
      afterIdx += 1
      continue
    }
    flushRemoves()
    lineKinds.push('same')
    afterIdx += 1
  }
  flushRemoves()

  const afterLineCount = after.replace(/\r\n/g, '\n').split('\n').length
  // Guard empty-string edge: split('\n') → [''] (one visual line).
  if (lineKinds.length === 0 && afterLineCount > 0) {
    return { lineKinds: Array.from({ length: afterLineCount }, () => 'same'), removals }
  }
  return { lineKinds, removals }
}

/** Null when restore would not change the editor source. */
export function historyCodeDiffFromRestore(
  cellId: string,
  before: string,
  after: string | null | undefined,
): HistoryCodeDiff | null {
  if (after == null) return null
  if (before === after) return null
  return { cellId, before, after }
}
