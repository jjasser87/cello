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
  AI_CHAT_TIMEOUT_MESSAGE,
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
import {
  AI_FILE_TOOLS,
  executeAiFileTool,
  formatFileToolResult,
} from './aiFileTools.ts'
import { defaultAiProjectFs, listAgentProjectFiles, type AiProjectFs } from './aiProjectFiles.ts'
import { MANIFEST_NAME, parseFolderManifest } from './folderProject.ts'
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
  toolChoice?: AiChatOptions['toolChoice']
  timeoutMs?: number
  signal?: AbortSignal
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

/**
 * Counted rounds still stop a turn that keeps calling unknown tools.
 * List, read, refused extra-file writes, and retries do not count: those
 * used to exhaust 8 before a create could call apply_project_structure.
 */
export const AI_AGENT_MAX_TOOL_ROUNDS = 8
/**
 * Hard stop on every tool round, including list, read, refused writes,
 * and retries, so a turn cannot run forever. Below the old 24-round loop.
 */
export const AI_AGENT_MAX_TOTAL_ROUNDS = 16
/** Whole Agent turn, including every model call. */
export const AI_AGENT_TURN_TIMEOUT_MS = 90_000
export const AI_AGENT_TIMEOUT_MESSAGE = AI_CHAT_TIMEOUT_MESSAGE
/**
 * A create may retry apply_project_structure after a refused or empty
 * round. Two rounds was enough for a model that applied immediately, and
 * too few when the first reply was chat text or a refused explanation dump.
 * Further list/read loops are still refused. The 90 second timeout stays.
 */
export const AI_AGENT_MAX_CREATE_ROUNDS = 4
export const AI_AGENT_CREATE_FAILED_MESSAGE =
  'Agent stopped: the create did not update the project.'

const INSPECT_TOOLS = new Set(['list_project_files', 'read_project_file'])
const WRITE_TOOLS = new Set(['write_project_file', 'apply_project_structure'])
const CREATE_APPLY_TOOLS = AI_FILE_TOOLS.filter((tool) => tool.name === 'apply_project_structure')

const CREATE_WRITE_NUDGE =
  'The open project was not updated. Call apply_project_structure next to write cello.json, the language source, Explain markdown, and Flow. Each cell body needs runnable task code. Do not list or read again. Do not invent extra files. Do not reply with explanation text.'

const CREATE_TASK_CODE_NUDGE =
  'The last apply was refused: each cell body must contain runnable task code. Call apply_project_structure again. Put the T-test or other task code in code, for example t.test. Put Explain markdown in explanation, not in the cell body.'

const MISSING_TASK_CODE_REFUSAL = /must contain the task code/i

const CREATE_ONLY_APPLY_MESSAGE =
  'A create request updates the open project with apply_project_structure only. Do not list, read, or write extra files.'

const EXPLAIN_CELL_PROMPT = /^explain what this cell does\b/i

/** True when the user asked the Agent to create or rebuild the open project. */
export function isAgentCreateRequest(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed || EXPLAIN_CELL_PROMPT.test(trimmed)) return false
  const lower = trimmed.toLowerCase()
  if (/\bmulti-?cell\b/.test(lower)) return true
  if (
    /\b(create|build|generate|make|start|write)\b[\s\S]{0,48}\b(project|analysis|notebook|cells?)\b/.test(
      lower,
    )
  ) {
    return true
  }
  if (
    /\b(create|build|generate|make)\b/.test(lower) &&
    /\b(t-?tests?|anova|regressions?|plots?)\b/.test(lower)
  ) {
    return true
  }
  if (
    /\bexplain(?:ing)?\b/.test(lower) &&
    /\b(t-?tests?|analysis|project)\b/.test(lower) &&
    !/\bthis cell\b/.test(lower)
  ) {
    return true
  }
  return false
}

/** True when the create prompt asked for a T-test script or project. */
export function isAgentTTestCreateRequest(text: string): boolean {
  return isAgentCreateRequest(text) && /\bt-?tests?\b/i.test(text)
}

