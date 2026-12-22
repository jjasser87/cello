import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { completeAuditExplanation, hasAuditChecks } from './aiAuditExplanation.ts'

describe('Agent Explain markdown', () => {
  it('fills Checks the user can run or inspect when the Agent omitted them', () => {
    const md = completeAuditExplanation('Load data', '## Purpose\n\nRead the table.\n')
    assert.match(md, /## Purpose/)
    assert.match(md, /Read the table/)
    assert.match(md, /## Checks/)
    assert.match(md, /Enforced in code/)
    assert.match(md, /verify by eye/)
    assert.equal(hasAuditChecks(md), true)
  })

  it('does not treat code comments as a substitute for Explain markdown', () => {
    const md = completeAuditExplanation('Plot', '')
    assert.match(md, /## Checks/)
    assert.equal(hasAuditChecks('## Purpose\n\nPlot the data.\n'), false)
  })
})
