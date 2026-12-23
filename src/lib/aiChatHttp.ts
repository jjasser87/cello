/**
 * Provider HTTPS calls shared by the web renderer and Electron main.
 * No DOM / desktop imports — safe for the Node/Electron typecheck graph.
 */

import { aiProviderDef, isAiProviderId, type AiProviderId } from './aiProviders.ts'

export type AiToolCall = {
  id: string
  name: string
  /** JSON object string of tool arguments. */
  arguments: string
}

export type AiToolDefinition = {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type AiChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: AiToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string }

export type AiChatResult =
  | {
      ok: true
      text: string
      toolCalls?: AiToolCall[]
      provider: AiProviderId
      model: string
    }
  | { ok: false; error: string; code?: 'no_key' | 'network' | 'provider' | 'unknown' }

export type AiChatOptions = {
  tools?: readonly AiToolDefinition[]
  /** Force this tool. Used so a create cannot finish as chat text. */
  toolChoice?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export const AI_CHAT_TIMEOUT_MESSAGE = 'Agent stopped: the turn timed out.'

export const NO_KEY_MESSAGE =
  'No AI API key configured. Add an OpenAI or Anthropic key in Settings (Command Palette → Settings → AI providers).'

export function noAiKeyError(): AiChatResult {
  return { ok: false, error: NO_KEY_MESSAGE, code: 'no_key' }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Accept IPC / renderer payloads and drop malformed entries. */
export function normalizeAiChatMessages(raw: unknown): AiChatMessage[] {
  if (!Array.isArray(raw)) return []
  const out: AiChatMessage[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    if (!rec) continue
    const role = rec.role
    if (role === 'system' || role === 'user') {
      if (typeof rec.content === 'string') out.push({ role, content: rec.content })
      continue
    }
    if (role === 'assistant') {
      const content = typeof rec.content === 'string' ? rec.content : ''
      const toolCalls = normalizeToolCalls(rec.toolCalls)
      out.push(toolCalls.length ? { role: 'assistant', content, toolCalls } : { role: 'assistant', content })
      continue
    }
    if (role === 'tool') {
      if (
        typeof rec.toolCallId === 'string' &&
        typeof rec.name === 'string' &&
        typeof rec.content === 'string'
      ) {
        out.push({
          role: 'tool',
          toolCallId: rec.toolCallId,
          name: rec.name,
          content: rec.content,
        })
      }
    }
  }
  return out
}

export function normalizeAiToolDefinitions(raw: unknown): AiToolDefinition[] {
  if (!Array.isArray(raw)) return []
  const out: AiToolDefinition[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    if (!rec) continue
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue
    const parameters = asRecord(rec.parameters) ?? { type: 'object', properties: {} }
    out.push({
      name: rec.name.trim(),
      description: typeof rec.description === 'string' ? rec.description : '',
      parameters,
    })
  }
  return out
}

function normalizeToolCalls(raw: unknown): AiToolCall[] {
  if (!Array.isArray(raw)) return []
  const out: AiToolCall[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    if (!rec) continue
    if (typeof rec.id !== 'string' || typeof rec.name !== 'string') continue
    const args =
      typeof rec.arguments === 'string'
        ? rec.arguments
        : rec.arguments && typeof rec.arguments === 'object'
          ? JSON.stringify(rec.arguments)
          : '{}'
    out.push({ id: rec.id, name: rec.name, arguments: args })
  }
  return out
}

function openAiMessages(messages: AiChatMessage[]): unknown[] {
  return messages.map((message) => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: message.toolCallId,
        content: message.content,
      }
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        })),
      }
    }
    return { role: message.role, content: message.content }
  })
}

