import type { ExplanationComment } from '../types'

/** Version prefix for `explanationCodeHash` so the algorithm can evolve. */
export const EXPLANATION_CODE_HASH_PREFIX = 'c1:' as const

/** Notion-inspired focus-audit fields. Seeded into empty explanations. */
export const EXPLANATION_SECTIONS = [
  'Purpose',
  'Inputs',
  'Outputs',
  'Dependencies',
  'Reasoning',
  'Assumptions',
  'Checks',
  'Caveats',
] as const

export type ExplanationSection = (typeof EXPLANATION_SECTIONS)[number]

/** Default Explain panel mode when opening / focusing a cell. */
export const DEFAULT_EXPLAIN_MODE = 'preview' as const

export type ExplainMode = 'edit' | 'preview'

/** Markdown template used when a cell has no explanation yet. */
export function emptyExplanationTemplate(): string {
  return EXPLANATION_SECTIONS.map((section) => `## ${section}\n\n`).join('').trimEnd() + '\n'
}

/** True when the doc is empty or still only the seeded headings. */
export function isBlankExplanation(text: string | undefined | null): boolean {
  if (!text || !text.trim()) return true
  const stripped = text
    .replace(/^##\s+\w[^\n]*\n*/gm, '')
    .replace(/\s+/g, '')
  return stripped.length === 0
}

/** Return template when missing/blank; otherwise keep the user's Markdown. */
export function ensureExplanation(text?: string | null): string {
  if (!text || isBlankExplanation(text)) return emptyExplanationTemplate()
  return text
}

/**
 * Stable fingerprint of cell source for explanation staleness.
 * FNV-1a 32-bit, hex, prefixed with {@link EXPLANATION_CODE_HASH_PREFIX}.
 */
export function hashCellCode(code: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < code.length; i++) {
    h ^= code.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `${EXPLANATION_CODE_HASH_PREFIX}${(h >>> 0).toString(16).padStart(8, '0')}`
}

/** Hash to store when an explanation is written / audited against `code`. */
export function linkedExplanationCodeHash(
  code: string,
  explanation: string | undefined | null,
): string | undefined {
  if (isBlankExplanation(explanation)) return undefined
  return hashCellCode(code)
}

/**
 * True when a filled explanation was linked to a different source revision.
 * Blank docs and cells with no stored hash are not stale (no baseline yet).
 */
export function isExplanationStale(cell: {
  code: string
  explanation: string
  explanationCodeHash?: string | null
}): boolean {
  if (isBlankExplanation(cell.explanation)) return false
  const linked = cell.explanationCodeHash
  if (!linked) return false
  return linked !== hashCellCode(cell.code)
}

export function createComment(body: string, author: ExplanationComment['author'] = 'user'): ExplanationComment {
  return {
    id: `cmt_${Math.random().toString(36).slice(2, 9)}`,
    body: body.trim(),
    createdAt: Date.now(),
    author,
  }
}

/**
 * Lightweight Markdown → safe HTML for purpose docs.
 * Supports ATX headings (#–####), paragraphs, unordered lists, fenced code,
 * GFM/pipe tables, links, inline code, **bold**, and *italic*. Escapes HTML
 * first so raw tags in explanations cannot inject markup.
 */
export function renderExplanationHtml(markdown: string): string {
  const source = markdown.replace(/\r\n/g, '\n')
  if (!source.trim()) {
    return '<p class="explain-p muted">Empty explanation.</p>'
  }

  const lines = source.split('\n')
  const html: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    if (!line.trim()) {
      i += 1
      continue
    }

    const fence = line.match(/^```([\w-]*)\s*$/)
    if (fence) {
      const lang = fence[1]
      const body: string[] = []
      i += 1
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        body.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1 // closing fence
      const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : ''
      html.push(
        `<pre class="explain-pre"${langAttr}><code class="explain-code">${escapeHtml(body.join('\n'))}</code></pre>`,
      )
      continue
    }

    const heading = line.match(/^(#{1,4})\s+(.+?)\s*$/)
    if (heading) {
      const level = Math.min(heading[1].length + 1, 5) // # → h2 … #### → h5
      html.push(`<h${level} class="explain-h">${inlineMd(escapeHtml(heading[2]))}</h${level}>`)
      i += 1
      continue
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = []
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const item = lines[i].replace(/^\s*[-*]\s+/, '')
        items.push(`<li>${inlineMd(escapeHtml(item))}</li>`)
        i += 1
      }
      html.push(`<ul class="explain-ul">${items.join('')}</ul>`)
      continue
    }

    // GFM pipe table: header row + delimiter row (| --- | :---: | ---: |).
    if (isPipeTableStart(lines, i)) {
      const headerCells = splitPipeRow(lines[i])
      const aligns = splitPipeRow(lines[i + 1]).map(parseAlign)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && isPipeTableRow(lines[i])) {
        bodyRows.push(splitPipeRow(lines[i]))
        i += 1
      }
      html.push(renderPipeTable(headerCells, aligns, bodyRows))
      continue
    }

    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^```/.test(lines[i]) &&
      !isPipeTableStart(lines, i)
    ) {
      para.push(escapeHtml(lines[i].trim()))
      i += 1
    }
    html.push(`<p class="explain-p">${inlineMd(para.join('<br />'))}</p>`)
  }

  return html.join('\n') || '<p class="explain-p muted">Empty explanation.</p>'
}

