/**
 * Agent History for the open project.
 *
 * The panel shows only the latest prompt and reply. Earlier AI-created
 * project files are stored so History can restore them, the same way the
 * other helper History controls restore a prior point. When a folder is
 * open, that record lives in `.cello/agent.json`.
 */

import { defaultScriptPath, MANIFEST_NAME, parseFolderManifest, SIDECAR_DIR } from './folderProject.ts'
import { sidecarAbsolute, UI_FILE } from './folderSidecar.ts'
import { AGENT_CHAT_FILE } from './aiProjectFiles.ts'
import type { AiProjectFs } from './aiProjectFiles.ts'
import { cellHasRunnableCode } from './aiNormalizeProjectCells.ts'

export type AgentLastTurn = {
  prompt: string
  reply: string
  timestamp: number
}

export type AgentHistoryEntry = {
  id: string
  timestamp: number
  prompt: string
  reply: string
  files: Record<string, string>
}

export type AgentHistoryDoc = {
  version: 2
  lastTurn: AgentLastTurn | null
  entries: AgentHistoryEntry[]
}

export type AgentHistorySession = {
  lastTurn: AgentLastTurn | null
  entries: AgentHistoryEntry[]
}

export type AgentUiSession = {
  pendingPrompt: string | null
  busy: boolean
  working: { phase: 'sent' | 'thinking' | 'tools'; toolNames?: string[] } | null
}

const sessionByRoot = new Map<string, AgentHistorySession>()
const uiSessionByRoot = new Map<string, AgentUiSession>()

const CANONICAL_SNAPSHOT_FILES = [
  MANIFEST_NAME,
  defaultScriptPath('r'),
  defaultScriptPath('python'),
  defaultScriptPath('julia'),
  defaultScriptPath('javascript'),
  `${SIDECAR_DIR}/${UI_FILE}`,
]

export function agentChatSessionKey(root: string | null | undefined): string {
  return root?.trim() || ''
}

export function rememberAgentChatSession(
  root: string | null | undefined,
  session: AgentHistorySession,
): void {
  sessionByRoot.set(agentChatSessionKey(root), {
    lastTurn: session.lastTurn ? { ...session.lastTurn } : null,
    entries: session.entries.map((entry) => ({
      ...entry,
      files: { ...entry.files },
    })),
  })
}

export function recallAgentChatSession(
  root: string | null | undefined,
): AgentHistorySession | null {
  const found = sessionByRoot.get(agentChatSessionKey(root))
  if (!found) return null
  return {
    lastTurn: found.lastTurn ? { ...found.lastTurn } : null,
    entries: found.entries.map((entry) => ({
      ...entry,
      files: { ...entry.files },
    })),
  }
}

export function rememberAgentUiSession(
  root: string | null | undefined,
  session: AgentUiSession,
): void {
  uiSessionByRoot.set(agentChatSessionKey(root), {
    pendingPrompt: session.pendingPrompt,
    busy: session.busy,
    working: session.working
      ? {
          phase: session.working.phase,
          ...(session.working.toolNames ? { toolNames: [...session.working.toolNames] } : {}),
        }
      : null,
  })
}

export function recallAgentUiSession(
  root: string | null | undefined,
): AgentUiSession | null {
  const found = uiSessionByRoot.get(agentChatSessionKey(root))
  if (!found) return null
  return {
    pendingPrompt: found.pendingPrompt,
    busy: found.busy,
    working: found.working
      ? {
          phase: found.working.phase,
          ...(found.working.toolNames ? { toolNames: [...found.working.toolNames] } : {}),
        }
      : null,
  }
}

export function agentChatRelativePath(): string {
  return `${SIDECAR_DIR}/${AGENT_CHAT_FILE}`
}

export function agentChatAbsolutePath(root: string): string {
  return sidecarAbsolute(root, AGENT_CHAT_FILE)
}

function joinProjectPath(root: string, relative: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const base = root.replace(/[/\\]+$/, '')
  const rel = relative.replace(/^[/\\]+/, '').replace(/\\/g, sep)
  return rel ? `${base}${sep}${rel}` : base
}

function createHistoryId(): string {
  return `agent_${Math.random().toString(36).slice(2, 10)}`
}