function parseOpenAiToolCalls(raw: unknown): AiToolCall[] {
  if (!Array.isArray(raw)) return []
  const out: AiToolCall[] = []
  for (const item of raw) {
    const rec = asRecord(item)
    const fn = asRecord(rec?.function)
    if (!rec || typeof rec.id !== 'string' || !fn || typeof fn.name !== 'string') continue
    const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments ?? {})
    out.push({ id: rec.id, name: fn.name, arguments: args })
  }
  return out
}

function isAbortError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && 'name' in err && (err as { name?: string }).name === 'AbortError')
}

function timeoutChatResult(): AiChatResult {
  return { ok: false, error: AI_CHAT_TIMEOUT_MESSAGE, code: 'network' }
}

function bindChatTimeout(
  timeoutMs?: number,
  signal?: AbortSignal,
): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  if (signal) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer =
    typeof timeoutMs === 'number' && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null
  if (typeof timeoutMs === 'number' && timeoutMs <= 0) controller.abort()
  return {
    signal: controller.signal,
    cancel() {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}

async function chatOpenAi(
  apiKey: string,
  model: string,
  messages: AiChatMessage[],
  tools: readonly AiToolDefinition[],
  timeoutMs?: number,
  signal?: AbortSignal,
  toolChoice?: string,
): Promise<AiChatResult> {
  const bound = bindChatTimeout(timeoutMs, signal)
  let res: Response
  try {
    const body: Record<string, unknown> = {
      model,
      messages: openAiMessages(messages),
      temperature: 0.3,
      max_tokens: tools.length ? 8192 : 1024,
    }
    if (tools.length) {
      body.tools = tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }))
      if (toolChoice && tools.some((tool) => tool.name === toolChoice)) {
        body.tool_choice = { type: 'function', function: { name: toolChoice } }
      }
    }
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: bound.signal,
    })
  } catch (err) {
    bound.cancel()
    if (isAbortError(err) || bound.signal.aborted) return timeoutChatResult()
    return {
      ok: false,
      error: `Network error calling OpenAI: ${err instanceof Error ? err.message : String(err)}`,
      code: 'network',
    }
  }
  bound.cancel()

  const raw = (await res.json().catch(() => null)) as
    | {
        choices?: { message?: { content?: string | null; tool_calls?: unknown } }[]
        error?: { message?: string }
      }
    | null

  if (!res.ok) {
    const msg = raw?.error?.message || `OpenAI HTTP ${res.status}`
    return { ok: false, error: msg, code: 'provider' }
  }

  const message = raw?.choices?.[0]?.message
  const toolCalls = parseOpenAiToolCalls(message?.tool_calls)
  const text = typeof message?.content === 'string' ? message.content.trim() : ''
  if (!text && !toolCalls.length) {
    return { ok: false, error: 'OpenAI returned an empty response', code: 'provider' }
  }
  return {
    ok: true,
    text,
    ...(toolCalls.length ? { toolCalls } : {}),
    provider: 'openai',
    model,
  }
}

function anthropicMessages(messages: AiChatMessage[]): { system: string; rest: unknown[] } {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')

  const rest: unknown[] = []
  for (const message of messages) {
    if (message.role === 'system') continue
    if (message.role === 'user') {
      rest.push({ role: 'user', content: message.content })
      continue
    }
    if (message.role === 'assistant') {
      if (message.toolCalls?.length) {
        const content: unknown[] = []
        if (message.content.trim()) content.push({ type: 'text', text: message.content })
        for (const call of message.toolCalls) {
          let input: unknown = {}
          try {
            input = JSON.parse(call.arguments) as unknown
          } catch {
            input = {}
          }
          content.push({ type: 'tool_use', id: call.id, name: call.name, input })
        }
        rest.push({ role: 'assistant', content })
      } else {
        rest.push({ role: 'assistant', content: message.content })
      }
      continue
    }
    if (message.role !== 'tool') continue
    const last = rest[rest.length - 1] as { role?: string; content?: unknown } | undefined
    const block = {
      type: 'tool_result',
      tool_use_id: message.toolCallId,
      content: message.content,
    }
    if (last?.role === 'user' && Array.isArray(last.content)) {
      last.content.push(block)
    } else {
      rest.push({ role: 'user', content: [block] })
    }
  }
  return { system, rest }
}

