import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CELLO_CONTENT_SECURITY_POLICY,
  cspAllowsInlineStyles,
  cspAllowsJsFallbackEval,
} from './cspPolicy.ts'

describe('CELLO_CONTENT_SECURITY_POLICY', () => {
  it('allows Mermaid SVG inline styles under style-src', () => {
    assert.equal(cspAllowsInlineStyles(), true)
    assert.match(CELLO_CONTENT_SECURITY_POLICY, /style-src[^;]*'unsafe-inline'/)
  })

  it('keeps scripts locked to self (no unsafe-inline) while permitting JS fallback eval', () => {
    assert.match(CELLO_CONTENT_SECURITY_POLICY, /script-src 'self'/)
    assert.equal(cspAllowsJsFallbackEval(), true)
    assert.equal(/script-src[^;]*'unsafe-inline'/.test(CELLO_CONTENT_SECURITY_POLICY), false)
  })

  it('allows BYO AI provider HTTPS endpoints under connect-src', () => {
    assert.match(CELLO_CONTENT_SECURITY_POLICY, /connect-src[^;]*https:\/\/api\.openai\.com/)
    assert.match(CELLO_CONTENT_SECURITY_POLICY, /connect-src[^;]*https:\/\/api\.anthropic\.com/)
  })
})
