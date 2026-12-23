/**
 * Generic Agent tool: create or update a Cello project structure.
 *
 * Writes cells, per-cell Markdown, language source files, and Flow into the
 * open folder. Not tied to any one analysis (T-test or otherwise).
 */

import { celloProjectFilesOpen, type CelloEnvironmentContext } from './aiEnvironmentInstructions.ts'
import {
  NO_PROJECT_FILES_MESSAGE,
  defaultAiProjectFs,
  type AiFileToolResult,
  type AiProjectFs,
} from './aiProjectFiles.ts'
import { normalizeCellHierarchy, withCellKindDefaults } from './cellGroups.ts'
import {
  ensureExplanation,
  linkedExplanationCodeHash,
} from './explanation.ts'
import {
  MANIFEST_NAME,
  SIDECAR_DIR,
  createFolderManifest,
  defaultScriptPath,
  parseFolderManifest,
  planFolderSaveWrites,
  stringifyFolderManifest,
  type CelloProjectV2,
} from './folderProject.ts'
import { parseSidecarUi, stringifySidecarDoc, UI_FILE } from './folderSidecar.ts'
import { buildFlowGraph } from './flowGraph.ts'
import type { Cell, KernelLanguage } from '../types.ts'
import type { PersistedCell } from './projectFile.ts'
import {
  cellHasRunnableCode,
  expandOverloadedCells,
  repairGeneratedCellBody,
} from './aiNormalizeProjectCells.ts'
import {
  completeAuditExplanation,
  explanationUsesTemplateDefaults,
} from './aiAuditExplanation.ts'

const LANGUAGES: readonly KernelLanguage[] = ['r', 'python', 'julia', 'javascript']

export type ProjectStructureMode = 'replace' | 'update'

export type ProjectStructureCellInput = {
  id?: string
  name: string
  code: string
  explanation?: string
  language?: KernelLanguage
  stage?: string
}

