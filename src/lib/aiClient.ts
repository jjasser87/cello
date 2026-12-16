/**
 * Minimal AI chat path for the Agent helper.
 *
 * Desktop: IPC to Electron main (safeStorage key + HTTPS from Node).
 * Web: localStorage key + fetch from the renderer (local-only; not for prod secrets).
 */

import {
  completeAiChatWithKey,
  noAiKeyError,
  NO_KEY_MESSAGE,
  type AiChatMessage,
  type AiChatResult,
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

export type { AiChatMessage, AiChatResult }

export type AiChatRequest = {
  /** Override preferred provider; otherwise settings + first configured. */
  provider?: AiProviderId | null
  messages: AiChatMessage[]
}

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
}): string {
  const env = input.envNames?.length ? input.envNames.join(', ') : '(empty)'
  const explain = input.explanation?.trim() || '(none)'
  const code = input.code.length > 6000 ? `${input.code.slice(0, 6000)}\n…(truncated)` : input.code
  return [
    'You are Cello’s Agent helper inside a cell-based notebook IDE.',
    'Suggest clearly; never claim you silently edited code.',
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

export async function completeAiChat(request: AiChatRequest): Promise<AiChatResult> {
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
      })
      if (result && typeof result === 'object' && result.ok === true && typeof result.text === 'string') {
        return {
          ok: true,
          text: result.text,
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
  return completeAiChatWithKey(provider, apiKey, request.messages)
}

export { listAiKeyStatus }
