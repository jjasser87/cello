/**
 * Project-scoped file access for the Agent helper.
 *
 * Tools may list / read / write only when a disk folder project is open.
 * Paths are relative to that folder; `..` and absolute paths are rejected.
 * Electron IPC still enforces realpath containment on the host.
 */

import { getDesktopApi } from './desktop.ts'
import { celloProjectFilesOpen, type CelloEnvironmentContext } from './aiEnvironmentInstructions.ts'
import {
  normalizeProjectCellsAfterWrite,
  cellHasRunnableCode,
  repairGeneratedCellBody,
} from './aiNormalizeProjectCells.ts'
import {
  MANIFEST_NAME,
  SIDECAR_DIR,
  defaultScriptPath,
  kernelLanguageFromSourcePath,
  parseFolderManifest,
  stringifyFolderManifest,
} from './folderProject.ts'
import { UI_FILE } from './folderSidecar.ts'

export type DiskEntry = {
  name: string
  kind: 'file' | 'folder'
  path: string
  children?: DiskEntry[]
}

export const NO_PROJECT_FILES_MESSAGE =
  'No project folder is open. Open a folder with cello.json before the Agent can read or edit files.'

export const AGENT_CHAT_FILE = 'agent.json'

export const INVENTED_FILE_MESSAGE =
  'Refusing to invent extra files. A create request must update the open project with apply_project_structure: cello.json, the language source, Explain markdown, and Flow.'

const CANONICAL_SOURCE_FILES = [
  defaultScriptPath('r'),
  defaultScriptPath('python'),
  defaultScriptPath('julia'),
  defaultScriptPath('javascript'),
]

export const MAX_AGENT_FILE_CHARS = 6_000

export type AiProjectFs = {
  list: (
    root: string,
  ) => Promise<{ ok: true; entries: DiskEntry[] } | { ok: false; error: string }>
  read: (absolutePath: string) => Promise<{ ok: true; text: string } | { ok: false; error: string }>
  write: (
    absolutePath: string,
    contents: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>
}

export type AiFileToolResult =
  | { ok: true; output: string; wrote?: string; wroteFiles?: string[] }
  | { ok: false; error: string }

function joinProjectPath(root: string, relative: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const base = root.replace(/[/\\]+$/, '')
  const rel = relative.replace(/^[/\\]+/, '').replace(/\\/g, sep)
  return rel ? `${base}${sep}${rel}` : base
}

export function defaultAiProjectFs(): AiProjectFs {
  return {
    async list(root) {
      const api = getDesktopApi()
      if (!api?.listFolder) {
        return { ok: false, error: 'Folder listing requires the desktop app.' }
      }
      const result = await api.listFolder(root, { showSidecar: true, maxDepth: 8 })
      if (!result?.ok) return { ok: false, error: result?.error ?? 'List failed' }
      return { ok: true, entries: result.entries ?? [] }
    },
    async read(absolutePath) {
      const api = getDesktopApi()
      if (!api?.readTextFile) {
        return { ok: false, error: 'Reading project files requires the desktop app.' }
      }
      const result = await api.readTextFile(absolutePath)
      if (!result?.ok) return { ok: false, error: result?.error ?? 'Read failed' }
      return { ok: true, text: result.text ?? '' }
    },
    async write(absolutePath, contents) {
      const api = getDesktopApi()
      if (!api?.writeTextFile) {
        return { ok: false, error: 'Writing project files requires the desktop app.' }
      }
      const result = await api.writeTextFile(absolutePath, contents)
      if (!result?.ok) return { ok: false, error: result?.error ?? 'Write failed' }
      return { ok: true }
    },
  }
}

function closedError(): AiFileToolResult {
  return { ok: false, error: NO_PROJECT_FILES_MESSAGE }
}

function projectRootOrNull(ctx: CelloEnvironmentContext): string | null {
  if (!celloProjectFilesOpen(ctx)) return null
  return ctx.projectRoot!.trim()
}

async function projectFileExists(
  fs: AiProjectFs,
  root: string,
  relative: string,
): Promise<boolean> {
  const read = await fs.read(joinProjectPath(root, relative))
  return read.ok
}

function isAgentChatPath(relative: string): boolean {
  return relative.replace(/\\/g, '/').toLowerCase() === `${SIDECAR_DIR}/${AGENT_CHAT_FILE}`
}

async function canonicalCreatePath(
  fs: AiProjectFs,
  root: string,
  relative: string,
): Promise<boolean> {
  if (relative === MANIFEST_NAME) return true
  if (CANONICAL_SOURCE_FILES.includes(relative)) return true
  if (relative === `${SIDECAR_DIR}/${UI_FILE}`) return true
  const manifest = await fs.read(joinProjectPath(root, MANIFEST_NAME))
  if (!manifest.ok) return false
  const parsed = parseFolderManifest(manifest.text)
  if (!parsed.ok) return false
  const scriptPath = parsed.project.scriptPath.replace(/\\/g, '/')
  return scriptPath === relative && kernelLanguageFromSourcePath(scriptPath) !== null
}

/**
 * Normalize a tool path to a project-relative posix path.
 * Rejects empty, absolute, and parent-directory escapes.
 */
export function resolveProjectRelativePath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return null
  if (/^[A-Za-z]:[\\/]/.test(trimmed)) return null
  const parts = trimmed.replace(/\\/g, '/').split('/')
  const out: string[] = []
  for (const part of parts) {
    if (!part || part === '.') continue
    if (part === '..') return null
    out.push(part)
  }
  if (!out.length) return null
  return out.join('/')
}

