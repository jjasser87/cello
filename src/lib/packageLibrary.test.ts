import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  isLibraryLanguage,
  libraryLanguageFromKernel,
} from './packageLibrary.ts'

describe('packageLibrary client helpers', () => {
  it('recognizes process library languages', () => {
    assert.equal(isLibraryLanguage('r'), true)
    assert.equal(isLibraryLanguage('python'), true)
    assert.equal(isLibraryLanguage('julia'), true)
    assert.equal(isLibraryLanguage('javascript'), false)
  })

  it('maps project languages onto Library tabs', () => {
    assert.equal(libraryLanguageFromKernel('r'), 'r')
    assert.equal(libraryLanguageFromKernel('python'), 'python')
    assert.equal(libraryLanguageFromKernel('julia'), 'julia')
    assert.equal(libraryLanguageFromKernel('javascript'), 'r')
  })
})
