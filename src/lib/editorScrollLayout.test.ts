import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { EDITOR_SCROLL_LAYOUT } from './editorScrollLayout.ts'

const cssPath = join(dirname(fileURLToPath(import.meta.url)), '../index.css')
/** Normalize CRLF so Windows CI matches the same selectors as local LF checkouts. */
const css = readFileSync(cssPath, 'utf8').replace(/\r\n/g, '\n')
const cellEditorPath = join(
  dirname(fileURLToPath(import.meta.url)),
  '../components/CellEditor.tsx',
)
const cellEditor = readFileSync(cellEditorPath, 'utf8')

function ruleBlock(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Exact selector only — skip shared groups like ".code-highlight,\n.code-area".
  const exact = new RegExp(`(?<!,)\\s*\\n${escaped}\\s*\\{([^}]*)\\}`, 'm')
  const match = css.match(exact)
  assert.ok(match, `expected CSS rule for ${selector}`)
  return match[1] ?? ''
}

function declares(block: string, property: string, value: string) {
  const re = new RegExp(
    `${property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*${value.replace(
      /[.*+?^${}()|[\]\\]/g,
      '\\$&',
    )}\\s*;`,
  )
  assert.match(block, re, `expected ${property}: ${value}`)
}

describe('EDITOR_SCROLL_LAYOUT', () => {
  it('keeps an 80ch writing surface with internal overflow scroll', () => {
    assert.equal(EDITOR_SCROLL_LAYOUT.writingWidth, '80ch')
    assert.equal(EDITOR_SCROLL_LAYOUT.maxWritingWidth, '80ch')
    assert.equal(EDITOR_SCROLL_LAYOUT.frameHeight, 'calc(100% - 2rem)')
    assert.equal(EDITOR_SCROLL_LAYOUT.frameMinHeight, '0')
    assert.equal(
      EDITOR_SCROLL_LAYOUT.surfaceMinHeight,
      'max(220px, var(--ribbon-track-min))',
    )
    assert.equal(EDITOR_SCROLL_LAYOUT.overflow, 'auto')
    assert.equal(EDITOR_SCROLL_LAYOUT.whiteSpace, 'pre')
    assert.equal(EDITOR_SCROLL_LAYOUT.scrollbarWidth, 'none')
    assert.equal(EDITOR_SCROLL_LAYOUT.helpersFillCluster, '100%')
    assert.equal(
      EDITOR_SCROLL_LAYOUT.editorFrameMaxWidth,
      'var(--cell-frame-width, calc(80ch + (var(--cell-pad-x) * 2) + (var(--cell-border) * 2)))',
    )
    assert.equal(
      EDITOR_SCROLL_LAYOUT.editorFontSize,
      'var(--editor-font-size, 0.92rem)',
    )
  })
})

