import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ADDRESS_COMMENTS_PROMPT,
  NO_EXPLAIN_COMMENTS_REPLY,
  buildAddressCommentsPrompt,
  collectExplainComments,
  isAddressCommentsRequest,
} from './aiExplainComments.ts'

describe('Explain comments for the Agent', () => {
  it('collects every Explain comment and ignores empty ones', () => {
    const comments = collectExplainComments([
      {
        id: 'c1',
        name: 'Setup',
        comments: [
          { body: 'Use 40 observations.', author: 'user' },
          { body: '   ', author: 'user' },
        ],
      },
      { id: 'g1', name: 'Stage', kind: 'group', comments: [{ body: 'Skip groups.', author: 'user' }] },
      {
        id: 'c2',
        name: 'T-test',
        comments: [{ body: 'Show the p-value.', author: 'user' }],
      },
    ])
    assert.equal(comments.length, 2)
    assert.equal(comments[0]?.cellName, 'Setup')
    assert.equal(comments[1]?.body, 'Show the p-value.')
  })

  it('builds a prompt that lists every comment', () => {
    const prompt = buildAddressCommentsPrompt([
      { cellId: 'c1', cellName: 'Setup', body: 'Use 40 observations.', author: 'user' },
    ])
    assert.equal(isAddressCommentsRequest(prompt), true)
    assert.match(prompt, /Setup/)
    assert.match(prompt, /Use 40 observations/)
    assert.match(prompt, /say what you changed/)
    assert.equal(ADDRESS_COMMENTS_PROMPT.startsWith('Address every comment'), true)
    assert.equal(NO_EXPLAIN_COMMENTS_REPLY, 'There are no comments.')
  })
})
