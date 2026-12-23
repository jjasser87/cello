import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { agentWorkingLabel } from './aiAgentWorking.ts'

describe('Agent working labels', () => {
  it('names each in-progress phase the helper can show', () => {
    assert.equal(agentWorkingLabel({ phase: 'sent' }), 'Request sent')
    assert.equal(agentWorkingLabel({ phase: 'thinking' }), 'AI is thinking…')
    assert.equal(agentWorkingLabel({ phase: 'tools' }), 'Running tools…')
    assert.equal(
      agentWorkingLabel({ phase: 'tools', toolNames: ['apply_project_structure'] }),
      'Running tools: apply_project_structure',
    )
    assert.equal(agentWorkingLabel(null), '')
  })
})
