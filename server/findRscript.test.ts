import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findRscript, rVersionSortKey } from './findRscript.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('findRscript', () => {
  it('never spawns a shell (source contract)', () => {
    const host = readFileSync(path.join(ROOT, 'server', 'rKernelHost.ts'), 'utf8')
    const finder = readFileSync(path.join(ROOT, 'server', 'findRscript.ts'), 'utf8')
    for (const src of [host, finder]) {
      assert.equal(/spawn\(\s*['"]bash['"]/.test(src), false)
      assert.equal(/spawn\(\s*['"]sh['"]/.test(src), false)
      assert.equal(/spawn\(\s*['"]cmd(?:\.exe)?['"]/.test(src), false)
      assert.equal(/command -v Rscript/.test(src), false)
    }
    assert.match(host, /findRscript/)
  })

  it('resolves Rscript from PATH on POSIX without a shell', async () => {
    const found = await findRscript({
      platform: 'linux',
      env: { PATH: '/opt/custom/bin:/usr/bin' },
      pathExists: async (target) => target === '/opt/custom/bin/Rscript',
    })
    assert.equal(found, '/opt/custom/bin/Rscript')
  })

  it('finds CRAN R on macOS when the GUI PATH omits /usr/local/bin', async () => {
    const found = await findRscript({
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      pathExists: async (target) => target === '/usr/local/bin/Rscript',
      listDir: async () => [],
    })
    assert.equal(found, '/usr/local/bin/Rscript')
  })

  it('finds Homebrew R on Apple Silicon when PATH is the GUI default', async () => {
    const found = await findRscript({
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      pathExists: async (target) => target === '/opt/homebrew/bin/Rscript',
      listDir: async () => [],
    })
    assert.equal(found, '/opt/homebrew/bin/Rscript')
  })

  it('finds the CRAN R.framework binary when /usr/local/bin is missing', async () => {
    const found = await findRscript({
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      pathExists: async (target) =>
        target === '/Library/Frameworks/R.framework/Resources/bin/Rscript',
      listDir: async () => [],
    })
    assert.equal(found, '/Library/Frameworks/R.framework/Resources/bin/Rscript')
  })

  it('scans versioned R.framework installs on macOS', async () => {
    const found = await findRscript({
      platform: 'darwin',
      env: { PATH: '/usr/bin:/bin' },
      pathExists: async (target) =>
        target ===
        '/Library/Frameworks/R.framework/Versions/4.5-arm64/Resources/bin/Rscript',
      listDir: async (dir) => {
        if (dir === '/Library/Frameworks/R.framework/Versions') {
          return ['4.4-arm64', '4.5-arm64', 'Current']
        }
        return []
      },
    })
    assert.equal(
      found,
      '/Library/Frameworks/R.framework/Versions/4.5-arm64/Resources/bin/Rscript',
    )
  })

  it('resolves Rscript.exe from Windows PATH without bash', async () => {
    const found = await findRscript({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32;C:\\Program Files\\R\\R-4.3.3\\bin',
        ProgramFiles: 'C:\\Program Files',
      },
      pathExists: async (target) =>
        target === 'C:\\Program Files\\R\\R-4.3.3\\bin\\Rscript.exe',
      listDir: async () => [],
    })
    assert.equal(found, 'C:\\Program Files\\R\\R-4.3.3\\bin\\Rscript.exe')
  })

  it('falls back to Program Files\\R\\*\\bin on Windows', async () => {
    const found = await findRscript({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
      },
      pathExists: async (target) =>
        target === 'C:\\Program Files\\R\\R-4.4.1\\bin\\x64\\Rscript.exe',
      listDir: async (dir) => {
        if (dir === 'C:\\Program Files\\R') return ['R-4.3.3', 'R-4.4.1']
        return []
      },
    })
    assert.equal(found, 'C:\\Program Files\\R\\R-4.4.1\\bin\\x64\\Rscript.exe')
  })

  it('prefers numeric newest Windows R, not lexical order', async () => {
    assert.deepEqual(rVersionSortKey('R-4.10.0'), [4, 10, 0])
    const found = await findRscript({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
      },
      pathExists: async (target) =>
        target === 'C:\\Program Files\\R\\R-4.10.0\\bin\\Rscript.exe' ||
        target === 'C:\\Program Files\\R\\R-4.5.2\\bin\\Rscript.exe',
      listDir: async (dir) => {
        if (dir === 'C:\\Program Files\\R') return ['R-4.5.2', 'R-4.10.0']
        return []
      },
    })
    assert.equal(found, 'C:\\Program Files\\R\\R-4.10.0\\bin\\Rscript.exe')
  })

  it('skips a stale Windows version folder and uses the install that still exists', async () => {
    const found = await findRscript({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
      },
      pathExists: async (target) =>
        target === 'C:\\Program Files\\R\\R-4.4.2\\bin\\x64\\Rscript.exe',
      listDir: async (dir) => {
        if (dir === 'C:\\Program Files\\R') return ['R-4.5.2', 'R-4.4.2']
        return []
      },
    })
    assert.equal(found, 'C:\\Program Files\\R\\R-4.4.2\\bin\\x64\\Rscript.exe')
  })

  it('finds a per-user Windows R install under LOCALAPPDATA', async () => {
    const found = await findRscript({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
        LOCALAPPDATA: 'C:\\Users\\student\\AppData\\Local',
      },
      pathExists: async (target) =>
        target ===
        'C:\\Users\\student\\AppData\\Local\\Programs\\R\\R-4.5.2\\bin\\Rscript.exe',
      listDir: async (dir) => {
        if (dir === 'C:\\Users\\student\\AppData\\Local\\Programs\\R') {
          return ['R-4.5.2']
        }
        return []
      },
    })
    assert.equal(
      found,
      'C:\\Users\\student\\AppData\\Local\\Programs\\R\\R-4.5.2\\bin\\Rscript.exe',
    )
  })

  it('returns null when Rscript is missing (soft miss, no throw)', async () => {
    const found = await findRscript({
      platform: 'win32',
      env: { PATH: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' },
      pathExists: async () => false,
      listDir: async () => [],
    })
    assert.equal(found, null)
  })

  it('honors a usable Settings override over PATH', async () => {
    const found = await findRscript({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      override: '/custom/bin/Rscript',
      pathExists: async (target) =>
        target === '/custom/bin/Rscript' || target === '/usr/bin/Rscript',
    })
    assert.equal(found, '/custom/bin/Rscript')
  })

  it('does not keep a missing override; falls back to discovery', async () => {
    const found = await findRscript({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      override: '/missing/Rscript',
      pathExists: async (target) => target === '/usr/bin/Rscript',
    })
    assert.equal(found, '/usr/bin/Rscript')

    const windows = await findRscript({
      platform: 'win32',
      env: {
        PATH: 'C:\\Windows\\System32',
        ProgramFiles: 'C:\\Program Files',
      },
      override: 'C:\\Program Files\\R\\R-4.5.2\\bin\\Rscript.exe',
      pathExists: async (target) =>
        target === 'C:\\Program Files\\R\\R-4.4.2\\bin\\Rscript.exe',
      listDir: async (dir) => {
        if (dir === 'C:\\Program Files\\R') return ['R-4.4.2']
        return []
      },
    })
    assert.equal(windows, 'C:\\Program Files\\R\\R-4.4.2\\bin\\Rscript.exe')
  })

  it('honors CELLO_RSCRIPT when override is empty', async () => {
    const found = await findRscript({
      platform: 'linux',
      env: { PATH: '/usr/bin', CELLO_RSCRIPT: '/opt/R/bin/Rscript' },
      pathExists: async (target) => target === '/opt/R/bin/Rscript',
    })
    assert.equal(found, '/opt/R/bin/Rscript')

    const ignored = await findRscript({
      platform: 'linux',
      env: { PATH: '/usr/bin', CELLO_RSCRIPT: '/opt/R/bin/Rscript' },
      honorEnv: false,
      pathExists: async (target) => target === '/usr/bin/Rscript',
    })
    assert.equal(ignored, '/usr/bin/Rscript')
  })

  it('does not keep a missing CELLO_RSCRIPT path', async () => {
    const found = await findRscript({
      platform: 'linux',
      env: { PATH: '/usr/bin', CELLO_RSCRIPT: '/gone/Rscript' },
      pathExists: async (target) => target === '/usr/bin/Rscript',
    })
    assert.equal(found, '/usr/bin/Rscript')
  })

  it('simulates missing bash: lookup still succeeds via PATH walk', async () => {
    // Regression for spawn bash ENOENT — lookup must not need any shell binary.
    const shellBinaries = new Set([
      '/bin/bash',
      '/usr/bin/bash',
      'bash',
      'C:\\Windows\\System32\\bash.exe',
    ])
    const probed: string[] = []
    const found = await findRscript({
      platform: 'linux',
      env: { PATH: '/usr/local/bin:/usr/bin' },
      pathExists: async (target) => {
        probed.push(target)
        assert.equal(shellBinaries.has(target), false, `must not probe shell: ${target}`)
        return target === '/usr/local/bin/Rscript'
      },
    })
    assert.equal(found, '/usr/local/bin/Rscript')
    assert.ok(probed.includes('/usr/local/bin/Rscript'))
    assert.ok(!probed.some((p) => /bash|cmd\.exe|\bsh\b/.test(p)))
  })
})