export type ProjectStructureInput = {
  mode?: ProjectStructureMode
  language?: KernelLanguage
  cells: ProjectStructureCellInput[]
  /** Custom Flow Mermaid. Omit to auto-generate from the resulting cells. */
  flowMermaid?: string | null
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

function isLanguage(value: unknown): value is KernelLanguage {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value)
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function parseProjectStructureInput(
  raw: unknown,
): { ok: true; input: ProjectStructureInput } | { ok: false; error: string } {
  const rec = asRecord(raw)
  if (!rec) return { ok: false, error: 'Project structure must be an object.' }
  if (!Array.isArray(rec.cells) || rec.cells.length === 0) {
    return { ok: false, error: 'Provide at least one cell.' }
  }
  const cells: ProjectStructureCellInput[] = []
  for (const item of rec.cells) {
    const cell = asRecord(item)
    if (!cell) return { ok: false, error: 'Each cell must be an object.' }
    const name = typeof cell.name === 'string' ? cell.name.trim() : ''
    if (!name) return { ok: false, error: 'Each cell needs a name.' }
    if (typeof cell.code !== 'string') {
      return { ok: false, error: `Cell “${name}” needs a code string.` }
    }
    const next: ProjectStructureCellInput = { name, code: cell.code }
    if (typeof cell.id === 'string' && cell.id.trim()) next.id = cell.id.trim()
    if (typeof cell.explanation === 'string') next.explanation = cell.explanation
    if (isLanguage(cell.language)) next.language = cell.language
    if (typeof cell.stage === 'string' && cell.stage.trim()) next.stage = cell.stage.trim()
    cells.push(next)
  }
  const mode: ProjectStructureMode = rec.mode === 'update' ? 'update' : 'replace'
  const language = isLanguage(rec.language) ? rec.language : undefined
  let flowMermaid: string | null | undefined
  if (rec.flowMermaid === null) flowMermaid = null
  else if (typeof rec.flowMermaid === 'string') flowMermaid = rec.flowMermaid
  return { ok: true, input: { mode, language, cells, flowMermaid } }
}

function liveCell(partial: {
  id: string
  name: string
  code: string
  kind?: PersistedCell['kind']
  parentId?: string | null
  collapsed?: boolean
  language?: KernelLanguage
  explanation?: string
  comments?: PersistedCell['comments']
}): Cell {
  const shaped = withCellKindDefaults(partial)
  const explanation = ensureExplanation(partial.explanation)
  return {
    id: shaped.id,
    name: shaped.name,
    code: shaped.kind === 'group' ? '' : shaped.code,
    kind: shaped.kind,
    parentId: shaped.parentId,
    collapsed: shaped.collapsed,
    ...(shaped.kind !== 'group' && partial.language ? { language: partial.language } : {}),
    status: 'idle',
    explanation,
    ...(linkedExplanationCodeHash(shaped.code, explanation)
      ? { explanationCodeHash: linkedExplanationCodeHash(shaped.code, explanation) }
      : {}),
    comments: Array.isArray(partial.comments) ? partial.comments : [],
  }
}

function defaultExplanation(name: string, explanation?: string): string {
  return completeAuditExplanation(name, explanation)
}

function buildCellsFromInput(
  incoming: ProjectStructureCellInput[],
  existing: PersistedCell[],
  mode: ProjectStructureMode,
): Cell[] {
  const existingLive = existing.map((cell) => liveCell(cell))
  const byId = new Map(existingLive.map((cell) => [cell.id, cell]))
  const byName = new Map(
    existingLive.filter((cell) => cell.kind !== 'group').map((cell) => [cell.name, cell]),
  )

  const stageIds = new Map<string, string>()
  const built: Cell[] = []

  const ensureStage = (stage: string): string => {
    const found = stageIds.get(stage)
    if (found) return found
    const prior = existingLive.find((cell) => cell.kind === 'group' && cell.name === stage)
    const id = prior?.id ?? createId('group')
    stageIds.set(stage, id)
    built.push(
      liveCell({
        id,
        name: stage,
        code: '',
        kind: 'group',
        parentId: null,
        collapsed: false,
        explanation: prior?.explanation,
        comments: prior?.comments,
      }),
    )
    return id
  }

  for (const item of incoming) {
    const prior =
      (item.id && byId.get(item.id)) ||
      (mode === 'update' ? byName.get(item.name) : undefined)
    const parentId = item.stage ? ensureStage(item.stage) : null
    built.push(
      liveCell({
        id: prior?.id ?? item.id ?? createId('cell'),
        name: item.name,
        code: item.code,
        kind: 'code',
        parentId,
        language: item.language ?? prior?.language,
        explanation: defaultExplanation(item.name, item.explanation ?? prior?.explanation),
        comments: prior?.comments,
      }),
    )
  }

  if (mode === 'update') {
    const keep = new Set(built.map((cell) => cell.id))
    for (const cell of existingLive) {
      if (!keep.has(cell.id)) built.push(cell)
    }
  }

  return normalizeCellHierarchy(built)
}

async function readOptional(
  fs: AiProjectFs,
  absolutePath: string,
): Promise<string | null> {
  const read = await fs.read(absolutePath)
  return read.ok ? read.text : null
}

export async function applyProjectStructure(
  ctx: CelloEnvironmentContext,
  raw: unknown,
  fs: AiProjectFs = defaultAiProjectFs(),
): Promise<AiFileToolResult> {
  if (!celloProjectFilesOpen(ctx) || !ctx.projectRoot?.trim()) {
    return { ok: false, error: NO_PROJECT_FILES_MESSAGE }
  }
  const parsedInput = parseProjectStructureInput(raw)
  if (!parsedInput.ok) return parsedInput

  const root = ctx.projectRoot.trim()
  const manifestPath = joinProjectPath(root, MANIFEST_NAME)
  const existingText = await readOptional(fs, manifestPath)
  let existing: CelloProjectV2
  if (existingText) {
    const parsed = parseFolderManifest(existingText)
    if (!parsed.ok) return { ok: false, error: `Could not parse cello.json: ${parsed.error}` }
    existing = parsed.project
  } else {
    existing = createFolderManifest('project', parsedInput.input.language ?? 'r')
  }

  const language = parsedInput.input.language ?? existing.language
  const built = buildCellsFromInput(
    parsedInput.input.cells.map((cell) => {
      const repaired = repairGeneratedCellBody(cell.code, cell.explanation ?? '')
      return { ...cell, code: repaired.code, explanation: repaired.explanation }
    }),
    existing.cells,
    parsedInput.input.mode ?? 'replace',
  )
  const expanded = expandOverloadedCells(
    built.map((cell) => ({
      id: cell.id,
      name: cell.name,
      code: cell.code,
      kind: cell.kind,
      parentId: cell.parentId,
      collapsed: cell.collapsed,
      language: cell.language,
      explanation: cell.explanation,
      explanationCodeHash: cell.explanationCodeHash,
      comments: cell.comments,
    })),
    language,
  )
  const cells = expanded.split || expanded.changed ? expanded.cells : built
  const missingCode = cells.filter((cell) => cell.kind !== 'group' && !cellHasRunnableCode(cell.code))
  if (missingCode.length) {
    return {
      ok: false,
      error:
        'Each generated cell must contain the task code. Put Explain markdown in explanation, not in the cell body.',
    }
  }
  const genericExplain = cells.filter(
    (cell) => cell.kind !== 'group' && explanationUsesTemplateDefaults(cell.explanation),
  )
  if (genericExplain.length) {
    return {
      ok: false,
      error:
        'Each generated cell needs cell-specific Explain markdown, including expected output that can be proved wrong. Do not use template defaults.',
    }
  }
  const activeCellId =
    cells.find((cell) => cell.kind !== 'group')?.id ?? cells[0]?.id ?? existing.activeCellId

  const planned = planFolderSaveWrites({
    cells,
    activeCellId,
    activePanel: existing.activePanel,
    language,
    scriptPath: existing.scriptPath || defaultScriptPath(language),
    meta: existing.meta,
  })

  const wroteFiles: string[] = []
  for (const file of planned.files) {
    const written = await fs.write(joinProjectPath(root, file.relativePath), file.contents)
    if (!written.ok) {
      return { ok: false, error: `Could not write ${file.relativePath}: ${written.error}` }
    }
    wroteFiles.push(file.relativePath)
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
  const flowMermaid =
    parsedInput.input.flowMermaid === undefined
      ? buildFlowGraph(cells, language).mermaid
      : parsedInput.input.flowMermaid
  const nextUi = {
    ...ui,
    version: 1 as const,
    activeCellId,
    flowMermaid,
  }
  const uiWritten = await fs.write(uiPath, stringifySidecarDoc(nextUi))
  if (!uiWritten.ok) {
    return { ok: false, error: `Could not write ${SIDECAR_DIR}/${UI_FILE}: ${uiWritten.error}` }
  }
  wroteFiles.push(`${SIDECAR_DIR}/${UI_FILE}`)

  const names = cells.filter((cell) => cell.kind !== 'group').map((cell) => cell.name)
  return {
    ok: true,
    wroteFiles,
    output: [
      `Updated project structure (${parsedInput.input.mode ?? 'replace'}).`,
      `Cells: ${names.join(', ')}`,
      `Wrote: ${wroteFiles.join(', ')}`,
      flowMermaid ? 'Flow Mermaid stored in .cello/ui.json.' : 'Flow left in auto mode.',
    ].join('\n'),
  }
}

/** Re-export for tests that want a valid empty manifest string. */
export function emptyManifestText(language: KernelLanguage = 'r'): string {
  return stringifyFolderManifest(createFolderManifest('project', language))
}
