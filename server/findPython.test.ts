import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findPython } from './findPython.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('findPython', () => {
  it('never spawns a shell (source contract)', () => {
    const finder = readFileSync(path.join(ROOT, 'server', 'findPython.ts'), 'utf8')
    assert.equal(/spawn\(\s*['"]bash['"]/.test(finder), false)
    assert.equal(/spawn\(\s*['"]sh['"]/.test(finder), false)
    assert.equal(/spawn\(\s*['"]cmd(?:\.exe)?['"]/.test(finder), false)
    assert.equal(/command -v python/.test(finder), false)
  })

  it('resolves python3 from PATH on POSIX without a shell', async () => {
    const found = await findPython({
      platform: 'linux',
      env: { PATH: '/opt/custom/bin:/usr/bin' },
      pathExists: async (target) => target === '/opt/custom/bin/python3',
    })
    assert.equal(found, '/opt/custom/bin/python3')
  })

  it('prefers python3 over python on POSIX', async () => {
    const found = await findPython({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      pathExists: async (target) =>
        target === '/usr/bin/python3' || target === '/usr/bin/python',
    })
    assert.equal(found, '/usr/bin/python3')
  })

  it('resolves python.exe from Windows PATH without bash', async () => {
    const found = await findPython({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32;C:\\Python312' },
      pathExists: async (target) => target === 'C:\\Python312\\python.exe',
    })
    assert.equal(found, 'C:\\Python312\\python.exe')
  })

  it('returns null when Python is missing (soft miss, no throw)', async () => {
    const found = await findPython({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      pathExists: async () => false,
    })
    assert.equal(found, null)
  })

  it('honors explicit override and skips PATH on miss', async () => {
    const found = await findPython({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      override: '/custom/bin/python3',
      pathExists: async (target) => target === '/custom/bin/python3',
    })
    assert.equal(found, '/custom/bin/python3')
  })

  it('returns null for missing override without PATH fallback', async () => {
    const found = await findPython({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      override: '/missing/python3',
      pathExists: async (target) => target === '/usr/bin/python3',
    })
    assert.equal(found, null)
  })

  it('honors CELLO_PYTHON when override is empty', async () => {
    const found = await findPython({
      platform: 'linux',
      env: { PATH: '/usr/bin', CELLO_PYTHON: '/opt/conda/bin/python' },
      pathExists: async (target) => target === '/opt/conda/bin/python',
    })
    assert.equal(found, '/opt/conda/bin/python')
  })
})
