import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  annotatePackageError,
  isLibraryLanguage,
  libraryLanguageFromKernel,
  libraryPolicyHint,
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

  it('re-exports private vs user library policy hints', () => {
    assert.match(libraryPolicyHint('r'), /private lib/i)
    assert.match(
      annotatePackageError('r', `there is no package called 'foo'`),
      /Cello packages:/,
    )
  })
})