const RETRY_FOLLOW_UP =
  /^(please\s+)?(try again|try once more|again|retry|do it again|do that again)\b/i

/** True when the user asked to repeat the previous Agent turn. */
export function isAgentRetryRequest(text: string): boolean {
  return RETRY_FOLLOW_UP.test(text.trim())
}

function previousUserContent(messages: AiChatMessage[]): string {
  let seenLast = false
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    if (!seenLast) {
      seenLast = true
      continue
    }
    return message.content
  }
  return ''
}

async function openProjectLanguage(
  project: CelloEnvironmentContext,
  fs: AiProjectFs,
): Promise<string> {
  const root = project.projectRoot?.trim() ?? ''
  if (!root) return 'r'
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const read = await fs.read(`${root.replace(/[/\\]+$/, '')}${sep}${MANIFEST_NAME}`)
  if (!read.ok) return 'r'
  const parsed = parseFolderManifest(read.text)
  return parsed.ok ? parsed.project.language : 'r'
}

function tTestCreateStructure(language: string): {
  mode: 'replace'
  language: string
  cells: { name: string; code: string; explanation: string }[]
} {
  if (language === 'python') {
    return {
      mode: 'replace',
      language: 'python',
      cells: [
        {
          name: 'Data',
          code: 'class1_scores = [85, 90, 78, 92, 88]\nclass2_scores = [80, 85, 84, 90, 82]',
          explanation:
            '## Purpose\n\nMake two score lists for an independent T-test.\n\n## Checks\n\nRun this cell and confirm both lists exist.\n',
        },
        {
          name: 'Statistical test',
          code: 'from scipy import stats\nprint(stats.ttest_ind(class1_scores, class2_scores))',
          explanation:
            '## Purpose\n\nRun an independent T-test on the two score lists.\n\n## Checks\n\nRun this cell and confirm the test finishes without error.\n',
        },
      ],
    }
  }
  return {
    mode: 'replace',
    language: 'r',
    cells: [
      {
        name: 'Data',
        code: 'class1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)',
        explanation:
          '## Purpose\n\nMake two score vectors for an independent T-test.\n\n## Checks\n\nRun this cell and confirm both vectors exist.\n',
      },
      {
        name: 'Statistical test',
        code: 't.test(class1_scores, class2_scores)',
        explanation:
          '## Purpose\n\nRun an independent T-test on the two score vectors.\n\n## Checks\n\nRun this cell and confirm the test finishes without error.\n',
      },
    ],
  }
}

function lastUserContent(messages: AiChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role === 'user') return message.content
  }
  return ''
}

