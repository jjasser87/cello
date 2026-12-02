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
  // measureDesktopFitSize uses `instanceof HTMLElement` + getComputedStyle.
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
    // Without .workspace-cluster, do not invent a size.
    assert.equal(mod.measureDesktopFitSize(), null)
  })

  it('measureDesktopFitSize returns intrinsic editor+ribbon+panel + padding + drag strip', async () => {
    const window = installDom()
    const { document } = window
    document.documentElement.innerHTML = `
      <body>
        <div class="window-chrome-drag" style="height: 38px; width: 100px;"></div>
        <div class="workspace panel-open" data-dock="right" style="padding: 10px 12px;">
          <div class="workspace-cluster" style="width: 1400px; height: 400px;">
            <div class="main-window" style="width: 700px; height: 400px;"></div>
          </div>
        </div>
      </body>
    `
    document.documentElement.style.setProperty('--ribbon-width', '52px')
    document.documentElement.style.setProperty('--panel-width', '420px')
    const cluster = document.querySelector('.workspace-cluster')
    const main = document.querySelector('.main-window')
    const drag = document.querySelector('.window-chrome-drag')
    // happy-dom may not lay out CSS sizes; stub rects for the measure contract.
    // Cluster is intentionally wider than the hug (helpers fill leftover width).
    if (cluster) {
      cluster.getBoundingClientRect = () =>
        ({ width: 1400, height: 400, top: 0, left: 0, bottom: 400, right: 1400, x: 0, y: 0, toJSON() {} })
    }
    if (main) {
      main.getBoundingClientRect = () =>
        ({ width: 700, height: 400, top: 0, left: 0, bottom: 400, right: 700, x: 0, y: 0, toJSON() {} })
    }
    if (drag) {
      drag.getBoundingClientRect = () =>
        ({ width: 100, height: 38, top: 0, left: 0, bottom: 38, right: 100, x: 0, y: 0, toJSON() {} })
    }

    const mod = await import('./desktop.ts')
    const size = mod.measureDesktopFitSize()
    assert.ok(size)
    // Intrinsic hug: 700 cell + 52 ribbon + 420 panel — not the stretched 1400 cluster.
    assert.equal(size!.width, 700 + 52 + 420 + 12 + 12)
    assert.equal(size!.height, 38 + 400 + 10 + 10)
  })

  it('measureDesktopFitSize collapsed side dock omits panel width', async () => {
    const window = installDom()
    const { document } = window
    document.documentElement.innerHTML = `
      <body>
        <div class="window-chrome-drag" style="height: 0; width: 100px;"></div>
        <div class="workspace panel-collapsed" data-dock="right" style="padding: 8px 10px;">
          <div class="workspace-cluster">
            <div class="main-window"></div>
          </div>
        </div>
      </body>
    `
    document.documentElement.style.setProperty('--ribbon-width', '52px')
    document.documentElement.style.setProperty('--panel-width', '420px')
    const cluster = document.querySelector('.workspace-cluster')
    const main = document.querySelector('.main-window')
    if (cluster) {
      cluster.getBoundingClientRect = () =>
        ({ width: 752, height: 300, top: 0, left: 0, bottom: 300, right: 752, x: 0, y: 0, toJSON() {} })
    }
    if (main) {
      main.getBoundingClientRect = () =>
        ({ width: 700, height: 300, top: 0, left: 0, bottom: 300, right: 700, x: 0, y: 0, toJSON() {} })
    }

    const mod = await import('./desktop.ts')
    const size = mod.measureDesktopFitSize()
    assert.ok(size)
    assert.equal(size!.width, 700 + 52 + 10 + 10)
    assert.equal(size!.height, 300 + 8 + 8)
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
