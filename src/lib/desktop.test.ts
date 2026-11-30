import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { Window } from 'happy-dom'

/**
 * Lightweight contract tests for desktop fit helpers.
 * DOM cases use happy-dom; measurement still needs a .workspace-cluster.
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
  return window
}

function clearDom(): void {
  for (const key of ['window', 'document'] as const) {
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

  it('exports measure and detection helpers', async () => {
    // Dynamic import keeps this file free of jsdom in node:test.
    const mod = await import('./desktop.ts')
    assert.equal(typeof mod.getDesktopApi, 'function')
    assert.equal(typeof mod.isDesktopShell, 'function')
    assert.equal(typeof mod.markDesktopDocument, 'function')
    assert.equal(typeof mod.measureDesktopFitSize, 'function')
  })

  it('reports no desktop API outside Electron', async () => {
    const mod = await import('./desktop.ts')
    assert.equal(mod.getDesktopApi(), null)
    assert.equal(mod.isDesktopShell(), false)
  })

  it('measureDesktopFitSize is null without a DOM cluster (no viewport fallback)', async () => {
    const mod = await import('./desktop.ts')
    // Without .workspace-cluster, hug size must not invent a viewport-based layout.
    assert.equal(mod.measureDesktopFitSize(), null)
  })

  it('markDesktopDocument adds is-desktop-darwin when platform is darwin', async () => {
    const window = installDom()
    ;(window as unknown as { celloDesktop: Record<string, unknown> }).celloDesktop = {
      isDesktop: true,
      platform: 'darwin',
      setContentSize: async () => ({}),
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
      setContentSize: async () => ({}),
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
