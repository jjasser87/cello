import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findJulia } from './findJulia.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('findJulia', () => {
  it('never spawns a shell (source contract)', () => {
    const finder = readFileSync(path.join(ROOT, 'server', 'findJulia.ts'), 'utf8')
    assert.equal(/spawn\(\s*['"]bash['"]/.test(finder), false)
    assert.equal(/spawn\(\s*['"]sh['"]/.test(finder), false)
    assert.equal(/spawn\(\s*['"]cmd(?:\.exe)?['"]/.test(finder), false)
    assert.equal(/command -v julia/.test(finder), false)
  })

  it('resolves julia from PATH on POSIX without a shell', async () => {
    const found = await findJulia({
      platform: 'linux',
      env: { PATH: '/opt/custom/bin:/usr/bin' },
      pathExists: async (target) => target === '/opt/custom/bin/julia',
    })
    assert.equal(found, '/opt/custom/bin/julia')
  })

  it('resolves julia.exe from Windows PATH without bash', async () => {
    const found = await findJulia({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32;C:\\Julia-1.11\\bin' },
      pathExists: async (target) => target === 'C:\\Julia-1.11\\bin\\julia.exe',
    })
    assert.equal(found, 'C:\\Julia-1.11\\bin\\julia.exe')
  })

  it('returns null when Julia is missing (soft miss, no throw)', async () => {
    const found = await findJulia({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      pathExists: async () => false,
    })
    assert.equal(found, null)
  })

  it('honors explicit override and skips PATH on miss', async () => {
    const found = await findJulia({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      override: '/custom/bin/julia',
      pathExists: async (target) => target === '/custom/bin/julia',
    })
    assert.equal(found, '/custom/bin/julia')
  })

  it('returns null for missing override without PATH fallback', async () => {
    const found = await findJulia({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      override: '/missing/julia',
      pathExists: async (target) => target === '/usr/bin/julia',
    })
    assert.equal(found, null)
  })

  it('honors CELLO_JULIA when override is empty', async () => {
    const found = await findJulia({
      platform: 'linux',
      env: { PATH: '/usr/bin', CELLO_JULIA: '/opt/julia/bin/julia' },
      pathExists: async (target) => target === '/opt/julia/bin/julia',
    })
    assert.equal(found, '/opt/julia/bin/julia')
  })
})