function parseAnthropicToolCalls(content: unknown): { text: string; toolCalls: AiToolCall[] } {
  if (!Array.isArray(content)) return { text: '', toolCalls: [] }
  const texts: string[] = []
  const toolCalls: AiToolCall[] = []
  for (const block of content) {
    const rec = asRecord(block)
    if (!rec) continue
    if (rec.type === 'text' && typeof rec.text === 'string') texts.push(rec.text)
    if (rec.type === 'tool_use' && typeof rec.id === 'string' && typeof rec.name === 'string') {
      toolCalls.push({
        id: rec.id,
        name: rec.name,
        arguments: JSON.stringify(rec.input ?? {}),
      })
    }
  }
  return { text: texts.join('\n').trim(), toolCalls }
}

async function chatAnthropic(
  apiKey: string,
  model: string,
  messages: AiChatMessage[],
  tools: readonly AiToolDefinition[],
  timeoutMs?: number,
  signal?: AbortSignal,
  toolChoice?: string,
): Promise<AiChatResult> {
  const { system, rest } = anthropicMessages(messages)
  const bound = bindChatTimeout(timeoutMs, signal)

  let res: Response
  try {
    const body: Record<string, unknown> = {
      model,
      max_tokens: tools.length ? 8192 : 1024,
      system: system || undefined,
      messages: rest,
    }
    if (tools.length) {
      body.tools = tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
      }))
      if (toolChoice && tools.some((tool) => tool.name === toolChoice)) {
        body.tool_choice = { type: 'tool', name: toolChoice }
      }
    }
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: bound.signal,
    })
  } catch (err) {
    bound.cancel()
    if (isAbortError(err) || bound.signal.aborted) return timeoutChatResult()
    return {
      ok: false,
      error: `Network error calling Anthropic: ${err instanceof Error ? err.message : String(err)}`,
      code: 'network',
    }
  }
  bound.cancel()

  const raw = (await res.json().catch(() => null)) as
    | {
        content?: unknown
        error?: { message?: string }
      }
    | null

  if (!res.ok) {
    const msg = raw?.error?.message || `Anthropic HTTP ${res.status}`
    return { ok: false, error: msg, code: 'provider' }
  }

  const parsed = parseAnthropicToolCalls(raw?.content)
  if (!parsed.text && !parsed.toolCalls.length) {
    return { ok: false, error: 'Anthropic returned an empty response', code: 'provider' }
  }
  return {
    ok: true,
    text: parsed.text,
    ...(parsed.toolCalls.length ? { toolCalls: parsed.toolCalls } : {}),
    provider: 'anthropic',
    model,
  }
}

/** Shared provider call used by web renderer and Electron main. */
export async function completeAiChatWithKey(
  provider: AiProviderId,
  apiKey: string,
  messages: AiChatMessage[],
  options?: AiChatOptions,
): Promise<AiChatResult> {
  if (!apiKey.trim()) return noAiKeyError()
  if (!isAiProviderId(provider)) {
    return { ok: false, error: 'Unknown AI provider', code: 'unknown' }
  }
  const model = aiProviderDef(provider).defaultModel
  const tools = options?.tools ?? []
  if (provider === 'openai') {
    return chatOpenAi(
      apiKey,
      model,
      messages,
      tools,
      options?.timeoutMs,
      options?.signal,
      options?.toolChoice,
    )
  }
  if (provider === 'anthropic') {
    return chatAnthropic(
      apiKey,
      model,
      messages,
      tools,
      options?.timeoutMs,
      options?.signal,
      options?.toolChoice,
    )
  }
  return { ok: false, error: `Unsupported provider: ${provider}`, code: 'unknown' }
}
