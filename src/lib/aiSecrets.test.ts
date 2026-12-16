import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

function installMemoryStorage() {
  const map = new Map<string, string>()
  const storage = {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null
    },
    setItem(key: string, value: string) {
      map.set(key, String(value))
    },
    removeItem(key: string) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  })
  return storage
}

function clearDom(): void {
  for (const key of ['window', 'document'] as const) {
    try {
      delete (globalThis as Record<string, unknown>)[key]
    } catch {
      Object.defineProperty(globalThis, key, {
        value: undefined,
        configurable: true,
        writable: true,
      })
    }
  }
}

describe('aiSecrets (web local)', () => {
  beforeEach(() => {
    installMemoryStorage()
    clearDom()
  })

  afterEach(() => {
    // @ts-expect-error cleanup stub
    delete globalThis.localStorage
    clearDom()
  })

  it('starts with no providers configured', async () => {
    const { listAiKeyStatus, configuredAiProviders, aiSecretsBackend } = await import(
      './aiSecrets.ts'
    )
    assert.equal(aiSecretsBackend(), 'web-local')
    assert.deepEqual(
      listAiKeyStatus().map((s) => ({ id: s.id, configured: s.configured })),
      [
        { id: 'openai', configured: false },
        { id: 'anthropic', configured: false },
      ],
    )
    assert.deepEqual(configuredAiProviders(), [])
  })

  it('stores keys in localStorage (not cello settings) and can remove them', async () => {
    const { setAiKey, removeAiKey, listAiKeyStatus, readWebAiKey } = await import(
      './aiSecrets.ts'
    )
    const saved = setAiKey('openai', ' sk-test-openai ')
    assert.equal(saved.ok, true)
    assert.equal(readWebAiKey('openai'), 'sk-test-openai')
    assert.equal(listAiKeyStatus().find((s) => s.id === 'openai')?.configured, true)

    const raw = localStorage.getItem('cello.ai-secrets.v0')
    assert.ok(raw)
    assert.match(raw, /sk-test-openai/)
    assert.equal(localStorage.getItem('cello.settings.v0'), null)

    const removed = removeAiKey('openai')
    assert.equal(removed.ok, true)
    assert.equal(readWebAiKey('openai'), null)
    assert.equal(listAiKeyStatus().find((s) => s.id === 'openai')?.configured, false)
  })

  it('rejects empty keys', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const result = setAiKey('anthropic', '   ')
    assert.equal(result.ok, false)
  })

  it('uses desktop IPC when available and never returns secret values from list', async () => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'window', {
      value: {
        celloDesktop: {
          isDesktop: true,
          listAiKeysSync: () => [...store.keys()],
          setAiKeySync: (provider: string, key: string) => {
            store.set(provider, key)
            return { ok: true }
          },
          removeAiKeySync: (provider: string) => {
            store.delete(provider)
            return { ok: true }
          },
        },
      },
      configurable: true,
    })

    const { setAiKey, listAiKeyStatus, aiSecretsBackend, readWebAiKey, removeAiKey } =
      await import('./aiSecrets.ts')
    assert.equal(aiSecretsBackend(), 'desktop-secure')
    assert.equal(setAiKey('anthropic', 'sk-ant-secret').ok, true)
    assert.equal(store.get('anthropic'), 'sk-ant-secret')
    assert.deepEqual(
      listAiKeyStatus().map((s) => ({ id: s.id, configured: s.configured })),
      [
        { id: 'openai', configured: false },
        { id: 'anthropic', configured: true },
      ],
    )
    assert.equal(readWebAiKey('anthropic'), null)
    assert.equal(removeAiKey('anthropic').ok, true)
    assert.equal(store.has('anthropic'), false)
  })
})