describe('editor scroll CSS contract', () => {
  it('keeps .code-area at 80ch and scrolls overflow inside the editor', () => {
    const block = ruleBlock('.code-area')
    declares(block, 'width', EDITOR_SCROLL_LAYOUT.writingWidth)
    declares(block, 'max-width', EDITOR_SCROLL_LAYOUT.maxWritingWidth)
    declares(block, 'height', EDITOR_SCROLL_LAYOUT.frameHeight)
    declares(block, 'min-height', EDITOR_SCROLL_LAYOUT.frameMinHeight)
    declares(block, 'max-height', 'none')
    declares(block, 'overflow', EDITOR_SCROLL_LAYOUT.overflow)
    declares(block, 'scrollbar-width', EDITOR_SCROLL_LAYOUT.scrollbarWidth)
  })

  it('keeps the ribbon-track floor on .workspace-lane while the surface absolute-fills', () => {
    const lane = ruleBlock('.workspace-lane')
    declares(lane, 'min-height', EDITOR_SCROLL_LAYOUT.surfaceMinHeight)
    declares(lane, 'flex', '1 1 0')
    const surface = ruleBlock('.code-surface')
    declares(surface, 'position', 'absolute')
    declares(surface, 'inset', '0')
    declares(surface, 'min-height', '0')
  })

  it('hides native scrollbar chrome on .code-area', () => {
    assert.match(css, /\.code-area::-webkit-scrollbar\s*\{[^}]*width:\s*0/s)
    assert.match(css, /\.code-area::-webkit-scrollbar\s*\{[^}]*height:\s*0/s)
  })

  it('keeps long lines on one row so horizontal scroll is available', () => {
    const shared = ruleBlock('.code-highlight,\n.code-area')
    const block =
      shared.trim().length > 0 ? shared : ruleBlock('.code-highlight, .code-area')
    declares(block, 'white-space', EDITOR_SCROLL_LAYOUT.whiteSpace)
  })

  it('defines bottom and right edge shade cues for overflow', () => {
    assert.match(css, /\.code-surface-fade-y\s*\{/)
    assert.match(css, /\.code-surface-fade-x\s*\{/)
    assert.match(
      css,
      /\.code-surface\[data-more-below='true'\]\s*\.code-surface-fade-y\s*\{[^}]*opacity:\s*1/s,
    )
    assert.match(
      css,
      /\.code-surface\[data-more-right='true'\]\s*\.code-surface-fade-x\s*\{[^}]*opacity:\s*1/s,
    )
  })

  it('fills the OS window while keeping the editor cluster max-content wide when helpers are collapsed', () => {
    assert.match(css, /\.app-shell\s*\{[^}]*height:\s*100vh/s)
    assert.match(css, /\.app-shell\s*\{[^}]*display:\s*flex/s)
    assert.match(css, /\.workspace\s*\{[^}]*flex:\s*1 1 0/s)
    assert.match(css, /\.workspace-cluster\s*\{[^}]*flex:\s*1 1 0/s)
    assert.match(css, /\.cell-editor\s*\{[^}]*flex:\s*1 1 0/s)
    assert.match(css, /\.main-window\s*\{[^}]*flex:\s*1 1 0/s)
    assert.match(
      css,
      /\.workspace-cluster,\s*\n\.cell-editor,\s*\n\.workspace-lane\s*\{[^}]*width:\s*max-content/s,
    )
    assert.match(
      css,
      /html\.is-desktop \.app-shell\s*\{[^}]*height:\s*100vh/s,
    )
    assert.doesNotMatch(
      css,
      /html\.is-desktop \.app-shell,\s*\nhtml\.is-desktop \.workspace\s*\{[^}]*width:\s*max-content/s,
    )
  })

  it('lets open helpers fill leftover width while the editor frame stays cell-width', () => {
    assert.match(
      css,
      /\.workspace\.panel-open \.workspace-cluster,\s*\n\.workspace\.panel-open \.cell-editor,\s*\n\.workspace\.panel-open \.workspace-lane\s*\{[^}]*width:\s*100%/s,
    )
    const main = ruleBlock('.main-window')
    declares(main, 'max-width', EDITOR_SCROLL_LAYOUT.editorFrameMaxWidth)
    assertsPanelShellFillsLeftover()
  })

  it('scales editor font via --editor-font-size while keeping 80ch', () => {
    assert.match(css, /@property --editor-font-size/)
    const main = ruleBlock('.main-window')
    declares(main, 'font-size', EDITOR_SCROLL_LAYOUT.editorFontSize)
    const editor = ruleBlock('.cell-editor')
    declares(editor, 'font-size', EDITOR_SCROLL_LAYOUT.editorFontSize)
  })

  it('exposes a col-resize handle on the editor frame', () => {
    assert.match(css, /\.editor-resize-handle\s*\{[^}]*cursor:\s*col-resize/s)
    assert.match(cellEditor, /editor-resize-handle/)
    assert.match(cellEditor, /Resize editor cell/)
  })
})

function assertsPanelShellFillsLeftover() {
  assert.match(
    css,
    /\.side-shell\.is-open\s*\{[^}]*width:\s*max\(\s*calc\(var\(--ribbon-width\) \+ var\(--panel-width\)\),\s*calc\(100% - var\(--cell-frame-width\)\)\s*\)/s,
  )
  assert.match(
    css,
    /\.side-shell\.is-open \.side-panel-slot\s*\{[^}]*min-width:\s*var\(--panel-width\)/s,
  )
  const panel = ruleBlock('.side-panel')
  declares(panel, 'width', '100%')
  declares(panel, 'min-width', 'var(--panel-width)')
}

describe('CellEditor auto-grow guard', () => {
  it('does not set textarea height from scrollHeight', () => {
    assert.doesNotMatch(cellEditor, /scrollHeight/)
    assert.doesNotMatch(cellEditor, /style\.height\s*=/)
  })

  it('wires overflow shade cues on the code surface', () => {
    assert.match(cellEditor, /useOverflowFade/)
    assert.match(cellEditor, /data-more-below/)
    assert.match(cellEditor, /data-more-right/)
    assert.match(cellEditor, /code-surface-fade-y/)
    assert.match(cellEditor, /code-surface-fade-x/)
  })

  it('keeps stage overview inside the fixed code-surface frame', () => {
    assert.match(cellEditor, /code-surface is-stage/)
    assert.match(cellEditor, /stage-surface/)
    assert.match(cellEditor, /stageMoreBelow/)
  })
})

const appPath = join(dirname(fileURLToPath(import.meta.url)), '../App.tsx')
const appSource = readFileSync(appPath, 'utf8')

describe('editor font scale wiring', () => {
  it('hooks useEditorFontScale from App with helper collapse', () => {
    assert.match(appSource, /useEditorFontScale/)
    assert.match(appSource, /collapseSidePanel/)
  })
})

describe('stage frame CSS contract', () => {
  it('keeps .stage-surface on the same 80ch flex frame as .code-area', () => {
    const block = ruleBlock('.stage-surface')
    declares(block, 'width', EDITOR_SCROLL_LAYOUT.writingWidth)
    declares(block, 'max-width', EDITOR_SCROLL_LAYOUT.maxWritingWidth)
    declares(block, 'height', EDITOR_SCROLL_LAYOUT.frameHeight)
    declares(block, 'min-height', EDITOR_SCROLL_LAYOUT.frameMinHeight)
    declares(block, 'max-height', 'none')
    declares(block, 'overflow', EDITOR_SCROLL_LAYOUT.overflow)
    declares(block, 'scrollbar-width', EDITOR_SCROLL_LAYOUT.scrollbarWidth)
  })

  it('keeps ribbon items from shrinking below the track size', () => {
    const block = ruleBlock('.ribbon-item')
    declares(block, 'flex', `1 0 var(--ribbon-item-size)`)
    declares(block, 'min-height', 'var(--ribbon-item-size)')
  })
})
