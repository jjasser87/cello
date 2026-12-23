import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  completeAuditExplanation,
  explanationIsCellSpecific,
  explanationUsesTemplateDefaults,
  hasAuditChecks,
} from './aiAuditExplanation.ts'

const SPECIFIC = [
  '## Purpose',
  '',
  'Setup creates group1 and group2 for the T-test.',
  '',
  '## Inputs',
  '',
  'No earlier objects. The seed is 123.',
  '',
  '## Outputs',
  '',
  'group1 and group2, each 30 normal draws.',
  '',
  '## Expected output',
  '',
  'group1 has 30 values near mean 5, and group2 has 30 values near mean 6.',
  '',
  '## Dependencies',
  '',
  'Run Setup first.',
  '',
  '## Reasoning',
  '',
  'Two independent samples are required for an independent T-test.',
  '',
  '## Assumptions',
  '',
  'The draws are independent and roughly normal.',
  '',
  '## Checks',
  '',
  'Run this cell and inspect group1 and group2.',
  '',
  '### Enforced in code',
  '- length(group1) is 30.',
  '',
  '### For you to verify by eye',
  '- Compare the two means with 5 and 6.',
  '',
  '## Caveats',
  '',
  'A random seed still leaves sampling variation.',
  '',
].join('\n')

describe('Agent Explain markdown', () => {
  it('does not fill missing Explain sections with template text', () => {
    const md = completeAuditExplanation('Load data', '## Purpose\n\nRead the table.\n')
    assert.match(md, /Read the table/)
    assert.equal(md.includes('This cell is the Load data step.'), false)
    assert.equal(md.includes('## Checks'), false)
    assert.equal(hasAuditChecks('## Purpose\n\nPlot the data.\n'), false)
  })

  it('does not treat code comments as a substitute for Explain markdown', () => {
    const md = completeAuditExplanation('Plot', '')
    assert.equal(md, '')
    assert.equal(hasAuditChecks(md), false)
  })

  it('accepts cell-specific Explain and rejects the Setup template from the 10:12 create', () => {
    assert.equal(
      explanationIsCellSpecific(
        'Setup',
        'set.seed(123)\ngroup1 <- rnorm(30, mean = 5, sd = 1)\ngroup2 <- rnorm(30, mean = 6, sd = 1)',
        SPECIFIC,
      ),
      true,
    )
    const generic = [
      '## Purpose',
      '',
      'This cell is the Setup step.',
      '',
      '## Inputs',
      '',
      'The Setup cell reads the objects and files named in its code.',
      '',
      '## Outputs',
      '',
      'Expected output: the Setup cell produces the objects, table, plot, or printed result named in its code. That output should be specific enough to prove wrong.',
      '',
      '## Dependencies',
      '',
      'Run the earlier cells that create the objects Setup uses.',
      '',
      '## Reasoning',
      '',
      'Setup uses the approach written in this cell rather than combining later steps here.',
      '',
      '## Assumptions',
      '',
      'Setup assumes those inputs exist and have the shape this code expects.',
      '',
      '## Checks',
      '',
      'Run this cell.',
      '',
      '## Caveats',
      '',
      'The weakest point in Setup is that a finished run is not proof the result is correct.',
      '',
    ].join('\n')
    assert.equal(explanationUsesTemplateDefaults(generic), true)
    assert.equal(
      explanationIsCellSpecific(
        'Setup',
        'set.seed(123)\ngroup1 <- rnorm(30, mean = 5, sd = 1)\ngroup2 <- rnorm(30, mean = 6, sd = 1)',
        generic,
      ),
      false,
    )
  })
})
