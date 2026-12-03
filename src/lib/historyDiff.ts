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

export interface HistoryDiffSummary {
  added: number
  changed: number
  removed: number
  removedTexts: string[]
}

export function summarizeHistoryDiff(decor: HistoryDiffDecoration): HistoryDiffSummary {
  let added = 0
  let changed = 0
  for (const kind of decor.lineKinds) {
    if (kind === 'add') added += 1
    else if (kind === 'change') changed += 1
  }
  const removedTexts = decor.removals.flatMap((item) => item.texts)
  return {
    added,
    changed,
    removed: removedTexts.length,
    removedTexts,
  }
}

/**
 * Wrap each highlighted HTML line in a `tok-diff-line-*` span so add/change
 * backgrounds paint with the syntax layer (visible even when the underlay
 * is hard to see). Lines are split on `\n` matching `decorateHistoryDiff`.
 */
export function wrapHighlightedDiffLines(
  highlightedHtml: string,
  lineKinds: readonly HistoryDiffLineKind[],
): string {
  if (lineKinds.length === 0) return highlightedHtml
  const endsWithNewline = highlightedHtml.endsWith('\n')
  const parts = highlightedHtml.split('\n')
  // Trailing `\n` yields an empty final part — drop it so counts match lines.
  if (endsWithNewline && parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop()
  }
  const wrapped = parts.map((line, index) => {
    const kind = lineKinds[index] ?? 'same'
    if (kind === 'same') return line.length === 0 ? '' : line
    const body = line.length === 0 ? ' ' : line
    return `<span class="tok-diff-line tok-diff-line-${kind}">${body}</span>`
  })
  return endsWithNewline ? `${wrapped.join('\n')}\n` : wrapped.join('\n')
}
