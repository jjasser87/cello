import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { showSidecarForOpen } from './folderOpenListing.ts'

describe('showSidecarForOpen', () => {
  it('hides .cello by default when ui omits hideSidecar', () => {
    assert.equal(showSidecarForOpen(undefined), false)
    assert.equal(showSidecarForOpen(null), false)
  })

  it('shows .cello when ui.json sets hideSidecar false (polyglot demo)', () => {
    assert.equal(showSidecarForOpen(false), true)
  })

  it('hides .cello when ui.json sets hideSidecar true', () => {
    assert.equal(showSidecarForOpen(true), false)
  })
})
