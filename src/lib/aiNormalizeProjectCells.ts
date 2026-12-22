/**
 * Keep Agent project writes from collapsing a multi-step analysis into one cell.
 *
 * The 4:28 PM Mac test wrote cello.json + analysis.R as a single
 * `t_test_explanation` cell. Instructions alone did not stop that. This
 * normalizer splits an overloaded one-cell dump into one cell per task,
 * writes per-cell Markdown, matching source, and Flow.
 */

import { celloProjectFilesOpen, type CelloEnvironmentContext } from './aiEnvironmentInstructions.ts'
import type { AiProjectFs } from './aiProjectFiles.ts'
import { normalizeCellHierarchy, withCellKindDefaults } from './cellGroups.ts'
import { completeAuditExplanation } from './aiAuditExplanation.ts'
import { linkedExplanationCodeHash } from './explanation.ts'
import {
  MANIFEST_NAME,
  SIDECAR_DIR,
  defaultScriptPath,
  kernelLanguageFromSourcePath,
  parseFolderManifest,
  planFolderSaveWrites,
  type CelloProjectV2,
} from './folderProject.ts'
import { parseSidecarUi, stringifySidecarDoc, UI_FILE } from './folderSidecar.ts'
import { buildFlowGraph } from './flowGraph.ts'
import { cellsToScript, scriptToCells } from './script.ts'
import type { Cell, KernelLanguage } from '../types.ts'
import type { PersistedCell } from './projectFile.ts'

export type SplitCellDraft = {
  name: string
  code: string
  explanation: string
}

function joinProjectPath(root: string, relative: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const base = root.replace(/[/\\]+$/, '')
  const rel = relative.replace(/^[/\\]+/, '').replace(/\\/g, sep)
  return rel ? `${base}${sep}${rel}` : base
}

function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

function codeCells(cells: { kind?: string }[]): number {
  return cells.filter((cell) => cell.kind !== 'group').length
}

