import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Window } from 'happy-dom'

/**
 * Lightweight contract tests for desktop shell helpers.
 */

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
  assign('HTMLElement', window.HTMLElement)
  assign('Element', window.Element)
  assign('getComputedStyle', window.getComputedStyle.bind(window))
  return window
}

function clearDom(): void {
  for (const key of [
    'window',
    'document',
    'HTMLElement',
    'Element',
    'getComputedStyle',
  ] as const) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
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

describe('desktop module contract', () => {
  afterEach(() => {
    clearDom()
  })

  it('exports detection helpers (no window auto-fit measure API)', async () => {
    const mod = await import('./desktop.ts')
    assert.equal(typeof mod.getDesktopApi, 'function')
    assert.equal(typeof mod.isDesktopShell, 'function')
    assert.equal(typeof mod.markDesktopDocument, 'function')
    assert.equal(
      'measureDesktopFitSize' in mod,
      false,
      'auto-fit measure helper must stay removed',
    )
  })

  it('reports no desktop API outside Electron', async () => {
    const mod = await import('./desktop.ts')
    assert.equal(mod.getDesktopApi(), null)
    assert.equal(mod.isDesktopShell(), false)
  })

  it('desktop API / Electron bridge has no setContentSize auto-fit path', async () => {
    const { readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(join(here, 'desktop.ts'), 'utf8')
    assert.doesNotMatch(source, /setContentSize/)
    assert.doesNotMatch(source, /measureDesktopFitSize/)
    assert.doesNotMatch(source, /DesktopContentSizeMode/)

    const preload = readFileSync(join(here, '../../electron/preload.cjs'), 'utf8')
    assert.doesNotMatch(preload, /setContentSize/)
    assert.doesNotMatch(preload, /cello:set-content-size/)

    const main = readFileSync(join(here, '../../electron/main.ts'), 'utf8')
    assert.doesNotMatch(main, /cello:set-content-size/)
    assert.doesNotMatch(main, /win\.setContentSize/)
  })

  it('desktop bridge exposes AI key IPC without auto window resize helpers', async () => {
    const { readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    const preload = readFileSync(join(here, '../../electron/preload.cjs'), 'utf8')
    assert.match(preload, /listAiKeysSync/)
    assert.match(preload, /setAiKeySync/)
    assert.match(preload, /removeAiKeySync/)
    assert.match(preload, /aiChat/)
    assert.match(preload, /cello:ai-chat/)

    const main = readFileSync(join(here, '../../electron/main.ts'), 'utf8')
    assert.match(main, /safeStorage/)
    assert.match(main, /ai-secrets\.json/)
    assert.match(main, /cello:ai-chat/)
    assert.match(main, /normalizeAiToolDefinitions/)
    assert.doesNotMatch(main, /setContentSize/)
  })

  it('desktop bridge can reopen a folder path for startup restore', async () => {
    const { readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    const preload = readFileSync(join(here, '../../electron/preload.cjs'), 'utf8')
    assert.match(preload, /openFolderPath/)
    assert.match(preload, /cello:open-folder-path/)

    const main = readFileSync(join(here, '../../electron/main.ts'), 'utf8')
    assert.match(main, /cello:open-folder-path/)
    assert.match(main, /Folder no longer exists/)
    assert.match(main, /process\.resourcesPath/)
    assert.match(main, /kernelSpawnRoot/)
    assert.doesNotMatch(main, /root: appRoot\(\)/)

    const desktop = readFileSync(join(here, 'desktop.ts'), 'utf8')
    assert.match(desktop, /openFolderPath\?:/)
  })

  it('markDesktopDocument adds is-desktop-darwin when platform is darwin', async () => {
    const window = installDom()
    ;(window as unknown as { celloDesktop: Record<string, unknown> }).celloDesktop = {
      isDesktop: true,
      platform: 'darwin',
      minimize: async () => ({}),
      maximizeToggle: async () => ({}),
      close: async () => ({}),
    }

    const mod = await import('./desktop.ts')
    mod.markDesktopDocument()
    assert.equal(document.documentElement.classList.contains('is-desktop'), true)
    assert.equal(
      document.documentElement.classList.contains('is-desktop-darwin'),
      true,
    )
  })

  it('markDesktopDocument does not add is-desktop-darwin on win32', async () => {
    const window = installDom()
    ;(window as unknown as { celloDesktop: Record<string, unknown> }).celloDesktop = {
      isDesktop: true,
      platform: 'win32',
      minimize: async () => ({}),
      maximizeToggle: async () => ({}),
      close: async () => ({}),
    }

    const mod = await import('./desktop.ts')
    mod.markDesktopDocument()
    assert.equal(document.documentElement.classList.contains('is-desktop'), true)
    assert.equal(
      document.documentElement.classList.contains('is-desktop-darwin'),
      false,
    )
  })
})
