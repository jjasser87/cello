/**
 * Minimal AI chat path for the Agent helper.
 *
 * Desktop: IPC to Electron main (safeStorage key + HTTPS from Node).
 * Web: localStorage key + fetch from the renderer (local-only; not for prod secrets).
 *
 * Agent turns include durable Cello environment instructions and, when a
 * disk project folder is open, file tools that read and write real project files.
 */

import {
  completeAiChatWithKey,
  noAiKeyError,
  NO_KEY_MESSAGE,
  type AiChatMessage,
  type AiChatOptions,
  type AiChatResult,
  type AiToolCall,
} from './aiChatHttp.ts'
import {
  aiProviderDef,
  isAiProviderId,
  resolveAiProvider,
  type AiProviderId,
} from './aiProviders.ts'
import {
  configuredAiProviders,
  listAiKeyStatus,
  readWebAiKey,
} from './aiSecrets.ts'
import { getDesktopApi } from './desktop.ts'
import { loadSettings } from './settings.ts'
import {
  buildCelloEnvironmentInstructions,
  celloProjectFilesOpen,
  type CelloEnvironmentContext,
} from './aiEnvironmentInstructions.ts'
import { AI_FILE_TOOLS, executeAiFileTool, formatFileToolResult } from './aiFileTools.ts'
import { defaultAiProjectFs, type AiProjectFs } from './aiProjectFiles.ts'
import { normalizeOpenProjectStructure } from './aiNormalizeProjectCells.ts'
import type { AiAgentProgress } from './aiAgentWorking.ts'

export type { AiAgentProgress, AiAgentWorkingPhase } from './aiAgentWorking.ts'
export { agentWorkingLabel } from './aiAgentWorking.ts'

export type { AiChatMessage, AiChatResult, AiToolCall }

export type AiChatRequest = {
  /** Override preferred provider; otherwise settings + first configured. */
  provider?: AiProviderId | null
  messages: AiChatMessage[]
  tools?: AiChatOptions['tools']
}

export type AiAgentTurnResult =
  | {
      ok: true
      text: string
      provider: AiProviderId
      model: string
      writes: string[]
    }
  | {
      ok: false
      error: string
      code?: 'no_key' | 'network' | 'provider' | 'unknown'
      writes?: string[]
    }

/** Counted rounds for list, read, failed writes, and retries. */
export const AI_AGENT_MAX_TOOL_ROUNDS = 24
/** Absolute cap so successful structure writes cannot loop forever. */
export const AI_AGENT_MAX_TOOL_ROUNDS_HARD = 40

export function resolveActiveAiProvider(preferred?: AiProviderId | null): AiProviderId | null {
  const configured = configuredAiProviders()
  const fromSettings = preferred ?? loadSettings().aiProvider
  return resolveAiProvider(fromSettings, configured)
}

/** Build a short system prompt for explain-cell / Agent chat. */
export function buildCellAssistSystemPrompt(input: {
  cellName: string
  language: string
  code: string
  explanation?: string
  envNames?: string[]
  projectRoot?: string | null
  filesSource?: 'disk' | 'virtual'
}): string {
  const env = input.envNames?.length ? input.envNames.join(', ') : '(empty)'
  const explain = input.explanation?.trim() || '(none)'
  const code = input.code.length > 6000 ? `${input.code.slice(0, 6000)}\n…(truncated)` : input.code
  const project: CelloEnvironmentContext = {
    projectRoot: input.projectRoot ?? null,
    filesSource: input.filesSource ?? 'virtual',
  }
  return [
    buildCelloEnvironmentInstructions(project),
    '',
    'You are Cello’s Agent helper inside a cell-based notebook IDE.',
    celloProjectFilesOpen(project)
      ? 'When the user asks for a change, write it to the real project files. A multi-step request must become multiple cells via apply_project_structure, never one combined cell. Every generated cell needs Explain markdown, including Checks the user can run or inspect.'
      : 'No project folder is open — do not invent or edit files.',
    'Keep answers concise and practical.',
    '',
    `Active cell: ${input.cellName}`,
    `Language: ${input.language}`,
    `Environment bindings: ${env}`,
    `Cell explanation (markdown): ${explain}`,
    'Cell source:',
    '```',
    code,
    '```',
  ].join('\n')
}

export { completeAiChatWithKey, NO_KEY_MESSAGE }