export function agentGreetingText(projectOpen: boolean): string {
  return projectOpen
    ? 'Ask about this project. I can read its files and write edits to the real folder.'
    : 'Open a folder project so I can read and edit real files. Without a folder I will not invent or edit files.'
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFiles(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {}
  const files: Record<string, string> = {}
  for (const [path, contents] of Object.entries(raw)) {
    if (typeof contents !== 'string') continue
    const relative = path.replace(/\\/g, '/').trim()
    if (!relative || relative.includes('..')) continue
    if (relative.toLowerCase() === agentChatRelativePath()) continue
    files[relative] = contents
  }
  return files
}

function parseLastTurn(raw: unknown): AgentLastTurn | null {
  if (!isRecord(raw)) return null
  if (typeof raw.prompt !== 'string' || !raw.prompt.trim()) return null
  if (typeof raw.reply !== 'string') return null
  return {
    prompt: raw.prompt,
    reply: raw.reply,
    timestamp: typeof raw.timestamp === 'number' ? raw.timestamp : Date.now(),
  }
}

function parseEntries(raw: unknown): AgentHistoryEntry[] {
  if (!Array.isArray(raw)) return []
  const out: AgentHistoryEntry[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    if (typeof item.prompt !== 'string' || !item.prompt.trim()) continue
    if (typeof item.reply !== 'string') continue
    const files = parseFiles(item.files)
    if (!Object.keys(files).length) continue
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : createHistoryId(),
      timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
      prompt: item.prompt,
      reply: item.reply,
      files,
    })
  }
  return out
}

/** Last user prompt and Agent reply from a legacy chat transcript. */
function lastTurnFromThread(raw: unknown): AgentLastTurn | null {
  if (!isRecord(raw) || !Array.isArray(raw.thread)) return null
  let prompt = ''
  let reply = ''
  let timestamp = Date.now()
  for (const item of raw.thread) {
    if (!isRecord(item) || typeof item.text !== 'string' || !item.text.trim()) continue
    if (item.role === 'user') {
      prompt = item.text
      reply = ''
      timestamp = typeof item.timestamp === 'number' ? item.timestamp : timestamp
    } else if (item.role === 'agent' && prompt) {
      reply = item.text
      timestamp = typeof item.timestamp === 'number' ? item.timestamp : timestamp
    }
  }
  if (!prompt) return null
  return { prompt, reply, timestamp }
}

export function parseAgentHistory(raw: unknown): AgentHistoryDoc {
  if (!isRecord(raw)) {
    return { version: 2, lastTurn: null, entries: [] }
  }
  if (raw.version === 2 || Array.isArray(raw.entries) || raw.lastTurn) {
    return {
      version: 2,
      lastTurn: parseLastTurn(raw.lastTurn),
      entries: parseEntries(raw.entries),
    }
  }
  return {
    version: 2,
    lastTurn: lastTurnFromThread(raw),
    entries: [],
  }
}

export function stringifyAgentHistory(doc: AgentHistorySession): string {
  const payload: AgentHistoryDoc = {
    version: 2,
    lastTurn: doc.lastTurn,
    entries: doc.entries,
  }
  return `${JSON.stringify(payload, null, 2)}\n`
}

export function agentHistoryPreview(entry: AgentHistoryEntry): string {
  return entry.prompt.trim().split('\n')[0]?.slice(0, 36) || '(empty)'
}

export function laterAgentHistoryCount(entries: AgentHistoryEntry[], entryId: string): number {
  const index = entries.findIndex((entry) => entry.id === entryId)
  if (index < 0) return 0
  return Math.max(0, entries.length - index - 1)
}

export function revertAgentHistory(
  entries: AgentHistoryEntry[],
  entryId: string,
): AgentHistoryEntry[] {
  const index = entries.findIndex((entry) => entry.id === entryId)
  if (index < 0) return entries
  return entries.slice(0, index + 1)
}

/** True when the snapshot still has task code History can restore. */
export function projectFilesHaveRunnableCode(files: Record<string, string>): boolean {
  const manifest = files[MANIFEST_NAME]
  if (manifest) {
    const parsed = parseFolderManifest(manifest)
    if (parsed.ok) {
      return parsed.project.cells.some(
        (cell) => cell.kind !== 'group' && cellHasRunnableCode(cell.code),
      )
    }
  }
  return Object.entries(files).some(
    ([path, contents]) => path !== MANIFEST_NAME && cellHasRunnableCode(contents),
  )
}

/** True when a failed turn left only a blank Untitled cell. */
export function projectFilesAreBlankUntitled(files: Record<string, string>): boolean {
  return !projectFilesHaveRunnableCode(files)
}

export function projectFilesEqual(
  left: Record<string, string>,
  right: Record<string, string>,
): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)])
  for (const key of keys) {
    if (left[key] !== right[key]) return false
  }
  return true
}

/** A failed turn must not replace saved History with an empty list. */
export function keepAgentHistoryEntries(
  nextEntries: AgentHistoryEntry[],
  savedEntries: AgentHistoryEntry[],
): AgentHistoryEntry[] {
  if (nextEntries.length) return nextEntries
  return savedEntries
}

export function historyHasRunnableSnapshot(entries: AgentHistoryEntry[]): boolean {
  return entries.some((entry) => projectFilesHaveRunnableCode(entry.files))
}

/**
 * Opening a folder must keep a History snapshot that still has task code.
 * A blank Untitled project on disk must not replace that snapshot.
 */
