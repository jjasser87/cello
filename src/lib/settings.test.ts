import assert from 'node:assert/strict'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { Window } from 'happy-dom'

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

function installDom(): Window {
  const window = new Window({ url: 'https://localhost/' })
  const assign = (key: string, value: unknown) => {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    })
  }
  assign('window', window)
  assign('document', window.document)
  return window
}

function clearDom(): void {
  for (const key of ['window', 'document'] as const) {
    try {
      delete (globalThis as Record<string, unknown>)[key]
    } catch {
      Object.defineProperty(globalThis, key, {
        value: undefined,
        configurable: true,
        writable: true,
      })
    }
  }
}

describe('app settings', () => {
  beforeEach(() => {
    installMemoryStorage()
  })

  afterEach(() => {
    // @ts-expect-error cleanup stub
    delete globalThis.localStorage
    clearDom()
  })

  it('defaults helperDock to right, rLintEnabled off, theme dark, paths null, aiProvider null, lastProjectFolder null', async () => {
    const { loadSettings } = await import('./settings.ts')
    assert.deepEqual(loadSettings(), {
      rscriptPath: null,
      pythonPath: null,
      juliaPath: null,
      helperDock: 'right',
      rLintEnabled: false,
      theme: 'dark',
      aiProvider: null,
      lastProjectFolder: null,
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
      aiProvider: null,
      lastProjectFolder: null,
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
        aiProvider: null,
        lastProjectFolder: null,
      })
    } finally {
      clearDom()
    }
  })

  it('persists and restores lastProjectFolder', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    assert.equal(loadSettings().lastProjectFolder, null)
    const saved = saveSettings({ lastProjectFolder: '/Users/me/projects/cello-demo' })
    assert.equal(saved.lastProjectFolder, '/Users/me/projects/cello-demo')
    assert.equal(loadSettings().lastProjectFolder, '/Users/me/projects/cello-demo')
    saveSettings({ lastProjectFolder: '  /tmp/other  ' })
    assert.equal(loadSettings().lastProjectFolder, '/tmp/other')
    saveSettings({ lastProjectFolder: null })
    assert.equal(loadSettings().lastProjectFolder, null)
  })

  it('defaults missing lastProjectFolder to null when loading legacy settings', async () => {
    const { loadSettings } = await import('./settings.ts')
    localStorage.setItem(
      'cello.settings.v0',
      JSON.stringify({ rscriptPath: null, helperDock: 'right', theme: 'dark' }),
    )
    assert.equal(loadSettings().lastProjectFolder, null)
  })

  it('persists preferred aiProvider without storing API keys', async () => {
    const { loadSettings, saveSettings } = await import('./settings.ts')
    const saved = saveSettings({ aiProvider: 'anthropic' })
    assert.equal(saved.aiProvider, 'anthropic')
    assert.equal(loadSettings().aiProvider, 'anthropic')
    const raw = localStorage.getItem('cello.settings.v0')
    assert.ok(raw)
    assert.equal(raw.includes('sk-'), false)
    assert.equal(raw.includes('apiKey'), false)
    saveSettings({ aiProvider: null })
    assert.equal(loadSettings().aiProvider, null)
  })

  it('rejects unknown aiProvider values', async () => {
    const { loadSettings } = await import('./settings.ts')
    localStorage.setItem('cello.settings.v0', JSON.stringify({ aiProvider: 'cursor' }))
    assert.equal(loadSettings().aiProvider, null)
  })

  it('applyTheme sets data-theme and light color-scheme for Bright in the browser', async () => {
    installDom()
    const { applyTheme } = await import('./settings.ts')
    applyTheme('bright')
    assert.equal(document.documentElement.dataset.theme, 'bright')
    assert.equal(document.documentElement.style.colorScheme, 'light')
    applyTheme('dark')
    assert.equal(document.documentElement.dataset.theme, 'dark')
    assert.equal(document.documentElement.style.colorScheme, 'dark')
  })

  it('applyTheme sets light color-scheme on Windows desktop Bright and syncs overlay', async () => {
    const win = installDom()
    const overlayThemes: string[] = []
    Object.defineProperty(win, 'celloDesktop', {
      value: {
        isDesktop: true,
        platform: 'win32',
        assertTitleBarOverlay: async (theme: string) => {
          overlayThemes.push(theme)
          return { ok: true, applied: true, theme }
        },
      },
      configurable: true,
    })
    const { applyTheme } = await import('./settings.ts')
    applyTheme('bright')
    assert.equal(document.documentElement.dataset.theme, 'bright')
    assert.equal(document.documentElement.style.colorScheme, 'light')
    assert.deepEqual(overlayThemes, ['bright'])
    applyTheme('dark')
    assert.equal(document.documentElement.style.colorScheme, 'dark')
    assert.deepEqual(overlayThemes, ['bright', 'dark'])
  })
})