async function completeAiChatRound(request: AiChatRequest): Promise<AiChatResult> {
  if (!request.messages.length) {
    return { ok: false, error: 'No messages to send', code: 'unknown' }
  }

  const provider = resolveActiveAiProvider(request.provider ?? null)
  if (!provider) return noAiKeyError()

  const desktop = getDesktopApi()
  if (desktop?.isDesktop && typeof desktop.aiChat === 'function') {
    try {
      const result = await desktop.aiChat({
        provider,
        messages: request.messages,
        tools: request.tools ? [...request.tools] : undefined,
      })
      if (result && typeof result === 'object' && result.ok === true && typeof result.text === 'string') {
        const toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : undefined
        return {
          ok: true,
          text: result.text,
          ...(toolCalls?.length ? { toolCalls } : {}),
          provider: isAiProviderId(result.provider) ? result.provider : provider,
          model:
            typeof result.model === 'string'
              ? result.model
              : aiProviderDef(provider).defaultModel,
        }
      }
      if (result && typeof result === 'object' && result.ok === false) {
        return {
          ok: false,
          error: typeof result.error === 'string' ? result.error : 'AI request failed',
          code:
            result.code === 'no_key' ||
            result.code === 'network' ||
            result.code === 'provider'
              ? result.code
              : 'unknown',
        }
      }
      return { ok: false, error: 'AI request failed', code: 'unknown' }
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        code: 'unknown',
      }
    }
  }

  const apiKey = readWebAiKey(provider)
  if (!apiKey) return noAiKeyError()
  return completeAiChatWithKey(provider, apiKey, request.messages, { tools: request.tools })
}

export async function completeAiChat(request: AiChatRequest): Promise<AiChatResult> {
  return completeAiChatRound(request)
}

/**
 * One Agent user turn: environment instructions are already in the system
 * message. File tools run locally against the open project folder.
 */
export async function completeAiAgentTurn(input: {
  messages: AiChatMessage[]
  project: CelloEnvironmentContext
  fs?: AiProjectFs
  provider?: AiProviderId | null
  onProgress?: (progress: AiAgentProgress) => void
}): Promise<AiAgentTurnResult> {
  const fs = input.fs ?? defaultAiProjectFs()
  const tools = AI_FILE_TOOLS
  const writes: string[] = []
  const messages: AiChatMessage[] = [...input.messages]
  const report = (progress: AiAgentProgress) => {
    input.onProgress?.(progress)
  }

  report({ phase: 'sent' })

  const finishTurn = async (
    text: string,
    provider: AiProviderId,
    model: string,
  ): Promise<AiAgentTurnResult> => {
    const extra = await normalizeOpenProjectStructure(input.project, fs)
    if (extra.length) writes.push(...extra)
    return {
      ok: true,
      text,
      provider,
      model,
      writes: [...new Set(writes)],
    }
  }

  let countedRounds = 0
  let totalRounds = 0
  while (
    countedRounds < AI_AGENT_MAX_TOOL_ROUNDS &&
    totalRounds < AI_AGENT_MAX_TOOL_ROUNDS_HARD
  ) {
    report({ phase: 'thinking' })
    const result = await completeAiChatRound({
      provider: input.provider,
      messages,
      tools,
    })
    if (!result.ok) return result

    const toolCalls = result.toolCalls ?? []
    if (!toolCalls.length) {
      return finishTurn(result.text, result.provider, result.model)
    }

    messages.push({
      role: 'assistant',
      content: result.text,
      toolCalls,
    })

    report({
      phase: 'tools',
      toolNames: toolCalls.map((call) => call.name),
    })

    let allOk = true
    let structureWrite = false
    for (const call of toolCalls) {
      const executed = await executeAiFileTool(call, input.project, fs)
      if (executed.ok) {
        if (executed.wroteFiles?.length) writes.push(...executed.wroteFiles)
        else if (executed.wrote) writes.push(executed.wrote)
        if (
          call.name === 'apply_project_structure' &&
          (executed.wroteFiles?.length || executed.wrote)
        ) {
          structureWrite = true
        }
      } else {
        allOk = false
      }
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: formatFileToolResult(executed),
      })
    }

    totalRounds += 1
    // A successful multi-cell write is progress, not a wasted round.
    if (!(allOk && structureWrite)) countedRounds += 1
  }

  // After the last allowed tool round, let the model reply in text.
  report({ phase: 'thinking' })
  const finish = await completeAiChatRound({
    provider: input.provider,
    messages,
    tools,
  })
  if (!finish.ok) return finish
  if (!(finish.toolCalls ?? []).length) {
    return finishTurn(finish.text, finish.provider, finish.model)
  }

  const extra = await normalizeOpenProjectStructure(input.project, fs)
  if (extra.length) writes.push(...extra)
  const wrote = [...new Set(writes)]
  const wroteNote = wrote.length ? ` Files already written: ${wrote.join(', ')}.` : ''
  return {
    ok: false,
    error: `Agent stopped after ${AI_AGENT_MAX_TOOL_ROUNDS} file-tool rounds.${wroteNote}`,
    code: 'unknown',
    ...(wrote.length ? { writes: wrote } : {}),
  }
}

export { listAiKeyStatus }