function flattenEntries(entries: DiskEntry[], acc: string[] = []): string[] {
  for (const entry of entries) {
    const rel = entry.path || entry.name
    if (entry.kind === 'folder') {
      acc.push(`${rel}/`)
      if (entry.children?.length) flattenEntries(entry.children, acc)
    } else {
      acc.push(rel)
    }
  }
  return acc
}

function clipFileText(text: string): string {
  if (text.length <= MAX_AGENT_FILE_CHARS) return text
  return `${text.slice(0, MAX_AGENT_FILE_CHARS)}\n…(truncated, file is ${text.length} characters)`
}

export async function listAgentProjectFiles(
  ctx: CelloEnvironmentContext,
  fs: AiProjectFs = defaultAiProjectFs(),
): Promise<AiFileToolResult> {
  const root = projectRootOrNull(ctx)
  if (!root) return closedError()
  const listed = await fs.list(root)
  if (!listed.ok) return { ok: false, error: listed.error }
  const paths = flattenEntries(listed.entries)
  const lines = paths.length ? paths.join('\n') : '(empty folder)'
  return { ok: true, output: `Project root: ${root}\n${lines}` }
}

export async function readAgentProjectFile(
  ctx: CelloEnvironmentContext,
  relativePath: unknown,
  fs: AiProjectFs = defaultAiProjectFs(),
): Promise<AiFileToolResult> {
  const root = projectRootOrNull(ctx)
  if (!root) return closedError()
  const rel = resolveProjectRelativePath(relativePath)
  if (!rel) {
    return { ok: false, error: 'Path must be a relative path inside the open project folder.' }
  }
  const read = await fs.read(joinProjectPath(root, rel))
  if (!read.ok) return { ok: false, error: read.error }
  return { ok: true, output: clipFileText(read.text) }
}

export async function writeAgentProjectFile(
  ctx: CelloEnvironmentContext,
  relativePath: unknown,
  contents: unknown,
  fs: AiProjectFs = defaultAiProjectFs(),
): Promise<AiFileToolResult> {
  const root = projectRootOrNull(ctx)
  if (!root) return closedError()
  const rel = resolveProjectRelativePath(relativePath)
  if (!rel) {
    return { ok: false, error: 'Path must be a relative path inside the open project folder.' }
  }
  if (typeof contents !== 'string') {
    return { ok: false, error: 'File contents must be a string.' }
  }
  if (contents.length > MAX_AGENT_FILE_CHARS) {
    return {
      ok: false,
      error: `Refusing to write more than ${MAX_AGENT_FILE_CHARS} characters.`,
    }
  }
  if (isAgentChatPath(rel)) {
    return {
      ok: false,
      error: 'Agent chat history is saved by Cello. Do not write .cello/agent.json.',
    }
  }
  const exists = await projectFileExists(fs, root, rel)
  const canonical = await canonicalCreatePath(fs, root, rel)
  if (!canonical && (!exists || kernelLanguageFromSourcePath(rel) !== null || rel.toLowerCase().endsWith('.md'))) {
    return { ok: false, error: `${INVENTED_FILE_MESSAGE} Refused path: ${rel}.` }
  }
  if (kernelLanguageFromSourcePath(rel) && !cellHasRunnableCode(contents)) {
    return {
      ok: false,
      error:
        'Each generated cell must contain the task code. Put Explain markdown in explanation, not in a new or markdown-only source file. Use apply_project_structure.',
    }
  }
  let nextContents = contents
  if (rel.toLowerCase() === 'cello.json') {
    const parsed = parseFolderManifest(contents)
    if (parsed.ok) {
      const repairedCells = parsed.project.cells.map((cell) => {
        if (cell.kind === 'group') return cell
        const repaired = repairGeneratedCellBody(cell.code, cell.explanation ?? '')
        return { ...cell, code: repaired.code, explanation: repaired.explanation }
      })
      const missing = repairedCells.filter(
        (cell) =>
          cell.kind !== 'group' &&
          !cellHasRunnableCode(cell.code),
      )
      if (missing.length) {
        return {
          ok: false,
          error:
            'Each generated cell must contain the task code. Put Explain markdown in explanation, not in the cell body.',
        }
      }
      nextContents = stringifyFolderManifest({ ...parsed.project, cells: repairedCells })
    }
  }
  const written = await fs.write(joinProjectPath(root, rel), nextContents)
  if (!written.ok) return { ok: false, error: written.error }
  const extra = await normalizeProjectCellsAfterWrite(ctx, rel, fs)
  if (extra.length) {
    return {
      ok: true,
      output: `Wrote ${rel} (${contents.length} characters). Split into ${extra.join(', ')}.`,
      wrote: rel,
      wroteFiles: [...new Set([rel, ...extra])],
    }
  }
  return { ok: true, output: `Wrote ${rel} (${contents.length} characters).`, wrote: rel }
}
