/**
 * Bring-your-own AI provider registry.
 *
 * Extensible list of chat providers Cello can call with a user-supplied API key.
 * Keys themselves live in `aiSecrets` (never in cello.json / AppSettings).
 */

export type AiProviderId = 'openai' | 'anthropic'

export type AiProviderDef = {
  id: AiProviderId
  label: string
  /** Default chat model when the user has not overridden one. */
  defaultModel: string
  /** Docs / console URL hint (not fetched). */
  keyHint: string
}

export const AI_PROVIDERS: readonly AiProviderDef[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    keyHint: 'sk-… from platform.openai.com',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    defaultModel: 'claude-sonnet-4-20250514',
    keyHint: 'sk-ant-… from console.anthropic.com',
  },
] as const

const PROVIDER_IDS = AI_PROVIDERS.map((p) => p.id)

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value)
}

export function aiProviderDef(id: AiProviderId): AiProviderDef {
  const found = AI_PROVIDERS.find((p) => p.id === id)
  if (!found) throw new Error(`Unknown AI provider: ${id}`)
  return found
}

/** Pick a configured provider: preferred if set+configured, else first configured. */
export function resolveAiProvider(
  preferred: AiProviderId | null,
  configured: readonly AiProviderId[],
): AiProviderId | null {
  if (preferred && configured.includes(preferred)) return preferred
  return configured[0] ?? null
}
