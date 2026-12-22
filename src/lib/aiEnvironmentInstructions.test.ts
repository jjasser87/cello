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
  })
})
