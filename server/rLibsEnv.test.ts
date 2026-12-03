import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildRWorkerEnv, DEFAULT_CRAN_REPOS } from './rLibsEnv.ts'

describe('buildRWorkerEnv', () => {
  it('prepends the Cello lib via R_LIBS and leaves R_LIBS_USER alone', () => {
    const env = buildRWorkerEnv(
      {
        PATH: '/usr/bin',
        R_LIBS_USER: '/home/me/R/x86_64-pc-linux-gnu-library/4.3',
        R_LIBS_SITE: '/usr/local/lib/R/site-library',
        KEEP: 'yes',
      },
      { libDir: '/app/kernel/r/.lib' },
    )
    assert.equal(env.R_LIBS, '/app/kernel/r/.lib')
    assert.equal(env.R_LIBS_USER, '/home/me/R/x86_64-pc-linux-gnu-library/4.3')
    assert.equal(env.R_LIBS_SITE, '/usr/local/lib/R/site-library')
    assert.equal(env.KEEP, 'yes')
    assert.equal(DEFAULT_CRAN_REPOS, 'https://cloud.r-project.org')
  })

  it('preserves an existing R_LIBS after the Cello lib', () => {
    const env = buildRWorkerEnv(
      { R_LIBS: '/extra/lib' },
      { libDir: '/cello/lib', bridgeFallbackDir: '/tmp/bridge' },
    )
    assert.match(env.R_LIBS ?? '', /^\/cello\/lib[:;]\/extra\/lib$/)
    assert.equal(env.CELLO_BRIDGE_FALLBACK_DIR, '/tmp/bridge')
  })

  it('does not force R_LIBS_USER onto the private lib (inherits system libs)', () => {
    const env = buildRWorkerEnv({}, { libDir: '/cello/lib' })
    assert.equal(env.R_LIBS, '/cello/lib')
    assert.equal(env.R_LIBS_USER, undefined)
  })
})
