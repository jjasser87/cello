/**
 * BYO AI API key storage.
 *
 * Desktop (Electron): encrypted via safeStorage in userData — never written to
 * cello.json, settings.json, or project files. Renderer talks through IPC;
 * decrypted keys stay in the main process for chat requests.
 *
 * Web / Vite: localStorage only, with an explicit “not for production secrets”
 * banner in Settings. Fine for local experimentation.
 */

import { AI_PROVIDERS, isAiProviderId, type AiProviderId } from './aiProviders.ts'
import { getDesktopApi } from './desktop.ts'

const WEB_KEY = 'cello.ai-secrets.v0'

export type AiKeyStatus = {
  id: AiProviderId
  label: string
  configured: boolean
}

export type AiSecretsBackend = 'desktop-secure' | 'web-local'

export function aiSecretsBackend(): AiSecretsBackend {
  const desktop = getDesktopApi()
  if (desktop?.isDesktop && typeof desktop.listAiKeysSync === 'function') {
    return 'desktop-secure'
  }
  return 'web-local'
}

function emptyBag(): Record<AiProviderId, string | null> {
  const bag: Record<string, string | null> = {}
  for (const p of AI_PROVIDERS) bag[p.id] = null
  return bag as Record<AiProviderId, string | null>
}

function readWebBag(): Record<AiProviderId, string | null> {
  const bag = emptyBag()
  try {
    if (typeof localStorage === 'undefined') return bag
    const raw = localStorage.getItem(WEB_KEY)
    if (!raw) return bag
    const parsed = JSON.parse(raw) as Record<string, unknown>
    for (const p of AI_PROVIDERS) {
      const val = parsed[p.id]
      bag[p.id] = typeof val === 'string' && val.trim() ? val.trim() : null
    }
  } catch {
    /* ignore corrupt storage */
  }
  return bag
}

function writeWebBag(bag: Record<AiProviderId, string | null>): void {
  if (typeof localStorage === 'undefined') return
  const out: Record<string, string> = {}
  for (const p of AI_PROVIDERS) {
    const val = bag[p.id]
    if (val) out[p.id] = val
  }
  try {
    if (Object.keys(out).length === 0) {
      localStorage.removeItem(WEB_KEY)
    } else {
      localStorage.setItem(WEB_KEY, JSON.stringify(out))
    }
  } catch {
    /* quota / private mode */
  }
}

/** Status for Settings / Agent — never returns secret values. */
export function listAiKeyStatus(): AiKeyStatus[] {
  const desktop = getDesktopApi()
  if (desktop?.isDesktop && typeof desktop.listAiKeysSync === 'function') {
    try {
      const listed = desktop.listAiKeysSync()
      const configured = new Set(
        (Array.isArray(listed) ? listed : [])
          .filter((id): id is string => typeof id === 'string')
          .filter(isAiProviderId),
      )
      return AI_PROVIDERS.map((p) => ({
        id: p.id,
        label: p.label,
        configured: configured.has(p.id),
      }))
    } catch {
      /* fall through to empty */
    }
  }

  const bag = readWebBag()
  return AI_PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    configured: Boolean(bag[p.id]),
  }))
}

export function configuredAiProviders(): AiProviderId[] {
  return listAiKeyStatus()
    .filter((s) => s.configured)
    .map((s) => s.id)
}

export function setAiKey(
  provider: AiProviderId,
  key: string,
): { ok: true } | { ok: false; error: string } {
  if (!isAiProviderId(provider)) {
    return { ok: false, error: 'Unknown AI provider' }
  }
  const trimmed = key.trim()
  if (!trimmed) {
    return { ok: false, error: 'API key is empty' }
  }

  const desktop = getDesktopApi()
  if (desktop?.isDesktop && typeof desktop.setAiKeySync === 'function') {
    try {
      const result = desktop.setAiKeySync(provider, trimmed)
      if (result && typeof result === 'object' && result.ok === true) return { ok: true }
      const error =
        result && typeof result === 'object' && typeof result.error === 'string'
          ? result.error
          : 'Could not save API key'
      return { ok: false, error }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const bag = readWebBag()
  bag[provider] = trimmed
  writeWebBag(bag)
  return { ok: true }
}

export function removeAiKey(
  provider: AiProviderId,
): { ok: true } | { ok: false; error: string } {
  if (!isAiProviderId(provider)) {
    return { ok: false, error: 'Unknown AI provider' }
  }

  const desktop = getDesktopApi()
  if (desktop?.isDesktop && typeof desktop.removeAiKeySync === 'function') {
    try {
      const result = desktop.removeAiKeySync(provider)
      if (result && typeof result === 'object' && result.ok === true) return { ok: true }
      const error =
        result && typeof result === 'object' && typeof result.error === 'string'
          ? result.error
          : 'Could not remove API key'
      return { ok: false, error }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  const bag = readWebBag()
  bag[provider] = null
  writeWebBag(bag)
  return { ok: true }
}

/**
 * Web-only: read a decrypted key for direct fetch.
 * Desktop chat must use IPC (`completeAiChat`) so keys stay in main.
 */
export function readWebAiKey(provider: AiProviderId): string | null {
  if (aiSecretsBackend() !== 'web-local') return null
  return readWebBag()[provider]
}