export function isOpenProjectHistorySeed(entry: AgentHistoryEntry): boolean {
  return entry.prompt === 'Open project' && entry.reply === 'Project files on disk.'
}

/** Opening a folder must not keep an automatic Open project History seed. */
export function withoutOpenProjectHistorySeed(
  entries: AgentHistoryEntry[],
): AgentHistoryEntry[] {
  const kept = entries.filter((entry) => !isOpenProjectHistorySeed(entry))
  return kept.length === entries.length ? entries : kept
}

export function keepAgentHistoryOnOpen(
  diskEntries: AgentHistoryEntry[],
  sessionEntries: AgentHistoryEntry[],
  _diskFiles: Record<string, string>,
  _timestamp = Date.now(),
): AgentHistoryEntry[] {
  const chosen = historyHasRunnableSnapshot(diskEntries)
    ? diskEntries
    : historyHasRunnableSnapshot(sessionEntries)
      ? sessionEntries
      : diskEntries.length
        ? diskEntries
        : sessionEntries
  return withoutOpenProjectHistorySeed(chosen)
}

export function appendAgentHistoryEntry(
  entries: AgentHistoryEntry[],
  next: Omit<AgentHistoryEntry, 'id'> & { id?: string },
  options?: { allowUnchanged?: boolean },
): AgentHistoryEntry[] {
  const latest = entries[entries.length - 1]
  if (!options?.allowUnchanged && latest && projectFilesEqual(latest.files, next.files)) {
    return entries
  }
  return [
    ...entries,
    {
      id: next.id?.trim() || createHistoryId(),
      timestamp: next.timestamp,
      prompt: next.prompt,
      reply: next.reply,
      files: { ...next.files },
    },
  ]
}

/** Start a new Agent chat and keep every earlier History snapshot. */
export function startNewAgentChat(
  entries: AgentHistoryEntry[],
  files: Record<string, string>,
  timestamp = Date.now(),
): AgentHistorySession {
  const nextEntries = Object.keys(files).length
    ? appendAgentHistoryEntry(
        entries,
        {
          timestamp,
          prompt: 'New chat',
          reply: 'Started a new Agent chat.',
          files,
        },
        { allowUnchanged: true },
      )
    : entries
  return { lastTurn: null, entries: nextEntries }
}

async function readOptional(
  fs: AiProjectFs,
  absolutePath: string,
): Promise<string | null> {
  const read = await fs.read(absolutePath)
  return read.ok ? read.text : null
}

export async function captureAgentProjectFiles(
  root: string,
  fs: AiProjectFs,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  const wanted = new Set(CANONICAL_SNAPSHOT_FILES)
  const manifest = await readOptional(fs, joinProjectPath(root, MANIFEST_NAME))
  if (manifest) {
    files[MANIFEST_NAME] = manifest
    const parsed = parseFolderManifest(manifest)
    if (parsed.ok) {
      const scriptPath = parsed.project.scriptPath.replace(/\\/g, '/')
      if (scriptPath && !scriptPath.includes('..')) wanted.add(scriptPath)
    }
  }
  for (const relative of wanted) {
    if (relative === MANIFEST_NAME) continue
    const text = await readOptional(fs, joinProjectPath(root, relative))
    if (text != null) files[relative] = text
  }
  return files
}

export async function restoreAgentProjectFiles(
  root: string,
  files: Record<string, string>,
  fs: AiProjectFs,
): Promise<{ ok: true } | { ok: false; error: string }> {
  for (const [relative, contents] of Object.entries(files)) {
    if (relative.toLowerCase() === agentChatRelativePath()) continue
    const written = await fs.write(joinProjectPath(root, relative), contents)
    if (!written.ok) return written
  }
  return { ok: true }
}

export async function loadAgentHistory(
  root: string,
  fs: AiProjectFs,
): Promise<AgentHistoryDoc> {
  const read = await fs.read(agentChatAbsolutePath(root))
  if (!read.ok) return { version: 2, lastTurn: null, entries: [] }
  try {
    return parseAgentHistory(JSON.parse(read.text) as unknown)
  } catch {
    return { version: 2, lastTurn: null, entries: [] }
  }
}

export async function saveAgentHistory(
  root: string,
  session: AgentHistorySession,
  fs: AiProjectFs,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return fs.write(agentChatAbsolutePath(root), stringifyAgentHistory(session))
}

export function visibleAgentTurn(
  lastTurn: AgentLastTurn | null,
  entries: AgentHistoryEntry[],
  selectedId: string | null,
): AgentLastTurn | null {
  if (selectedId) {
    const selected = entries.find((entry) => entry.id === selectedId)
    const latestId = entries[entries.length - 1]?.id
    if (selected && selected.id !== latestId) {
      return {
        prompt: selected.prompt,
        reply: selected.reply,
        timestamp: selected.timestamp,
      }
    }
  }
  return lastTurn
}