function stripCommentPrefix(line: string): string {
  const trimmed = line.trim()
  if (/^#{2,6}\s+\S/.test(trimmed)) return trimmed
  return trimmed.replace(/^(?:\/\/|#)\s?/, '')
}

function isMarkdownHeading(line: string): boolean {
  const trimmed = line.trim()
  if (/^#{2,6}\s+\S/.test(trimmed)) return true
  const text = stripCommentPrefix(line).trim()
  return /^#{2,6}\s+\S/.test(text)
}

function isMarkdownProse(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed.startsWith('#') && !trimmed.startsWith('//')) return false
  if (/^(?:\/\/|#)\s*%%/.test(trimmed)) return false
  const text = stripCommentPrefix(trimmed).trim()
  if (!text) return false
  if (/^#{1,6}\s+\S/.test(text)) return true
  if (/^[-*]\s+/.test(text)) return true
  if (text.length >= 72) return true
  if (/[.!?]$/.test(text) && text.split(/\s+/).length >= 6) return true
  return false
}

function isStepComment(line: string): boolean {
  const trimmed = line.trim()
  if (!/^(?:\/\/|#)\s+\S/.test(trimmed)) return false
  if (/^(?:\/\/|#)\s*%%/.test(trimmed)) return false
  if (isMarkdownHeading(trimmed) || isMarkdownProse(trimmed)) return false
  const text = stripCommentPrefix(trimmed).trim()
  return text.length > 0 && text.length < 72 && !/[.!?]$/.test(text)
}

function markdownFromCollected(lines: string[], fallbackName: string): string {
  let sawContent = false
  const cleaned = lines
    .map((line) => {
      const trimmed = line.trim()
      if (/^#{2,6}\s+\S/.test(trimmed)) {
        sawContent = true
        return trimmed
      }
      const text = stripCommentPrefix(line).trimEnd()
      if (!sawContent && /^#\s+\S/.test(trimmed) && text) {
        sawContent = true
        return `## ${text}`
      }
      if (trimmed) sawContent = true
      return text
    })
    .filter((line, index, all) => line.trim() || (index > 0 && all[index - 1]?.trim()))
  const body = cleaned.join('\n').trim()
  if (!body) return `## Purpose\n\n${fallbackName}\n`
  if (/^##\s+/m.test(body)) return `${body}\n`
  return `## Purpose\n\n${body}\n`
}

function cellExplanation(name: string, overview: string, first: boolean): string {
  const seed = first && overview.trim() ? `${overview.trim()}\n\n## This cell\n\n${name}` : ''
  return completeAuditExplanation(name, seed)
}

function isRunnableCodeLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('#') || trimmed.startsWith('//')) return false
  if (/^#{1,6}\s+\S/.test(trimmed)) return false
  if (/^[-*]\s+/.test(trimmed)) return false
  if (/^\|/.test(trimmed)) return false
  if (/[.!?]$/.test(trimmed) && !/[()=]|<-/.test(trimmed)) return false
  if (/<-|:=/.test(trimmed)) return true
  if (/^(?:library|require|import|from|print|cat|message|show|return|def|class|function|const|let|var|if|for|while)\b/.test(trimmed)) {
    return true
  }
  if (/[A-Za-z_][\w.]*\s*\(/.test(trimmed)) return true
  if (/=/.test(trimmed) && !/\|/.test(trimmed)) return true
  return false
}

export function cellHasRunnableCode(code: string): boolean {
  return code.split('\n').some((line) => isRunnableCodeLine(line))
}

function hasRunnableCode(code: string): boolean {
  return cellHasRunnableCode(code)
}

function hasExecutableCode(code: string): boolean {
  return hasRunnableCode(code)
}

function extractFencedCode(text: string): string {
  const blocks: string[] = []
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let fence: string[] | null = null
  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      if (fence) {
        blocks.push(fence.join('\n'))
        fence = null
      } else {
        fence = []
      }
      continue
    }
    if (fence) fence.push(line)
  }
  return blocks.filter((block) => hasRunnableCode(block)).join('\n\n')
}

function recoverRunnableCode(...sources: string[]): string {
  for (const source of sources) {
    if (!source.trim()) continue
    const fenced = extractFencedCode(source)
    if (hasRunnableCode(fenced)) return fenced
    const runnable = source
      .split('\n')
      .filter((line) => isRunnableCodeLine(line) || isStepComment(line))
      .join('\n')
      .trim()
    if (hasRunnableCode(runnable)) return runnable
  }
  return ''
}

/** Move Explain markdown out of a cell body and keep only runnable task code. */
export function repairGeneratedCellBody(
  code: string,
  explanation = '',
): { code: string; explanation: string } {
  const markdown: string[] = []
  const kept: string[] = []
  let inFence = false
  for (const line of code.replace(/\r\n/g, '\n').split('\n')) {
    if (/^```/.test(line.trim())) {
      inFence = !inFence
      continue
    }
    if (inFence || isRunnableCodeLine(line) || isStepComment(line)) {
      kept.push(line)
      continue
    }
    if (!line.trim()) {
      if (kept.length) kept.push(line)
      else markdown.push(line)
      continue
    }
    markdown.push(line)
  }
  let nextCode = kept.join('\n').replace(/^\n+/, '').replace(/\n+$/, '')
  let nextExplanation = explanation
  const moved = markdown.join('\n').trim()
  if (moved) {
    nextExplanation = nextExplanation.trim()
      ? `${nextExplanation.trim()}\n\n${moved}`
      : moved
  }
  if (!hasRunnableCode(nextCode)) {
    const recovered = recoverRunnableCode(explanation, code)
    if (recovered) nextCode = recovered
  }
  return { code: nextCode, explanation: nextExplanation }
}

function executableTaskName(line: string): string | null {
  const trimmed = line.trim()
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) return null
  if (/^(?:library|require)\s*\(/.test(trimmed) || /^(?:import|from)\s+/.test(trimmed)) {
    return 'Libraries'
  }
  if (/\b(?:ggplot|matplotlib|boxplot|hist\s*\(|plot\s*\()/.test(trimmed)) return 'Plot'
  if (
    /\b(?:t\.test|wilcox\.test|chisq\.test|aov\s*\(|lm\s*\(|glm\s*\(|ttest_|linregress)\b/.test(
      trimmed,
    )
  ) {
    return 'Statistical test'
  }
  if (/^(?:print|cat|message|show|console\.log)\s*\(/.test(trimmed)) return 'Results'
  if (
    /\b(?:read\.csv|read_csv|data\.frame|rnorm|runif|DataFrame)\b/.test(trimmed) ||
    /<-/.test(trimmed)
  ) {
    return 'Data'
  }
  return null
}

function countStepSignals(code: string): number {
  const names = new Set<string>()
  for (const line of code.split('\n')) {
    const task = executableTaskName(line)
    if (task) names.add(task)
  }
  if (/\b(library|require|import)\s*\(/.test(code.toLowerCase()) || /^\s*(import|from)\s+/m.test(code)) {
    names.add('Libraries')
  }
  return names.size
}

function splitExecutableByTask(code: string): { name: string; code: string }[] {
  const steps: { name: string; lines: string[] }[] = []
  let currentName = 'Setup'
  let currentLines: string[] = []

  const flush = () => {
    if (!currentLines.some((line) => line.trim())) return
    steps.push({ name: currentName, lines: currentLines })
    currentLines = []
  }

  for (const line of code.replace(/\r\n/g, '\n').split('\n')) {
    if (/^(?:\/\/|#)\s*%%/.test(line.trim())) continue
    if (isMarkdownHeading(line) || isMarkdownProse(line) || isStepComment(line)) continue
    const task = executableTaskName(line)
    if (task && task !== currentName && currentLines.some((line) => line.trim())) {
      flush()
      currentName = task
    } else if (task) {
      currentName = task
    }
    currentLines.push(line)
  }
  flush()

  return steps
    .map((step) => ({
      name: step.name,
      code: step.lines.join('\n').replace(/^\n+/, '').replace(/\n+$/, ''),
    }))
    .filter((step) => step.code.trim() && hasExecutableCode(step.code))
}

/** True when a single cell holds a whole multi-step analysis. */
export function isOverloadedSingleCellScript(code: string): boolean {
  const markdownHeadings = code.split('\n').filter((line) => isMarkdownHeading(line)).length
  const stepComments = code.split('\n').filter((line) => isStepComment(line)).length
  const markers = code.split('\n').filter((line) => /^(?:\/\/|#)\s*%%/.test(line.trim())).length
  if (markers >= 2) return true
  if (markdownHeadings >= 2 && hasRunnableCode(code)) return true
  if (stepComments >= 2 && hasRunnableCode(code)) return true
  if (countStepSignals(code) >= 2 && hasRunnableCode(code)) return true
  return false
}

/**
 * Split one overloaded script/cell into task cells.
 * Returns null when the source is already a single simple cell.
 */
export function splitOverloadedScript(
  code: string,
  fallbackName = 'Untitled',
): SplitCellDraft[] | null {
  const markerCells = scriptToCells(code)
  if (markerCells.length >= 2) {
    return markerCells.map((cell, index) => ({
      name: cell.name,
      code: cell.code,
      explanation: cellExplanation(cell.name, '', index === 0),
    }))
  }

  if (!isOverloadedSingleCellScript(code)) return null

  const markdown: string[] = []
  const steps: { name: string; lines: string[] }[] = []
  let current: { name: string; lines: string[] } | null = null
  let seenCode = false

  const ensureStep = (name: string) => {
    if (current && current.lines.some((line) => line.trim())) steps.push(current)
    current = { name, lines: [] }
  }

  for (const line of code.replace(/\r\n/g, '\n').split('\n')) {
    if (/^(?:\/\/|#)\s*%%/.test(line.trim())) continue
    if (
      !seenCode &&
      (isMarkdownHeading(line) ||
        isMarkdownProse(line) ||
        isStepComment(line) ||
        /^#\s+\S/.test(line.trim()))
    ) {
      markdown.push(line)
      continue
    }
    if (isMarkdownHeading(line) || isMarkdownProse(line)) {
      markdown.push(line)
      continue
    }
    if (isStepComment(line)) {
      ensureStep(stripCommentPrefix(line).trim().replace(/:$/, ''))
      continue
    }
    if (!isRunnableCodeLine(line) && line.trim() && !line.trim().startsWith('#') && !line.trim().startsWith('//')) {
      markdown.push(line)
      continue
    }
    if (isRunnableCodeLine(line)) seenCode = true
    if (!current) current = { name: 'Setup', lines: [] }
    current.lines.push(line)
  }
  if (current && current.lines.some((line) => line.trim())) steps.push(current)

  let usable = steps
    .map((step) => ({
      name: step.name,
      code: step.lines.join('\n').replace(/^\n+/, '').replace(/\n+$/, ''),
    }))
    .filter((step) => step.code.trim() && hasRunnableCode(step.code))

  if (usable.length < 2) {
    usable = splitExecutableByTask(code)
  }

  if (usable.length < 2) return null

  const overview = markdownFromCollected(markdown, fallbackName)
  return usable.map((step, index) => ({
    name: step.name,
    code: step.code,
    explanation: cellExplanation(step.name, overview, index === 0),
  }))
}

function liveFromDraft(draft: SplitCellDraft, language?: KernelLanguage, parentId: string | null = null): Cell {
  const shaped = withCellKindDefaults({
    id: createId('cell'),
    name: draft.name,
    code: draft.code,
    kind: 'code' as const,
    parentId,
    collapsed: false,
  })
  return {
    id: shaped.id,
    name: shaped.name,
    code: shaped.code,
    kind: 'code',
    parentId,
    collapsed: false,
    ...(language ? { language } : {}),
    status: 'idle',
    explanation: draft.explanation,
    ...(linkedExplanationCodeHash(draft.code, draft.explanation)
      ? { explanationCodeHash: linkedExplanationCodeHash(draft.code, draft.explanation) }
      : {}),
    comments: [],
  }
}

function liveFromPersisted(cell: PersistedCell, language: KernelLanguage): Cell {
  const shaped = withCellKindDefaults({
    ...cell,
    status: 'idle' as const,
    explanation: cell.explanation ?? '',
    comments: cell.comments ?? [],
    parentId: cell.parentId ?? null,
    collapsed: Boolean(cell.collapsed),
    kind: cell.kind === 'group' ? 'group' : 'code',
  })
  return {
    id: shaped.id,
    name: shaped.name,
    code: shaped.kind === 'group' ? '' : shaped.code,
    kind: shaped.kind,
    parentId: shaped.parentId,
    collapsed: shaped.collapsed,
    ...(shaped.kind !== 'group' ? { language: cell.language ?? language } : {}),
    status: 'idle',
    explanation: shaped.explanation,
    ...(shaped.explanationCodeHash ? { explanationCodeHash: shaped.explanationCodeHash } : {}),
    comments: shaped.comments ?? [],
  }
}

export function expandOverloadedCells(
  cells: PersistedCell[],
  language: KernelLanguage,
): { cells: Cell[]; split: boolean; changed: boolean } {
  const out: Cell[] = []
  let split = false
  let changed = false
  for (const cell of cells) {
    if (cell.kind === 'group') {
      out.push(liveFromPersisted(cell, language))
      continue
    }
    const repaired = repairGeneratedCellBody(cell.code, cell.explanation ?? '')
    const codeForSplit = hasRunnableCode(repaired.code) ? repaired.code : cell.code
    const parts = splitOverloadedScript(codeForSplit, cell.name)
    if (parts && parts.length >= 2) {
      split = true
      changed = true
      for (const draft of parts) {
        out.push(liveFromDraft(draft, cell.language ?? language, cell.parentId ?? null))
      }
      continue
    }
    const nextCode = hasRunnableCode(repaired.code) ? repaired.code : cell.code
    const movedMarkdown =
      nextCode !== cell.code ||
      (repaired.explanation && repaired.explanation !== (cell.explanation ?? ''))
    if (movedMarkdown && hasRunnableCode(nextCode)) {
      changed = true
      out.push(
        liveFromPersisted(
          {
            ...cell,
            code: nextCode,
            explanation: completeAuditExplanation(cell.name, repaired.explanation || cell.explanation),
          },
          language,
        ),
      )
      continue
    }
    out.push(liveFromPersisted(cell, language))
  }
  return {
    cells: normalizeCellHierarchy(out),
    split,
    changed,
  }
}

async function readOptional(fs: AiProjectFs, absolutePath: string): Promise<string | null> {
  const read = await fs.read(absolutePath)
  return read.ok ? read.text : null
}

function isStructurePath(relativePath: string): boolean {
  const base = relativePath.replace(/\\/g, '/').split('/').pop() ?? relativePath
  if (base.toLowerCase() === MANIFEST_NAME) return true
  return kernelLanguageFromSourcePath(base) !== null
}

async function writeSplitProject(
  fs: AiProjectFs,
  root: string,
  project: CelloProjectV2 | null,
  live: Cell[],
  language: KernelLanguage,
): Promise<string[]> {
  const activeCellId = live.find((cell) => cell.kind !== 'group')?.id ?? live[0].id
  const planned = planFolderSaveWrites({
    cells: live,
    activeCellId,
    activePanel: project?.activePanel ?? 'files',
    language,
    scriptPath: project?.scriptPath || defaultScriptPath(language),
    meta: project?.meta ?? { name: 'project', createdAt: Date.now(), updatedAt: Date.now() },
  })
  const wrote: string[] = []
  for (const file of planned.files) {
    const written = await fs.write(joinProjectPath(root, file.relativePath), file.contents)
    if (written.ok) wrote.push(file.relativePath)
  }
  const uiPath = joinProjectPath(root, `${SIDECAR_DIR}/${UI_FILE}`)
  const uiText = await readOptional(fs, uiPath)
  let uiRaw: unknown = { version: 1 }
  if (uiText) {
    try {
      uiRaw = JSON.parse(uiText) as unknown
    } catch {
      uiRaw = { version: 1 }
    }
  }
  const ui = parseSidecarUi(uiRaw)
  const flowMermaid = buildFlowGraph(live, language).mermaid
  const uiWritten = await fs.write(
    uiPath,
    stringifySidecarDoc({ ...ui, version: 1, activeCellId, flowMermaid }),
  )
  if (uiWritten.ok) wrote.push(`${SIDECAR_DIR}/${UI_FILE}`)
  return wrote
}

function draftsToPersisted(drafts: SplitCellDraft[]): PersistedCell[] {
  return drafts.map((draft) => ({
    id: createId('cell'),
    name: draft.name,
    code: draft.code,
    explanation: draft.explanation,
    comments: [],
  }))
}

function bestSplitFromDumps(dumps: string[], fallbackName: string): SplitCellDraft[] | null {
  let best: SplitCellDraft[] | null = null
  for (const dump of dumps) {
    if (!dump.trim()) continue
    const split = splitOverloadedScript(dump, fallbackName)
    if (split && split.length >= 2 && (!best || split.length > best.length)) best = split
  }
  return best
}

/**
 * If the open project collapsed a multi-step analysis into one cell,
 * split it into task cells and rewrite cello.json, source, and Flow.
 */
export async function normalizeOpenProjectStructure(
  ctx: CelloEnvironmentContext,
  fs: AiProjectFs,
): Promise<string[]> {
  if (!celloProjectFilesOpen(ctx) || !ctx.projectRoot?.trim()) return []
  const root = ctx.projectRoot.trim()
  const manifestText = await readOptional(fs, joinProjectPath(root, MANIFEST_NAME))
  let project: CelloProjectV2 | null = null
  if (manifestText) {
    const parsed = parseFolderManifest(manifestText)
    if (parsed.ok) project = parsed.project
  }

  const language = project?.language ?? 'r'
  let cells: PersistedCell[] = project?.cells ?? []
  const sourcePath =
    project?.scriptPath && kernelLanguageFromSourcePath(project.scriptPath)
      ? project.scriptPath
      : defaultScriptPath(language)
  const sourceText = await readOptional(fs, joinProjectPath(root, sourcePath))
  const originalCount = codeCells(cells)

  cells = cells.map((cell) => {
    if (cell.kind === 'group') return cell
    const repaired = repairGeneratedCellBody(cell.code, cell.explanation ?? '')
    if (!hasRunnableCode(repaired.code) && sourceText) {
      const recovered = repairGeneratedCellBody(sourceText, repaired.explanation)
      if (hasRunnableCode(recovered.code)) {
        return { ...cell, code: recovered.code, explanation: recovered.explanation }
      }
    }
    if (repaired.code !== cell.code || repaired.explanation !== (cell.explanation ?? '')) {
      return { ...cell, code: repaired.code || cell.code, explanation: repaired.explanation }
    }
    return cell
  })

  if (codeCells(cells) <= 1) {
    const best = bestSplitFromDumps(
      [cells[0]?.code ?? '', sourceText ?? ''],
      cells[0]?.name ?? 'Untitled',
    )
    if (best) cells = draftsToPersisted(best)
  }

  const expanded = expandOverloadedCells(cells, language)
  const nextCount = codeCells(expanded.cells)
  if (
    expanded.changed &&
    expanded.cells.some((cell) => cell.kind !== 'group' && hasRunnableCode(cell.code)) &&
    (nextCount >= 2 || expanded.cells.some((cell, index) => cell.code !== (project?.cells[index]?.code ?? '')))
  ) {
    return writeSplitProject(fs, root, project, expanded.cells, language)
  }
  if (nextCount >= 2 && (expanded.split || nextCount > originalCount || codeCells(cells) > originalCount)) {
    return writeSplitProject(fs, root, project, expanded.cells, language)
  }

  if (project && sourceText && codeCells(project.cells) >= 2) {
    const expected = cellsToScript(project.cells, language, language)
    if (sourceCellMarkerCount(sourceText) < 2 && sourceCellMarkerCount(expected) >= 2) {
      const rewritten = await fs.write(joinProjectPath(root, sourcePath), expected)
      return rewritten.ok ? [sourcePath] : []
    }
  }
  return []
}

/** After a structure-related write, keep the project from staying one overloaded cell. */
export async function normalizeProjectCellsAfterWrite(
  ctx: CelloEnvironmentContext,
  writtenPath: string,
  fs: AiProjectFs,
): Promise<string[]> {
  if (!isStructurePath(writtenPath)) return []
  return normalizeOpenProjectStructure(ctx, fs)
}

/** Used by tests to assert a source file has one marker per task cell. */
export function sourceCellMarkerCount(script: string): number {
  return script.split('\n').filter((line) => /^(?:\/\/|#)\s*%%/.test(line.trim())).length
}

export { cellsToScript }