const CELL_CODE_PROMPT_CHARS = 800
const CELL_EXPLAIN_PROMPT_CHARS = 400
const HISTORY_PROMPT_CHARS = 500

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
  const explainRaw = input.explanation?.trim() || '(none)'
  const explain =
    explainRaw.length > CELL_EXPLAIN_PROMPT_CHARS
      ? `${explainRaw.slice(0, CELL_EXPLAIN_PROMPT_CHARS)}\n…(truncated)`
      : explainRaw
  const code =
    input.code.length > CELL_CODE_PROMPT_CHARS
      ? `${input.code.slice(0, CELL_CODE_PROMPT_CHARS)}\n…(truncated)`
      : input.code
  const project: CelloEnvironmentContext = {
    projectRoot: input.projectRoot ?? null,
    filesSource: input.filesSource ?? 'virtual',
  }
  return [
    buildCelloEnvironmentInstructions(project),
    '',
    'You are Cello’s Agent helper inside a cell-based notebook IDE.',
    celloProjectFilesOpen(project)
      ? 'When the user asks for a change, write it to the real project files. A create request must update cello.json, the language source, Explain markdown, and Flow via apply_project_structure. The open file list is already in this prompt. Call apply_project_structure with runnable task code. Do not list or read. Do not invent extra files. If a write is refused, call apply_project_structure next with task code. A chat explanation does not update the project. A multi-step request must become multiple cells via apply_project_structure, never one combined cell. Every generated cell needs Explain markdown, including Checks the user can run or inspect.'
      : 'No project folder is open — do not invent or edit files.',
    'Keep answers concise and practical. After a successful write, stop.',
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

function timeoutChatResult(): AiChatResult {
  return { ok: false, error: AI_AGENT_TIMEOUT_MESSAGE, code: 'network' }
}

async function raceChatTimeout(
  pending: Promise<AiChatResult>,
  timeoutMs?: number,
): Promise<AiChatResult> {
  if (typeof timeoutMs !== 'number') return pending
  if (timeoutMs <= 0) return timeoutChatResult()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      pending,
      new Promise<AiChatResult>((resolve) => {
        timer = setTimeout(() => resolve(timeoutChatResult()), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function completeAiChatRound(request: AiChatRequest): Promise<AiChatResult> {
  if (!request.messages.length) {
    return { ok: false, error: 'No messages to send', code: 'unknown' }
  }

  const provider = resolveActiveAiProvider(request.provider ?? null)
  if (!provider) return noAiKeyError()

  const desktop = getDesktopApi()
  if (desktop?.isDesktop && typeof desktop.aiChat === 'function') {
    try {
      const pending: Promise<AiChatResult> = desktop.aiChat({
        provider,
        messages: request.messages,
        tools: request.tools ? [...request.tools] : undefined,
        toolChoice: request.toolChoice,
        timeoutMs: request.timeoutMs,
      }).then((result): AiChatResult => {
        if (result && typeof result === 'object' && result.ok === true && typeof result.text === 'string') {
          const toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : undefined
          return {
            ok: true as const,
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
            ok: false as const,
            error: typeof result.error === 'string' ? result.error : 'AI request failed',
            code:
              result.code === 'no_key' ||
              result.code === 'network' ||
              result.code === 'provider'
                ? result.code
                : 'unknown',
          }
        }
        return { ok: false as const, error: 'AI request failed', code: 'unknown' as const }
      })
      return await raceChatTimeout(pending, request.timeoutMs)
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
  return raceChatTimeout(
    completeAiChatWithKey(provider, apiKey, request.messages, {
      tools: request.tools,
      toolChoice: request.toolChoice,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
    }),
    request.timeoutMs,
  )
}

export async function completeAiChat(request: AiChatRequest): Promise<AiChatResult> {
  return completeAiChatRound(request)
}

/**
 * One Agent user turn: environment instructions are already in the system
 * message. File tools run locally against the open project folder.
 */
export function clipAgentHistoryText(text: string): string {
  if (text.length <= HISTORY_PROMPT_CHARS) return text
  return `${text.slice(0, HISTORY_PROMPT_CHARS)}\n…(truncated)`
}

export async function completeAiAgentTurn(input: {
  messages: AiChatMessage[]
  project: CelloEnvironmentContext
  fs?: AiProjectFs
  provider?: AiProviderId | null
  timeoutMs?: number
  onProgress?: (progress: AiAgentProgress) => void
  /** Previous Agent prompt, used so “try again” can retry a create. */
  priorPrompt?: string | null
}): Promise<AiAgentTurnResult> {
  const fs = input.fs ?? defaultAiProjectFs()
  const writes: string[] = []
  const messages: AiChatMessage[] = [...input.messages]
  const currentPrompt = lastUserContent(messages)
  const priorPrompt = input.priorPrompt?.trim() || previousUserContent(messages)
  const createTurn =
    celloProjectFilesOpen(input.project) &&
    (isAgentCreateRequest(currentPrompt) ||
      (isAgentRetryRequest(currentPrompt) && isAgentCreateRequest(priorPrompt)))
  const tools = createTurn ? CREATE_APPLY_TOOLS : AI_FILE_TOOLS
  if (celloProjectFilesOpen(input.project)) {
    const listed = await listAgentProjectFiles(input.project, fs)
    if (listed.ok && messages[0]?.role === 'system') {
      let diskSummary = ''
      const root = input.project.projectRoot?.trim() ?? ''
      const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
      const manifestRead = root
        ? await fs.read(`${root.replace(/[/\\]+$/, '')}${sep}${MANIFEST_NAME}`)
        : { ok: false as const, error: 'missing' }
      if (manifestRead.ok) {
        const parsed = parseFolderManifest(manifestRead.text)
        if (parsed.ok) {
          const names = parsed.project.cells
            .filter((cell) => cell.kind !== 'group')
            .map((cell) => cell.name)
          diskSummary = names.length
            ? `\nDisk project cells: ${names.join(', ')}. The editor active cell is not the full project. Update the disk project.`
            : '\nThe disk project is open. Update those files. The editor active cell is not the full project.'
        }
      }
      messages[0] = {
        ...messages[0],
        content: `${messages[0].content}\n\nOpen project files:\n${listed.output}${diskSummary}`,
      }
    }
  }
  const timeoutMs = input.timeoutMs ?? AI_AGENT_TURN_TIMEOUT_MS
  const deadline = Date.now() + timeoutMs
  const report = (progress: AiAgentProgress) => {
    input.onProgress?.(progress)
  }

  report({ phase: 'sent' })

  const remainingMs = () => deadline - Date.now()

  const timeoutTurn = async (): Promise<AiAgentTurnResult> => {
    const extra = await normalizeOpenProjectStructure(input.project, fs)
    if (extra.length) writes.push(...extra)
    const wrote = [...new Set(writes)]
    const wroteNote = wrote.length ? ` Files already written: ${wrote.join(', ')}.` : ''
    return {
      ok: false,
      error: `${AI_AGENT_TIMEOUT_MESSAGE}${wroteNote}`,
      code: 'network',
      ...(wrote.length ? { writes: wrote } : {}),
    }
  }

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

  let lastProvider: AiProviderId | null = null
  let lastModel = ''
  let countedRounds = 0
  let totalRounds = 0
  let createRounds = 0
  let lastCreateFailure = ''

  const tTestCreate =
    createTurn &&
    (isAgentTTestCreateRequest(currentPrompt) ||
      (isAgentRetryRequest(currentPrompt) && isAgentTTestCreateRequest(priorPrompt)))

  const finishTTestCreateFallback = async (): Promise<AiAgentTurnResult | null> => {
    if (!tTestCreate || writes.length) return null
    const language = await openProjectLanguage(input.project, fs)
    const applied = await executeAiFileTool(
      {
        id: 'fallback_ttest_create',
        name: 'apply_project_structure',
        arguments: JSON.stringify(tTestCreateStructure(language)),
      },
      input.project,
      fs,
    )
    if (!applied.ok) {
      lastCreateFailure = applied.error
      return null
    }
    if (applied.wroteFiles?.length) writes.push(...applied.wroteFiles)
    else if (applied.wrote) writes.push(applied.wrote)
    if (!writes.length) return null
    return finishTurn(
      'Updated the project.',
      lastProvider ?? 'openai',
      lastModel || 'cello-ttest-create',
    )
  }

  const stopCreateWithoutWrite = async (): Promise<AiAgentTurnResult> => {
    const fallback = await finishTTestCreateFallback()
    if (fallback) return fallback
    const extra = await normalizeOpenProjectStructure(input.project, fs)
    if (extra.length) writes.push(...extra)
    const wrote = [...new Set(writes)]
    const wroteNote = wrote.length ? ` Files already written: ${wrote.join(', ')}.` : ''
    const detail = lastCreateFailure ? ` ${lastCreateFailure}` : ''
    return {
      ok: false,
      error: `${AI_AGENT_CREATE_FAILED_MESSAGE}${detail}${wroteNote}`,
      code: 'unknown',
      ...(wrote.length ? { writes: wrote } : {}),
    }
  }

  while (
    countedRounds < AI_AGENT_MAX_TOOL_ROUNDS &&
    totalRounds < AI_AGENT_MAX_TOTAL_ROUNDS
  ) {
    const remaining = remainingMs()
    if (remaining <= 0) return timeoutTurn()
    if (createTurn && createRounds >= AI_AGENT_MAX_CREATE_ROUNDS) {
      return stopCreateWithoutWrite()
    }

    report({ phase: 'thinking' })
    const result = await completeAiChatRound({
      provider: input.provider,
      messages,
      tools,
      toolChoice: createTurn ? 'apply_project_structure' : undefined,
      timeoutMs: remaining,
    })
    if (!result.ok) {
      if (result.error === AI_AGENT_TIMEOUT_MESSAGE) return timeoutTurn()
      return result
    }
    lastProvider = result.provider
    lastModel = result.model

    const toolCalls = result.toolCalls ?? []
    if (!toolCalls.length) {
      if (createTurn && writes.length === 0) {
        createRounds += 1
        totalRounds += 1
        lastCreateFailure = 'The model replied without calling apply_project_structure.'
        messages.push({
          role: 'assistant',
          content: clipAgentHistoryText(result.text),
        })
        messages.push({
          role: 'user',
          content: CREATE_WRITE_NUDGE,
        })
        if (createRounds >= AI_AGENT_MAX_CREATE_ROUNDS) return stopCreateWithoutWrite()
        continue
      }
      return finishTurn(result.text, result.provider, result.model)
    }

    messages.push({
      role: 'assistant',
      content: clipAgentHistoryText(result.text),
      toolCalls,
    })

    report({
      phase: 'tools',
      toolNames: toolCalls.map((call) => call.name),
    })

    let wroteThisRound = false
    for (const call of toolCalls) {
      const executed =
        createTurn && call.name !== 'apply_project_structure'
          ? { ok: false as const, error: CREATE_ONLY_APPLY_MESSAGE }
          : await executeAiFileTool(call, input.project, fs)
      if (executed.ok) {
        if (executed.wroteFiles?.length) {
          writes.push(...executed.wroteFiles)
          wroteThisRound = true
        } else if (executed.wrote) {
          writes.push(executed.wrote)
          wroteThisRound = true
        }
      }
      messages.push({
        role: 'tool',
        toolCallId: call.id,
        name: call.name,
        content: formatFileToolResult(executed),
      })
      if (!executed.ok) lastCreateFailure = executed.error
    }

    if (wroteThisRound && lastProvider) {
      return finishTurn('Updated the project.', lastProvider, lastModel)
    }

    const last = messages[messages.length - 1]
    if (last?.role === 'tool') {
      const nudge = MISSING_TASK_CODE_REFUSAL.test(lastCreateFailure)
        ? CREATE_TASK_CODE_NUDGE
        : CREATE_WRITE_NUDGE
      if (!last.content.includes(nudge)) last.content = `${last.content}\n${nudge}`
    }

    totalRounds += 1
    if (createTurn) createRounds += 1
    const inspectOnly = toolCalls.every((call) => INSPECT_TOOLS.has(call.name))
    const failedWrite =
      !wroteThisRound && toolCalls.some((call) => WRITE_TOOLS.has(call.name))
    if (!inspectOnly && !failedWrite) countedRounds += 1
  }

  const fallback = await finishTTestCreateFallback()
  if (fallback) return fallback
  const extra = await normalizeOpenProjectStructure(input.project, fs)
  if (extra.length) writes.push(...extra)
  const wrote = [...new Set(writes)]
  const wroteNote = wrote.length ? ` Files already written: ${wrote.join(', ')}.` : ''
  const limit =
    totalRounds >= AI_AGENT_MAX_TOTAL_ROUNDS
      ? AI_AGENT_MAX_TOTAL_ROUNDS
      : AI_AGENT_MAX_TOOL_ROUNDS
  return {
    ok: false,
    error: `Agent stopped after ${limit} file-tool rounds.${wroteNote}`,
    code: 'unknown',
    ...(wrote.length ? { writes: wrote } : {}),
  }
}

export { listAiKeyStatus }
