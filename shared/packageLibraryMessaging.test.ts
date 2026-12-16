import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  annotatePackageError,
  formatInstallFailureMessage,
  formatInstallSuccessMessage,
  isPackageLoadOrInstallError,
  libraryPolicyHint,
} from './packageLibraryMessaging.ts'

describe('libraryPolicyHint', () => {
  it('distinguishes R private install target from user/site load paths', () => {
    const hint = libraryPolicyHint('r')
    assert.match(hint, /private lib/i)
    assert.match(hint, /user\/site/i)
    assert.match(hint, /CRAN/)
    assert.match(hint, /not your RStudio/i)
  })

  it('states Python has no separate Cello private tree', () => {
    assert.match(libraryPolicyHint('python'), /no separate Cello private/i)
  })

  it('points Julia at the default shared env', () => {
    assert.match(libraryPolicyHint('julia'), /shared env/i)
  })
})

describe('isPackageLoadOrInstallError', () => {
  it('detects R / Python / Julia missing-package failures', () => {
    assert.equal(
      isPackageLoadOrInstallError(`Error in library(foo): there is no package called 'foo'`),
      true,
    )
    assert.equal(
      isPackageLoadOrInstallError('ModuleNotFoundError: No module named pandas'),
      true,
    )
    assert.equal(
      isPackageLoadOrInstallError('ArgumentError: Package Foo not found in current path'),
      true,
    )
    assert.equal(isPackageLoadOrInstallError('object not found'), false)
  })
})

describe('annotatePackageError', () => {
  it('explains R private vs user lib on library() miss', () => {
    const annotated = annotatePackageError(
      'r',
      `Error in library(ggplot2): there is no package called 'ggplot2'`,
    )
    assert.match(annotated, /there is no package called/)
    assert.match(annotated, /Cello packages:/)
    assert.match(annotated, /private lib/)
    assert.match(annotated, /RStudio/)
    assert.match(annotated, /Library…/)
  })

  it('is idempotent when already annotated', () => {
    const once = annotatePackageError('r', `there is no package called 'x'`)
    const twice = annotatePackageError('r', once)
    assert.equal(twice, once)
  })

  it('leaves unrelated errors alone', () => {
    const msg = 'object not found'
    assert.equal(annotatePackageError('r', msg), msg)
  })

  it('hints Python interpreter scope on ModuleNotFoundError', () => {
    const annotated = annotatePackageError(
      'python',
      'ModuleNotFoundError: No module named pandas',
    )
    assert.match(annotated, /Settings Python/)
    assert.match(annotated, /separate private Python lib/i)
  })

  it('hints Julia default shared env on package miss', () => {
    const annotated = annotatePackageError(
      'julia',
      'ArgumentError: Package DataFrames not found in current path',
    )
    assert.match(annotated, /shared env/)
    assert.match(annotated, /Pkg\.add|Library…/)
  })
})

describe('formatInstallSuccessMessage', () => {
  it('names the R private lib and CRAN', () => {
    const msg = formatInstallSuccessMessage('r', 'jsonlite', '/app/kernel/r/.lib')
    assert.match(msg, /jsonlite/)
    assert.match(msg, /private lib/)
    assert.match(msg, /CRAN/)
    assert.match(msg, /user\/site/)
  })
})

describe('formatInstallFailureMessage', () => {
  it('annotates pip failures with interpreter scope', () => {
    const msg = formatInstallFailureMessage(
      'python',
      'nope',
      'ERROR: Could not find a version that satisfies the requirement nope',
    )
    assert.match(msg, /Could not find a version/)
    assert.match(msg, /Cello packages:/)
    assert.match(msg, /Settings Python/)
  })
})
