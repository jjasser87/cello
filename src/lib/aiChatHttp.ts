/**
 * Provider HTTPS calls shared by the web renderer and Electron main.
 * No DOM / desktop imports — safe for the Node/Electron typecheck graph.
 */

import { aiProviderDef, isAiProviderId, type AiProviderId } from './aiProviders.ts'

export type AiChatMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type AiChatResult =
  | { ok: true; text: string; provider: AiProviderId; model: string }
  | { ok: false; error: string; code?: 'no_key' | 'network' | 'provider' | 'unknown' }

export const NO_KEY_MESSAGE =
  'No AI API key configured. Add an OpenAI or Anthropic key in Settings (Command Palette → Settings → AI providers).'

export function noAiKeyError(): AiChatResult {
  return { ok: false, error: NO_KEY_MESSAGE, code: 'no_key' }
}

async function chatOpenAi(
  apiKey: string,
  model: string,
  messages: AiChatMessage[],
): Promise<AiChatResult> {
  let res: Response
  try {
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.3,
      }),
    })
  } catch (err) {
    return {
      ok: false,
      error: `Network error calling OpenAI: ${err instanceof Error ? err.message : String(err)}`,
      code: 'network',
    }
  }

  const raw = (await res.json().catch(() => null)) as
    | {
        choices?: { message?: { content?: string } }[]
        error?: { message?: string }
      }
    | null

  if (!res.ok) {
    const msg = raw?.error?.message || `OpenAI HTTP ${res.status}`
    return { ok: false, error: msg, code: 'provider' }
  }

  const text = raw?.choices?.[0]?.message?.content?.trim()
  if (!text) {
    return { ok: false, error: 'OpenAI returned an empty response', code: 'provider' }
  }
  return { ok: true, text, provider: 'openai', model }
}

async function chatAnthropic(
  apiKey: string,
  model: string,
  messages: AiChatMessage[],
): Promise<AiChatResult> {
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n')
  const rest = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const),
      content: m.content,
    }))

  let res: Response
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: system || undefined,
        messages: rest,
      }),
    })
  } catch (err) {
    return {
      ok: false,
      error: `Network error calling Anthropic: ${err instanceof Error ? err.message : String(err)}`,
      code: 'network',
    }
  }

  const raw = (await res.json().catch(() => null)) as
    | {
        content?: { type?: string; text?: string }[]
        error?: { message?: string }
      }
    | null

  if (!res.ok) {
    const msg = raw?.error?.message || `Anthropic HTTP ${res.status}`
    return { ok: false, error: msg, code: 'provider' }
  }

  const text = raw?.content
    ?.filter((block) => block.type === 'text' && block.text)
    .map((block) => block.text)
    .join('\n')
    .trim()

  if (!text) {
    return { ok: false, error: 'Anthropic returned an empty response', code: 'provider' }
  }
  return { ok: true, text, provider: 'anthropic', model }
}

/** Shared provider call used by web renderer and Electron main. */
export async function completeAiChatWithKey(
  provider: AiProviderId,
  apiKey: string,
  messages: AiChatMessage[],
): Promise<AiChatResult> {
  if (!apiKey.trim()) return noAiKeyError()
  if (!isAiProviderId(provider)) {
    return { ok: false, error: 'Unknown AI provider', code: 'unknown' }
  }
  const model = aiProviderDef(provider).defaultModel
  if (provider === 'openai') return chatOpenAi(apiKey, model, messages)
  if (provider === 'anthropic') return chatAnthropic(apiKey, model, messages)
  return { ok: false, error: `Unsupported provider: ${provider}`, code: 'unknown' }
}
