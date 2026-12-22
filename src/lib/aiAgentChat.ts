/**
 * Agent chat history for the open project.
 *
 * Prior turns stay visible. Returning to an earlier turn keeps that point
 * and drops later messages. When a folder is open, the thread is stored in
 * `.cello/agent.json` with the project.
 */

import { SIDECAR_DIR } from './folderProject.ts'
import { sidecarAbsolute } from './folderSidecar.ts'
import { AGENT_CHAT_FILE } from './aiProjectFiles.ts'
import type { AiProjectFs } from './aiProjectFiles.ts'

export type AgentChatRole = 'user' | 'agent'

export type AgentChatMessage = {
  id: string
  role: AgentChatRole
  text: string
  timestamp: number
}

export type AgentChatTurn = {
  id: string
  preview: string
  timestamp: number
}

export type AgentChatDoc = {
  version: 1
  thread: AgentChatMessage[]
}

const sessionThreads = new Map<string, AgentChatMessage[]>()

export function agentChatSessionKey(root: string | null | undefined): string {
  return root?.trim() || ''
}

export function rememberAgentChatSession(
  root: string | null | undefined,
  thread: AgentChatMessage[],
): void {
  sessionThreads.set(agentChatSessionKey(root), thread.map((message) => ({ ...message })))
}

export function recallAgentChatSession(
  root: string | null | undefined,
): AgentChatMessage[] | null {
  const found = sessionThreads.get(agentChatSessionKey(root))
  return found ? found.map((message) => ({ ...message })) : null
}

export function agentChatRelativePath(): string {
  return `${SIDECAR_DIR}/${AGENT_CHAT_FILE}`
}

export function agentChatAbsolutePath(root: string): string {
  return sidecarAbsolute(root, AGENT_CHAT_FILE)
}

function createChatId(): string {
  return `chat_${Math.random().toString(36).slice(2, 10)}`
}

export function agentGreetingMessage(projectOpen: boolean, timestamp = Date.now()): AgentChatMessage {
  return {
    id: 'chat_greeting',
    role: 'agent',
    timestamp,
    text: projectOpen
      ? 'Ask about this project. I can read its files and write edits to the real folder.'
      : 'Open a folder project so I can read and edit real files. Without a folder I will not invent or edit files.',
  }
}

export function createAgentChatMessage(
  role: AgentChatRole,
  text: string,
  timestamp = Date.now(),
): AgentChatMessage {
  return { id: createChatId(), role, text, timestamp }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseAgentChatThread(raw: unknown): AgentChatMessage[] {
  if (!isRecord(raw) || !Array.isArray(raw.thread)) return []
  const out: AgentChatMessage[] = []
  for (const item of raw.thread) {
    if (!isRecord(item)) continue
    if (item.role !== 'user' && item.role !== 'agent') continue
    if (typeof item.text !== 'string' || !item.text.trim()) continue
    out.push({
      id: typeof item.id === 'string' && item.id.trim() ? item.id : createChatId(),
      role: item.role,
      text: item.text,
      timestamp: typeof item.timestamp === 'number' ? item.timestamp : Date.now(),
    })
  }
  return out
}

export function stringifyAgentChat(thread: AgentChatMessage[]): string {
  const doc: AgentChatDoc = { version: 1, thread }
  return `${JSON.stringify(doc, null, 2)}\n`
}

/** User turns after the greeting. Each turn includes the following Agent reply when present. */
export function agentChatTurns(thread: AgentChatMessage[]): AgentChatTurn[] {
  const turns: AgentChatTurn[] = []
  for (const message of thread) {
    if (message.role !== 'user') continue
    const preview = message.text.trim().split('\n')[0]?.slice(0, 42) || '(empty)'
    turns.push({ id: message.id, preview, timestamp: message.timestamp })
  }
  return turns
}

/**
 * Keep the greeting and every message through the selected user turn
 * and its Agent reply. Later turns are removed so the next send continues
 * from that point.
 */
export function returnAgentChatToTurn(
  thread: AgentChatMessage[],
  turnId: string,
): AgentChatMessage[] {
  const start = thread.findIndex((message) => message.id === turnId && message.role === 'user')
  if (start < 0) return thread
  let end = start
  if (thread[start + 1]?.role === 'agent') end = start + 1
  return thread.slice(0, end + 1)
}

export function laterAgentChatTurnCount(thread: AgentChatMessage[], turnId: string): number {
  const kept = returnAgentChatToTurn(thread, turnId)
  return Math.max(0, agentChatTurns(thread).length - agentChatTurns(kept).length)
}

export async function loadAgentChatThread(
  root: string,
  fs: AiProjectFs,
): Promise<AgentChatMessage[]> {
  const read = await fs.read(agentChatAbsolutePath(root))
  if (!read.ok) return []
  try {
    return parseAgentChatThread(JSON.parse(read.text) as unknown)
  } catch {
    return []
  }
}

export async function saveAgentChatThread(
  root: string,
  thread: AgentChatMessage[],
  fs: AiProjectFs,
): Promise<{ ok: true } | { ok: false; error: string }> {
  return fs.write(agentChatAbsolutePath(root), stringifyAgentChat(thread))
}
