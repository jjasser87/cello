import assert from 'node:assert/strict'
import { describe, it, beforeEach, afterEach } from 'node:test'

/**
 * Node doesn't have localStorage; stub a minimal in-memory store for settings.
 */
function installMemoryStorage() {
  const map = new Map<string, string>()
  const storage = {
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null
    },
    setItem(key: string, value: string) {
      map.set(key, String(value))
    },
    removeItem(key: string) {
      map.delete(key)
    },
    clear() {
      map.clear()
    },
  }
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
  })
  return storage
}

describe('app settings', () => {
  beforeEach(() => {
    installMemoryStorage()
  })

  afterEach(() => {
    // @ts-expect-error cleanup stub
    delete globalThis.localStorage
  })

  it('defaults helperDock to right, rLintEnabled off, theme dark, paths null', async () => {
    const { loadSettings } = await import('./settings.ts')
    assert.deepEqual(loadSettings(), {
      rscriptPath: null,
      pythonPath: null,
      juliaPath: null,
      helperDock: 'right',
      rLintEnabled: false,
      theme: 'dark',
    })
  })

  it('persists and restores helperDock', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    const saved = saveSettings({ helperDock: 'bottom' })
    assert.equal(saved.helperDock, 'bottom')
    assert.equal(loadSettings().helperDock, 'bottom')
    saveSettings({ helperDock: 'top' })
    assert.equal(loadSettings().helperDock, 'top')
    saveSettings({ helperDock: 'left' })
    assert.equal(loadSettings().helperDock, 'left')
  })

  it('rejects unknown dock values', async () => {
    const { loadSettings, isHelperDock } = await import('./settings.ts')
    assert.equal(isHelperDock('sideways'), false)
    localStorage.setItem('cello.settings.v0', JSON.stringify({ helperDock: 'nope' }))
    assert.equal(loadSettings().helperDock, 'right')
  })

  it('keeps rscriptPath when updating dock', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    saveSettings({ rscriptPath: '/opt/R/bin/Rscript' })
    saveSettings({ helperDock: 'left' })
    assert.deepEqual(loadSettings(), {
      rscriptPath: '/opt/R/bin/Rscript',
      pythonPath: null,
      juliaPath: null,
      helperDock: 'left',
      rLintEnabled: false,
      theme: 'dark',
    })
  })

  it('persists and restores pythonPath', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    const saved = saveSettings({ pythonPath: '/usr/bin/python3' })
    assert.equal(saved.pythonPath, '/usr/bin/python3')
    assert.equal(loadSettings().pythonPath, '/usr/bin/python3')
    saveSettings({ pythonPath: null })
    assert.equal(loadSettings().pythonPath, null)
  })

  it('persists and restores juliaPath', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    const saved = saveSettings({ juliaPath: '/usr/bin/julia' })
    assert.equal(saved.juliaPath, '/usr/bin/julia')
    assert.equal(loadSettings().juliaPath, '/usr/bin/julia')
    saveSettings({ juliaPath: null })
    assert.equal(loadSettings().juliaPath, null)
  })

  it('defaults missing pythonPath/juliaPath to null when loading legacy settings', async () => {
    const { loadSettings } = await import('./settings.ts')
    localStorage.setItem(
      'cello.settings.v0',
      JSON.stringify({ rscriptPath: '/usr/bin/Rscript', helperDock: 'right' }),
    )
    assert.equal(loadSettings().pythonPath, null)
    assert.equal(loadSettings().juliaPath, null)
    assert.equal(loadSettings().rscriptPath, '/usr/bin/Rscript')
  })

  it('persists rLintEnabled (default off)', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    assert.equal(loadSettings().rLintEnabled, false)
    const saved = saveSettings({ rLintEnabled: true })
    assert.equal(saved.rLintEnabled, true)
    assert.equal(loadSettings().rLintEnabled, true)
    saveSettings({ rLintEnabled: false })
    assert.equal(loadSettings().rLintEnabled, false)
  })

  it('defaults missing rLintEnabled to off when loading legacy settings', async () => {
    const { loadSettings } = await import('./settings.ts')
    localStorage.setItem(
      'cello.settings.v0',
      JSON.stringify({ rscriptPath: null, helperDock: 'right' }),
    )
    assert.equal(loadSettings().rLintEnabled, false)
  })

  it('persists and restores theme (default dark)', async () => {
    const { loadSettings, saveSettings, isAppTheme } = await import('./settings.ts')
    assert.equal(loadSettings().theme, 'dark')
    assert.equal(isAppTheme('bright'), true)
    assert.equal(isAppTheme('neon'), false)
    const saved = saveSettings({ theme: 'bright' })
    assert.equal(saved.theme, 'bright')
    assert.equal(loadSettings().theme, 'bright')
    saveSettings({ theme: 'dark' })
    assert.equal(loadSettings().theme, 'dark')
  })

  it('defaults missing theme to dark when loading legacy settings', async () => {
    const { loadSettings } = await import('./settings.ts')
    localStorage.setItem(
      'cello.settings.v0',
      JSON.stringify({ rscriptPath: null, helperDock: 'right', rLintEnabled: true }),
    )
    assert.equal(loadSettings().theme, 'dark')
    assert.equal(loadSettings().rLintEnabled, true)
  })

  it('rejects unknown theme values', async () => {
    const { loadSettings } = await import('./settings.ts')
    localStorage.setItem('cello.settings.v0', JSON.stringify({ theme: 'solarized' }))
    assert.equal(loadSettings().theme, 'dark')
  })

  it('persists settings via Electron desktop store across origin/localStorage resets', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    let desktopStore: Record<string, unknown> | null = null
    Object.defineProperty(globalThis, 'window', {
      value: {
        celloDesktop: {
          isDesktop: true,
          loadSettingsSync: () => desktopStore,
          saveSettingsSync: (next: Record<string, unknown>) => {
            desktopStore = { ...next }
            return { ok: true }
          },
        },
      },
      configurable: true,
    })

    try {
      saveSettings({
        rscriptPath: 'C:\\Program Files\\R\\R-4.4.2\\bin\\Rscript.exe',
        theme: 'bright',
        helperDock: 'left',
      })
      // Simulate Electron restarting on a fresh random loopback port (empty localStorage).
      localStorage.clear()

      assert.deepEqual(loadSettings(), {
        rscriptPath: 'C:\\Program Files\\R\\R-4.4.2\\bin\\Rscript.exe',
        pythonPath: null,
        juliaPath: null,
        helperDock: 'left',
        rLintEnabled: false,
        theme: 'bright',
      })
    } finally {
      // @ts-expect-error cleanup stub
      delete globalThis.window
    }
  })
})
