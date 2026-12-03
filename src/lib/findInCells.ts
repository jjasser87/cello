import { cellIndexLabel, isGroupCell } from './cellGroups.ts'
import type { Cell } from '../types.ts'

/** Where a find hit came from within a cell. */
export type FindField = 'name' | 'code' | 'explanation'

export interface FindHit {
  /** Stable id for list keys: cell + field + start. */
  id: string
  cellId: string
  cellName: string
  /** Display index like `2` or `1.2`. */
  indexLabel: string
  field: FindField
  /** Absolute offset in the searched field text. */
  start: number
  end: number
  /** 1-based line for code/explanation; 1 for name. */
  line: number
  /** Single-line preview with the match nearby. */
  preview: string
  /** Start offset of the match within `preview`. */
  previewStart: number
  /** End offset of the match within `preview`. */
  previewEnd: number
}

export interface FindInCellsOptions {
  /** Case-insensitive when true (default). */
  ignoreCase?: boolean
  /** Cap total hits (default 200). */
  limit?: number
  /** Include explanation markdown (default true). */
  includeExplanation?: boolean
  /** Skip group/stage cells for code search (default true — groups have no runnable source). */
  skipGroupCode?: boolean
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1
  const end = Math.min(offset, text.length)
  for (let i = 0; i < end; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1
  }
  return line
}

function lineBounds(text: string, offset: number): { lineStart: number; lineEnd: number } {
  let lineStart = offset
  while (lineStart > 0 && text.charCodeAt(lineStart - 1) !== 10) lineStart -= 1
  let lineEnd = offset
  while (lineEnd < text.length && text.charCodeAt(lineEnd) !== 10) lineEnd += 1
  return { lineStart, lineEnd }
}

function buildPreview(
  text: string,
  start: number,
  end: number,
): { preview: string; previewStart: number; previewEnd: number } {
  const { lineStart, lineEnd } = lineBounds(text, start)
  const raw = text.slice(lineStart, lineEnd)
  const matchStart = start - lineStart
  const matchEnd = Math.min(end, lineEnd) - lineStart
  const maxLen = 96
  if (raw.length <= maxLen) {
    return { preview: raw, previewStart: matchStart, previewEnd: matchEnd }
  }
  const pad = 28
  let from = Math.max(0, matchStart - pad)
  let to = Math.min(raw.length, matchEnd + pad)
  if (to - from < maxLen) {
    to = Math.min(raw.length, from + maxLen)
    from = Math.max(0, to - maxLen)
  }
  const prefix = from > 0 ? '…' : ''
  const suffix = to < raw.length ? '…' : ''
  const slice = raw.slice(from, to)
  return {
    preview: `${prefix}${slice}${suffix}`,
    previewStart: matchStart - from + prefix.length,
    previewEnd: matchEnd - from + prefix.length,
  }
}

function collectInField(
  cell: Cell,
  indexLabel: string,
  field: FindField,
  text: string,
  needle: string,
  ignoreCase: boolean,
  hits: FindHit[],
  limit: number,
): void {
  if (!needle || hits.length >= limit) return
  const hay = ignoreCase ? text.toLowerCase() : text
  const query = ignoreCase ? needle.toLowerCase() : needle
  let from = 0
  while (from <= hay.length && hits.length < limit) {
    const at = hay.indexOf(query, from)
    if (at < 0) break
    const end = at + needle.length
    const { preview, previewStart, previewEnd } = buildPreview(text, at, end)
    hits.push({
      id: `${cell.id}:${field}:${at}`,
      cellId: cell.id,
      cellName: cell.name,
      indexLabel,
      field,
      start: at,
      end,
      line: lineNumberAt(text, at),
      preview,
      previewStart,
      previewEnd,
    })
    from = at + Math.max(1, needle.length)
  }
}

/**
 * Search cell names, source, and explanations for `query`.
 * Returns hits in cell order (workspace array order), name → code → explanation.
 */
export function findInCells(
  cells: Cell[],
  query: string,
  options: FindInCellsOptions = {},
): FindHit[] {
  const needle = query.trim()
  if (!needle) return []

  const ignoreCase = options.ignoreCase !== false
  const limit = options.limit ?? 200
  const includeExplanation = options.includeExplanation !== false
  const skipGroupCode = options.skipGroupCode !== false
  const hits: FindHit[] = []

  for (const cell of cells) {
    if (hits.length >= limit) break
    const indexLabel = cellIndexLabel(cells, cell.id)
    collectInField(cell, indexLabel, 'name', cell.name, needle, ignoreCase, hits, limit)
    const searchCode = !(skipGroupCode && isGroupCell(cell))
    if (searchCode) {
      collectInField(cell, indexLabel, 'code', cell.code, needle, ignoreCase, hits, limit)
    }
    if (includeExplanation) {
      collectInField(
        cell,
        indexLabel,
        'explanation',
        cell.explanation ?? '',
        needle,
        ignoreCase,
        hits,
        limit,
      )
    }
  }

  return hits
}

export function fieldLabel(field: FindField): string {
  switch (field) {
    case 'name':
      return 'Name'
    case 'code':
      return 'Code'
    case 'explanation':
      return 'Explain'
  }
}
