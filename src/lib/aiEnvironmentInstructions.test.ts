import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildCelloEnvironmentInstructions,
  CELLO_ENVIRONMENT_INSTRUCTIONS_ID,
  celloProjectFilesOpen,
} from './aiEnvironmentInstructions.ts'
import { buildCellAssistSystemPrompt } from './aiClient.ts'

describe('Cello environment instructions', () => {
  it('describes project layout, sidecar, helpers, and real-file edits', () => {
    const text = buildCelloEnvironmentInstructions({
      projectRoot: '/tmp/demo-project',
      filesSource: 'disk',
    })
    assert.match(text, new RegExp(CELLO_ENVIRONMENT_INSTRUCTIONS_ID))
    assert.match(text, /cello\.json/)
    assert.match(text, /\.cello/)
    assert.match(text, /Files/)
    assert.match(text, /Explain/)
    assert.match(text, /Agent/)
    assert.match(text, /real project files/)
    assert.match(text, /\/tmp\/demo-project/)
    assert.match(text, /full access/)
    assert.match(text, /one per task/)
    assert.match(text, /Markdown explanation/)
    assert.match(text, /apply_project_structure/)
    assert.match(text, /Flow/)
    assert.match(text, /must create multiple cells/)
    assert.match(text, /one combined cell/)
    assert.match(text, /focus auditing/)
    assert.match(text, /one AI-generated cell at a time/)
    assert.match(text, /One idea per cell/)
    assert.match(text, /Purpose, Inputs, Outputs, Dependencies, Reasoning, Assumptions, Expected output, Checks, Caveats/)
    assert.match(text, /what to test to audit/)
    assert.match(text, /Enforced in code/)
    assert.match(text, /verify by eye/)
    assert.match(text, /not proof the code is correct/)
    assert.match(text, /not only in code comments/)
    assert.match(text, /cell body must contain the code/)
    assert.match(text, /Explain markdown belongs in explanation/)
    assert.match(text, /Do not invent extra files/)
    assert.match(text, /cello\.json, the language source, Explain markdown, and Flow/)
    assert.match(text, /write_project_file and apply_project_structure/)
    assert.match(text, /Call apply_project_structure with runnable task code/)
    assert.match(text, /Do not list or read/)
    assert.match(text, /audit the claims, not just the code/)
    assert.match(text, /cell-specific explanation/)
    assert.match(text, /Expected output/)
    assert.match(text, /specific enough to be proved wrong/)
    assert.match(text, /Enforced in code/)
    assert.match(text, /For you to verify by eye/)
    assert.match(text, /Never invent results/)
    assert.match(text, /Never drop an assumption or caveat that affects the conclusion/)
    assert.match(text, /writes the full project in one turn/)
    assert.equal(text.includes('Wait for my go-ahead'), false)
    assert.equal(text.includes('Give me one cell, or one short stage, at a time'), false)
    assert.equal(text.includes('Start by asking me for the question'), false)
    assert.match(text, /Do not wait for a go-ahead/)
    assert.match(text, /Do not write one cell at a time/)
  })

  it('includes the audit rules and still says a create writes the full project', () => {
    const text = buildCelloEnvironmentInstructions({
      projectRoot: '/tmp/demo-project',
      filesSource: 'disk',
    })
    assert.match(text, /A create writes the full project in one turn/)
    assert.match(text, /Do not use template defaults/)
    assert.match(text, /Expected output/)
    assert.match(text, /Enforced in code/)
    assert.match(text, /For you to verify by eye/)
    assert.match(text, /Never invent results/)
  })

  it('forbids inventing files when no folder is open', () => {
    const text = buildCelloEnvironmentInstructions({
      projectRoot: null,
      filesSource: 'virtual',
    })
    assert.match(text, /No project folder is open/)
    assert.match(text, /Do not invent, create, or edit files/)
    assert.equal(
      celloProjectFilesOpen({ projectRoot: null, filesSource: 'virtual' }),
      false,
    )
  })

  it('Agent system prompt includes the durable instruction set every turn', () => {
    const prompt = buildCellAssistSystemPrompt({
      cellName: 'Load',
      language: 'R',
      code: 'x <- 1',
      projectRoot: '/tmp/demo-project',
      filesSource: 'disk',
    })
    assert.match(prompt, /Cello environment instructions/)
    assert.match(prompt, /cello\.json/)
    assert.match(prompt, /\.R/)
    assert.match(prompt, /must become multiple cells/)
    assert.match(prompt, /apply_project_structure/)
    assert.match(prompt, /Checks the user can run or inspect/)
    assert.match(prompt, /Do not invent extra files/)
    assert.match(prompt, /Call apply_project_structure with runnable task code/)
  })
})
