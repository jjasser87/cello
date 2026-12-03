import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EDITOR_COLS,
  EDITOR_FONT_SIZE_MIN_PX,
  editorFrameWidthPx,
  fontSizeForEditorFrame,
  measureChWidthPx,
  measureEditorAvailableWidth,
} from './editorFontScale.ts'

describe('editorFontScale', () => {
  it('keeps a linear ch metric for monospace sizing', () => {
    const a = measureChWidthPx(10, 'monospace')
    const b = measureChWidthPx(20, 'monospace')
    assert.ok(a > 0)
    assert.ok(Math.abs(b / a - 2) < 0.05)
  })

  it('solves font-size so 80ch + chrome fills the frame', () => {
    const fontFamily = 'monospace'
    const padXPx = 16
    const borderPx = 1
    const fontPx = 14
    const frame = editorFrameWidthPx(fontPx, padXPx, borderPx, fontFamily)
    const solved = fontSizeForEditorFrame({
      frameWidthPx: frame,
      padXPx,
      borderPx,
      fontFamily,
    })
    assert.ok(Math.abs(solved - fontPx) < 0.2)
  })

  it('never targets more than 80 columns when scaling', () => {
    assert.equal(EDITOR_COLS, 80)
    const fontFamily = 'monospace'
    const padXPx = 10
    const borderPx = 1
    const frame = 900
    const fontPx = fontSizeForEditorFrame({
      frameWidthPx: frame,
      padXPx,
      borderPx,
      fontFamily,
    })
    const writing = frame - padXPx * 2 - borderPx * 2
    const cols = writing / measureChWidthPx(fontPx, fontFamily)
    assert.ok(Math.abs(cols - EDITOR_COLS) < 0.5)
  })

  it('clamps to the readable minimum on tiny frames', () => {
    const solved = fontSizeForEditorFrame({
      frameWidthPx: 40,
      padXPx: 10,
      borderPx: 1,
      fontFamily: 'monospace',
    })
    assert.equal(solved, EDITOR_FONT_SIZE_MIN_PX)
  })
})

describe('measureEditorAvailableWidth', () => {
  const base = {
    ribbonWidth: 52,
    panelWidth: 420,
    panelHeight: 280,
    ribbonBarSize: 42,
    minEditorFramePx: 200,
  }

  it('gives the editor workspace minus ribbon when helpers are collapsed', () => {
    const result = measureEditorAvailableWidth({
      ...base,
      workspaceInnerWidth: 1000,
      dock: 'right',
      panelOpen: false,
    })
    assert.equal(result.frameWidthPx, 1000 - 52)
    assert.equal(result.shouldCollapseHelpers, false)
  })

  it('reserves the panel floor for open side helpers when there is room', () => {
    const result = measureEditorAvailableWidth({
      ...base,
      workspaceInnerWidth: 1000,
      dock: 'right',
      panelOpen: true,
    })
    assert.equal(result.frameWidthPx, 1000 - 52 - 420)
    assert.equal(result.shouldCollapseHelpers, false)
  })

  it('collapses open side helpers when they would fall below the panel floor', () => {
    const result = measureEditorAvailableWidth({
      ...base,
      workspaceInnerWidth: 500,
      dock: 'left',
      panelOpen: true,
      minEditorFramePx: 200,
    })
    // 500 - 52 - 420 = 28 < 200 → collapse; editor then uses width minus ribbon.
    assert.equal(result.shouldCollapseHelpers, true)
    assert.equal(result.frameWidthPx, 500 - 52)
  })

  it('does not width-collapse top/bottom helpers (they track the editor)', () => {
    const result = measureEditorAvailableWidth({
      ...base,
      workspaceInnerWidth: 400,
      dock: 'top',
      panelOpen: true,
      minEditorFramePx: 300,
    })
    assert.equal(result.shouldCollapseHelpers, false)
    assert.equal(result.frameWidthPx, 400)
  })
})
