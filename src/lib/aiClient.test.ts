import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'

function installMemoryStorage() {
  const map = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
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
    },
    configurable: true,
  })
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

describe('aiClient', () => {
  beforeEach(() => {
    installMemoryStorage()
    clearDom()
  })

  afterEach(() => {
    // @ts-expect-error cleanup stub
    delete globalThis.localStorage
    clearDom()
  })

  it('returns a clear no_key error when nothing is configured', async () => {
    const { completeAiChat, NO_KEY_MESSAGE } = await import('./aiClient.ts')
    const result = await completeAiChat({
      messages: [{ role: 'user', content: 'hello' }],
    })
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.equal(result.code, 'no_key')
      assert.equal(result.error, NO_KEY_MESSAGE)
      assert.match(result.error, /Settings/)
    }
  })

  it('detects create requests and leaves explain-this-cell as chat', async () => {
    const { isAgentCreateRequest } = await import('./aiClient.ts')
    assert.equal(isAgentCreateRequest('Create a T-test project'), true)
    assert.equal(isAgentCreateRequest('create a script that explains the T-test for me'), true)
    assert.equal(isAgentCreateRequest('create a script that explains the T-test for me.'), true)
    assert.equal(isAgentCreateRequest('Explain a T-test'), true)
    assert.equal(
      isAgentCreateRequest(
        'Explain what this cell does, note risks or missing steps, and suggest one focused improvement. Do not rewrite the whole cell unless asked.',
      ),
      false,
    )
    assert.equal(isAgentCreateRequest('Set analysis.R to x <- 42'), false)
    assert.equal(isAgentCreateRequest('Keep listing files'), false)
    assert.equal(isAgentCreateRequest('try again'), false)
    const { isAgentRetryRequest } = await import('./aiClient.ts')
    assert.equal(isAgentRetryRequest('try again'), true)
    assert.equal(isAgentRetryRequest('Try again please'), true)
  })

  it('buildCellAssistSystemPrompt includes cell context', async () => {
    const { buildCellAssistSystemPrompt } = await import('./aiClient.ts')
    const prompt = buildCellAssistSystemPrompt({
      cellName: 'Clean salaries',
      language: 'R',
      code: 'df <- read.csv("x.csv")',
      explanation: 'Load raw pay data',
      envNames: ['df'],
    })
    assert.match(prompt, /Clean salaries/)
    assert.match(prompt, /read\.csv/)
    assert.match(prompt, /Load raw pay data/)
    assert.match(prompt, /\bdf\b/)
    assert.match(prompt, /Cello environment instructions/)
    assert.match(prompt, /cello\.json/)
  })

  it('truncates long cell context in the Agent system prompt', async () => {
    const { buildCellAssistSystemPrompt } = await import('./aiClient.ts')
    const prompt = buildCellAssistSystemPrompt({
      cellName: 'Load',
      language: 'R',
      code: `x <- 1\n${'y <- 2\n'.repeat(400)}`,
      explanation: `Purpose ${'detail '.repeat(200)}`,
    })
    assert.match(prompt, /…\(truncated\)/)
    assert.equal(prompt.includes('y <- 2\n'.repeat(400)), false)
    assert.ok(prompt.length < 9000)
  })

  it('completeAiChatWithKey calls OpenAI-shaped endpoint', async () => {
    const { completeAiChatWithKey } = await import('./aiClient.ts')
    const originalFetch = globalThis.fetch
    const calls: { url: string; init?: RequestInit }[] = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '  OpenAI says hi  ' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiChatWithKey('openai', 'sk-test', [
        { role: 'user', content: 'hi' },
      ])
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'OpenAI says hi')
        assert.equal(result.provider, 'openai')
      }
      assert.equal(calls.length, 1)
      assert.match(calls[0].url, /api\.openai\.com/)
      const headers = calls[0].init?.headers as Record<string, string>
      assert.equal(headers.Authorization, 'Bearer sk-test')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('completeAiChatWithKey calls Anthropic-shaped endpoint', async () => {
    const { completeAiChatWithKey } = await import('./aiClient.ts')
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'Claude reply' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch

    try {
      const result = await completeAiChatWithKey('anthropic', 'sk-ant-test', [
        { role: 'system', content: 'Be brief' },
        { role: 'user', content: 'explain' },
      ])
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'Claude reply')
        assert.equal(result.provider, 'anthropic')
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('web completeAiChat uses stored key', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiChat } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>
      assert.equal(headers.Authorization, 'Bearer sk-web')
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'ok' } }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiChat({
        messages: [{ role: 'user', content: 'ping' }],
      })
      assert.equal(result.ok, true)
      if (result.ok) assert.equal(result.text, 'ok')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('desktop completeAiChat routes through IPC and never needs renderer keys', async () => {
    Object.defineProperty(globalThis, 'window', {
      value: {
        celloDesktop: {
          isDesktop: true,
          listAiKeysSync: () => ['openai'],
          aiChat: async () => ({
            ok: true,
            text: 'from main',
            provider: 'openai',
            model: 'gpt-4o-mini',
          }),
        },
      },
      configurable: true,
    })

    const { completeAiChat } = await import('./aiClient.ts')
    const result = await completeAiChat({
      messages: [{ role: 'user', content: 'ping' }],
    })
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.equal(result.text, 'from main')
      assert.equal(result.provider, 'openai')
    }
  })
})
