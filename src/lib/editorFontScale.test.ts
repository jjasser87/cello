import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EDITOR_COLS,
  EDITOR_FONT_SIZE_MIN_PX,
  HELPER_COLLAPSE_HYSTERESIS_PX,
  editorFrameWidthPx,
  fontSizeForEditorFrame,
  measureChWidthPx,
  measureEditorAvailableWidth,
  shouldCollapseOpenSideHelpers,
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

  it('keeps shouldCollapse sticky through the hysteresis band', () => {
    // room = 1000 - 52 - 420 = 528; min = 520 → normally open
    const clear = measureEditorAvailableWidth({
      ...base,
      workspaceInnerWidth: 1000,
      dock: 'right',
      panelOpen: true,
      minEditorFramePx: 520,
    })
    assert.equal(clear.shouldCollapseHelpers, false)

    // Same room, but sticky: 528 < 520 + hysteresis → still collapse
    assert.ok(528 < 520 + HELPER_COLLAPSE_HYSTERESIS_PX)
    const sticky = measureEditorAvailableWidth({
      ...base,
      workspaceInnerWidth: 1000,
      dock: 'right',
      panelOpen: true,
      minEditorFramePx: 520,
      collapseSticky: true,
    })
    assert.equal(sticky.shouldCollapseHelpers, true)
  })
})

describe('shouldCollapseOpenSideHelpers', () => {
  it('collapses below the min frame and sticks until past hysteresis', () => {
    assert.equal(
      shouldCollapseOpenSideHelpers({
        roomForEditorPx: 199,
        minEditorFramePx: 200,
      }),
      true,
    )
    assert.equal(
      shouldCollapseOpenSideHelpers({
        roomForEditorPx: 200,
        minEditorFramePx: 200,
      }),
      false,
    )
    assert.equal(
      shouldCollapseOpenSideHelpers({
        roomForEditorPx: 200 + HELPER_COLLAPSE_HYSTERESIS_PX - 1,
        minEditorFramePx: 200,
        collapseSticky: true,
      }),
      true,
    )
    assert.equal(
      shouldCollapseOpenSideHelpers({
        roomForEditorPx: 200 + HELPER_COLLAPSE_HYSTERESIS_PX,
        minEditorFramePx: 200,
        collapseSticky: true,
      }),
      false,
    )
  })
})

describe('resize-loop guards (source)', () => {
  it('font scale does not ResizeObserver the cluster (avoids scale↔fit feedback)', async () => {
    const { readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    const hook = readFileSync(join(here, '../hooks/useEditorFontScale.ts'), 'utf8')
    assert.match(hook, /autoCollapsedRef/)
    assert.match(hook, /COLLAPSE_SETTLE_MS/)
    assert.match(hook, /observer\.observe\(workspace\)/)
    assert.doesNotMatch(hook, /observer\.observe\(cluster\)/)
  })

  it('desktop fit does not ResizeObserver cluster/lane (avoids font chase)', async () => {
    const { readFileSync } = await import('node:fs')
    const { join, dirname } = await import('node:path')
    const { fileURLToPath } = await import('node:url')
    const here = dirname(fileURLToPath(import.meta.url))
    const hook = readFileSync(join(here, '../hooks/useDesktopWindowFit.ts'), 'utf8')
    // Comment may mention ResizeObserver; ensure we never construct one.
    assert.doesNotMatch(hook, /new ResizeObserver/)
    assert.doesNotMatch(hook, /\.observe\(/)
    assert.match(hook, /setTimeout\(schedule,\s*280\)/)
  })
})
