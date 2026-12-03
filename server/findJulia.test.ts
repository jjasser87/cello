import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  findJulia,
  juliaAppBundleCandidates,
  juliaFallbackDirs,
  juliaWindowsInstallCandidates,
} from './findJulia.ts'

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

  it('falls back to ~/.juliaup/bin when PATH is sparse (GUI / macOS)', async () => {
    const found = await findJulia({
      platform: 'darwin',
      env: { PATH: '/usr/bin', HOME: '/Users/cello' },
      pathExists: async (target) =>
        target === '/Users/cello/.juliaup/bin/julia',
      listDir: async () => [],
    })
    assert.equal(found, '/Users/cello/.juliaup/bin/julia')
  })

  it('resolves macOS Julia.app bundle when juliaup is absent', async () => {
    const found = await findJulia({
      platform: 'darwin',
      env: { PATH: '/usr/bin', HOME: '/Users/cello' },
      pathExists: async (target) =>
        target ===
        '/Applications/Julia-1.11.app/Contents/Resources/julia/bin/julia',
      listDir: async (dir) =>
        dir === '/Applications' ? ['Julia-1.10.app', 'Julia-1.11.app'] : [],
    })
    assert.equal(
      found,
      '/Applications/Julia-1.11.app/Contents/Resources/julia/bin/julia',
    )
  })

  it('falls back to %USERPROFILE%\\.juliaup\\bin on sparse Windows PATH', async () => {
    const found = await findJulia({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        USERPROFILE: 'C:\\Users\\cello',
        LOCALAPPDATA: 'C:\\Users\\cello\\AppData\\Local',
      },
      pathExists: async (target) =>
        target === 'C:\\Users\\cello\\.juliaup\\bin\\julia.exe',
      listDir: async () => [],
    })
    assert.equal(found, 'C:\\Users\\cello\\.juliaup\\bin\\julia.exe')
  })

  it('resolves Windows Program Files Julia-*.x installs when PATH/juliaup miss', async () => {
    const found = await findJulia({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        USERPROFILE: 'C:\\Users\\cello',
        LOCALAPPDATA: 'C:\\Users\\cello\\AppData\\Local',
        ProgramFiles: 'C:\\Program Files',
      },
      pathExists: async (target) =>
        target === 'C:\\Program Files\\Julia-1.11.3\\bin\\julia.exe',
      listDir: async (dir) =>
        dir === 'C:\\Program Files' ? ['Julia-1.10.0', 'Julia-1.11.3'] : [],
    })
    assert.equal(found, 'C:\\Program Files\\Julia-1.11.3\\bin\\julia.exe')
  })
})

describe('juliaFallbackDirs', () => {
  it('includes juliaup for POSIX home installs', () => {
    const dirs = juliaFallbackDirs('darwin', { HOME: '/Users/cello' })
    assert.ok(dirs.includes('/Users/cello/.juliaup/bin'))
    assert.ok(dirs.includes('/opt/homebrew/bin'))
  })

  it('includes juliaup + Local\\Programs for Windows desktop installs', () => {
    const dirs = juliaFallbackDirs('win32', {
      USERPROFILE: 'C:\\Users\\cello',
      LOCALAPPDATA: 'C:\\Users\\cello\\AppData\\Local',
    })
    assert.ok(dirs.includes('C:\\Users\\cello\\.juliaup\\bin'))
    assert.ok(dirs.includes('C:\\Users\\cello\\AppData\\Local\\juliaup\\bin'))
    assert.ok(
      dirs.includes('C:\\Users\\cello\\AppData\\Local\\Programs\\Julia\\bin'),
    )
  })
})

describe('juliaAppBundleCandidates', () => {
  it('prefers newer Julia-*.app names', async () => {
    const candidates = await juliaAppBundleCandidates({
      env: { HOME: '/Users/cello' },
      listDir: async (dir) => {
        if (dir === '/Applications') return ['Julia-1.10.app', 'Julia-1.11.app']
        if (dir === '/Users/cello/Applications') return ['Julia.app']
        return []
      },
    })
    assert.equal(
      candidates[0],
      '/Applications/Julia-1.11.app/Contents/Resources/julia/bin/julia',
    )
    assert.ok(
      candidates.includes(
        '/Users/cello/Applications/Julia.app/Contents/Resources/julia/bin/julia',
      ),
    )
  })
})

describe('juliaWindowsInstallCandidates', () => {
  it('prefers newer Julia-* Program Files names', async () => {
    const candidates = await juliaWindowsInstallCandidates({
      env: {
        USERPROFILE: 'C:\\Users\\cello',
        LOCALAPPDATA: 'C:\\Users\\cello\\AppData\\Local',
        ProgramFiles: 'C:\\Program Files',
      },
      listDir: async (dir) => {
        if (dir === 'C:\\Program Files') return ['Julia-1.10.0', 'Julia-1.11.3']
        if (dir === 'C:\\Users\\cello\\AppData\\Local\\Programs') {
          return ['Julia-1.11.1']
        }
        return []
      },
    })
    assert.equal(candidates[0], 'C:\\Program Files\\Julia-1.11.3\\bin\\julia.exe')
    assert.ok(
      candidates.includes(
        'C:\\Users\\cello\\AppData\\Local\\Programs\\Julia-1.11.1\\bin\\julia.exe',
      ),
    )
  })
})