/** True when `lines[index]` is a header row followed by a GFM delimiter row. */
function isPipeTableStart(lines: string[], index: number): boolean {
  if (index + 1 >= lines.length) return false
  if (!isPipeTableRow(lines[index])) return false
  return isPipeDelimiterRow(lines[index + 1])
}

/** A pipe-table row has at least one `|` and is not a bare list marker. */
function isPipeTableRow(line: string): boolean {
  if (!line.trim() || !line.includes('|')) return false
  // Avoid treating ordinary paragraphs that happen to mention "|" alone.
  return /^\s*\|/.test(line) || /\|.+\|/.test(line)
}

/** Delimiter cells look like ---, :---, ---:, or :---: */
function isPipeDelimiterRow(line: string): boolean {
  if (!isPipeTableRow(line)) return false
  const cells = splitPipeRow(line)
  return cells.length > 0 && cells.every((cell) => /^:?-{1,}:?$/.test(cell))
}

function splitPipeRow(line: string): string[] {
  let row = line.trim()
  if (row.startsWith('|')) row = row.slice(1)
  if (row.endsWith('|')) row = row.slice(0, -1)
  return row.split('|').map((cell) => cell.trim())
}

type CellAlign = 'left' | 'center' | 'right' | ''

function parseAlign(cell: string): CellAlign {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  if (left) return 'left'
  return ''
}

function renderPipeTable(header: string[], aligns: CellAlign[], body: string[][]): string {
  const colCount = Math.max(header.length, aligns.length, ...body.map((row) => row.length), 0)

  const headCells = Array.from({ length: colCount }, (_, col) => {
    const align = aligns[col] ?? ''
    const style = align ? ` style="text-align:${align}"` : ''
    const text = inlineMd(escapeHtml(header[col] ?? ''))
    return `<th${style}>${text}</th>`
  }).join('')

  const bodyHtml = body
    .map((row) => {
      const cells = Array.from({ length: colCount }, (_, col) => {
        const align = aligns[col] ?? ''
        const style = align ? ` style="text-align:${align}"` : ''
        const text = inlineMd(escapeHtml(row[col] ?? ''))
        return `<td${style}>${text}</td>`
      }).join('')
      return `<tr>${cells}</tr>`
    })
    .join('')

  return [
    '<div class="explain-table-scroll">',
    '<table class="explain-table">',
    `<thead><tr>${headCells}</tr></thead>`,
    bodyHtml ? `<tbody>${bodyHtml}</tbody>` : '',
    '</table>',
    '</div>',
  ].join('')
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Inline Markdown on already-escaped text (so tags we emit stay intact). */
function inlineMd(text: string): string {
  // Inline code first so emphasis markers inside backticks stay literal.
  let out = text.replace(/`([^`]+)`/g, '<code class="explain-inline-code">$1</code>')
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label, href) => {
    return `<a class="explain-a" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`
  })
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
  return out
}
