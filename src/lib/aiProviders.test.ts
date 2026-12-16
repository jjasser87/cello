import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  AI_PROVIDERS,
  isAiProviderId,
  resolveAiProvider,
} from './aiProviders.ts'

describe('aiProviders', () => {
  it('includes OpenAI and Anthropic and is extensible by id', () => {
    const ids = AI_PROVIDERS.map((p) => p.id)
    assert.ok(ids.includes('openai'))
    assert.ok(ids.includes('anthropic'))
    assert.equal(isAiProviderId('openai'), true)
    assert.equal(isAiProviderId('anthropic'), true)
    assert.equal(isAiProviderId('cursor'), false)
  })

  it('resolveAiProvider prefers configured preferred, else first configured', () => {
    assert.equal(resolveAiProvider('anthropic', ['openai', 'anthropic']), 'anthropic')
    assert.equal(resolveAiProvider('anthropic', ['openai']), 'openai')
    assert.equal(resolveAiProvider(null, ['openai', 'anthropic']), 'openai')
    assert.equal(resolveAiProvider('openai', []), null)
    assert.equal(resolveAiProvider(null, []), null)
  })
})
