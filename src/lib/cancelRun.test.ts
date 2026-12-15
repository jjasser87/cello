import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CANCELLED_LABEL,
  KERNEL_RESTART_WARNING,
  buildCancelledConsole,
  cancelledBetweenCellsLines,
  cancelledConsoleLines,
} from './cancelRun.ts'
import type { RunArtifacts } from './runtime.ts'

const base: RunArtifacts = {
  logs: ['step 1'],
  plot: null,
  table: null,
  env: [],
  cancelled: true,
}

describe('cancelledConsoleLines', () => {
  it('appends Cancelled after partial output', () => {
    assert.deepEqual(cancelledConsoleLines(base), ['step 1', CANCELLED_LABEL])
  })

  it('warns that Env was lost when the kernel restarted', () => {
    const lines = cancelledConsoleLines({ ...base, restarted: true })
    assert.equal(lines.at(-2), CANCELLED_LABEL)
    assert.equal(lines.at(-1), KERNEL_RESTART_WARNING)
    assert.match(KERNEL_RESTART_WARNING, /Env variables were cleared/)
  })
})

describe('buildCancelledConsole', () => {
  it('marks the console entry cancelled without an error status', () => {
    const { entry, reused, lines } = buildCancelledConsole({
      cellId: 'c1',
      cellName: 'Load',
      code: 'x <- 1',
      result: base,
    })
    assert.equal(entry.status, 'cancelled')
    assert.equal(entry.cellId, 'c1')
    assert.equal(entry.sourceCode, 'x <- 1')
    assert.equal(entry.text, lines.join('\n'))
    assert.equal(reused, false)
  })

  it('reuses the previous console row when the source is unchanged', () => {
    const first = buildCancelledConsole({
      cellId: 'c1',
      cellName: 'Load',
      code: 'x <- 1',
      result: base,
    })
    const second = buildCancelledConsole({
      cellId: 'c1',
      cellName: 'Load',
      code: 'x <- 1',
      result: { ...base, restarted: true },
      previousConsole: first.entry,
    })
    assert.equal(second.reused, true)
    assert.equal(second.entry.id, first.entry.id)
    assert.match(second.entry.text, /Env variables were cleared/)
  })
})

describe('cancelledBetweenCellsLines', () => {
  it('reports Cancelled and optional restart warning', () => {
    assert.deepEqual(cancelledBetweenCellsLines(false), [CANCELLED_LABEL])
    assert.deepEqual(cancelledBetweenCellsLines(true), [
      CANCELLED_LABEL,
      KERNEL_RESTART_WARNING,
    ])
  })
})
