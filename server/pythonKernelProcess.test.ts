import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  PythonKernelProcess,
  normalizePythonSource,
  resolvePythonKernelPaths,
} from './pythonKernelProcess.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('resolvePythonKernelPaths', () => {
  it('defaults to repo kernel/python paths', () => {
    const paths = resolvePythonKernelPaths()
    assert.equal(paths.root, ROOT)
    assert.equal(paths.worker, path.join(ROOT, 'kernel', 'python', 'worker.py'))
  })

  it('accepts packaged-style worker overrides', () => {
    const root = path.join(ROOT, 'packaged-app')
    const worker = path.join(ROOT, 'resources', 'kernel', 'python', 'worker.py')
    const paths = resolvePythonKernelPaths({ root, workerPath: worker })
    assert.equal(paths.root, root)
    assert.equal(paths.worker, worker)
  })
})

describe('normalizePythonSource', () => {
  it('strips BOM and normalizes newlines', () => {
    assert.equal(normalizePythonSource('\ufeffa\r\nb\rc'), 'a\nb\nc')
  })
})

describe('PythonKernelProcess', () => {
  it('evals cells, captures stdout, and surfaces errors', async () => {
    const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
    try {
      const ok = await kernel.eval('print("hello")\nx = 1 + 2\nx', 'cell_1')
      assert.equal(ok.error, undefined)
      assert.ok(ok.logs.some((line) => line.includes('hello')))
      assert.ok(ok.logs.some((line) => line.includes('3')))
      assert.ok(ok.env.some((b) => b.name === 'x'))

      const plot = await kernel.eval(
        'cello.plot({"title": "T", "kind": "bar", "labels": ["a", "b"], "values": [1, 2]})',
        'cell_2',
      )
      assert.equal(plot.error, undefined)
      assert.ok(plot.plot)
      assert.equal(plot.plot?.kind, 'bar')
      assert.deepEqual(plot.plot?.labels, ['a', 'b'])

      const scatter = await kernel.eval(
        'cello.plot({"title": "S", "kind": "scatter", "x": [1, 2, 3], "y": [3, 1, 4], "xLabel": "x"})',
        'cell_2b',
      )
      assert.equal(scatter.error, undefined, scatter.error)
      assert.equal(scatter.plot?.kind, 'scatter')
      assert.deepEqual(scatter.plot?.x, [1, 2, 3])
      assert.equal(scatter.plot?.xLabel, 'x')

      const box = await kernel.eval(
        'cello.plot({"kind": "box", "groups": [{"name": "A", "values": [1, 2, 3]}, {"name": "B", "values": [4, 5, 6]}]})',
        'cell_2c',
      )
      assert.equal(box.error, undefined, box.error)
      assert.equal(box.plot?.kind, 'box')
      assert.equal(box.plot?.groups?.length, 2)

      const table = await kernel.eval(
        'rows = [{"n": 1}, {"n": 2}]\ncello.table(rows, "rows")',
        'cell_3',
      )
      assert.equal(table.error, undefined)
      assert.ok(table.table)
      assert.equal(table.table?.name, 'rows')
      assert.equal(table.table?.rows.length, 2)

      // Regression: NDJSON emit must survive non-ASCII logs on Windows code pages.
      const unicode = await kernel.eval('print("café → bridge")\n"ok"', 'cell_unicode')
      assert.equal(unicode.error, undefined, unicode.error)
      assert.ok(unicode.logs.some((line) => line.includes('café') || line.includes('bridge')))

      const boom = await kernel.eval('raise ValueError("nope")', 'cell_4')
      assert.ok(boom.error)
      assert.match(boom.error ?? '', /ValueError|nope/)
    } finally {
      kernel.stop()
    }
  })
})

const SPIN = 'import time\nwhile True:\n    time.sleep(0.01)'

async function untilBusy(kernel: PythonKernelProcess) {
  for (let i = 0; i < 200 && !kernel.evals.busy; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(kernel.evals.busy, true)
  // Let the worker actually enter the user code before signalling.
  await new Promise((resolve) => setTimeout(resolve, 150))
}

describe('PythonKernelProcess interrupt', () => {
  it('cancels a running eval with SIGINT and keeps the namespace', {
    skip: process.platform === 'win32',
  }, async () => {
    const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
    try {
      await kernel.eval('keep = 41', 'c0')
      const running = kernel.eval(SPIN, 'c1')
      await untilBusy(kernel)
      const outcome = await kernel.interrupt()
      assert.equal(outcome.method, 'sigint')
      assert.equal(outcome.interrupted, true)
      assert.equal(outcome.restarted, false)

      const result = await running
      assert.equal(result.cancelled, true)
      assert.equal(result.restarted, undefined)
      assert.equal(result.error, undefined)
      assert.ok(result.env.some((b) => b.name === 'keep'))
      assert.equal(kernel.evals.busy, false)

      const next = await kernel.eval('keep + 1', 'c2')
      assert.equal(next.error, undefined)
      assert.equal(next.cancelled, undefined)
      assert.ok(next.logs.some((line) => line.includes('42')))
    } finally {
      kernel.stop()
    }
  })

  it('is a no-op when idle', async () => {
    const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
    try {
      await kernel.eval('1', 'c0')
      const outcome = await kernel.interrupt()
      assert.equal(outcome.interrupted, false)
      assert.equal(outcome.method, 'none')
      const next = await kernel.eval('2 + 2', 'c1')
      assert.equal(next.error, undefined)
    } finally {
      kernel.stop()
    }
  })

  it('kills and respawns when the code swallows SIGINT, then runs the next cell', {
    skip: process.platform === 'win32',
  }, async () => {
    const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
    const stubborn =
      'import time\nwhile True:\n    try:\n        time.sleep(0.01)\n    except BaseException:\n        pass'
    try {
      await kernel.eval('lost = 1', 'c0')
      const running = kernel.eval(stubborn, 'c1')
      await untilBusy(kernel)
      const outcome = await kernel.interrupt({ graceMs: 300 })
      assert.equal(outcome.method, 'restart')
      assert.equal(outcome.restarted, true)

      const result = await running
      assert.equal(result.cancelled, true)
      assert.equal(result.restarted, true)
      assert.deepEqual(result.env, [])

      const next = await kernel.eval('"lost" in globals()', 'c2')
      assert.equal(next.error, undefined, next.error)
      assert.ok(next.logs.some((line) => line.includes('False')))
      assert.equal(kernel.status().available, true)
    } finally {
      kernel.stop()
    }
  })

  it('uses kill + respawn on Windows semantics (no SIGINT)', async () => {
    const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
    try {
      const running = kernel.eval(SPIN, 'c1')
      await untilBusy(kernel)
      const outcome = await kernel.interrupt({ platform: 'win32' })
      assert.equal(outcome.method, 'restart')
      const result = await running
      assert.equal(result.cancelled, true)
      assert.equal(result.restarted, true)
      const next = await kernel.eval('1 + 1', 'c2')
      assert.equal(next.error, undefined, next.error)
    } finally {
      kernel.stop()
    }
  })

  it('stops run-all after a cancelled cell', {
    skip: process.platform === 'win32',
  }, async () => {
    const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
    try {
      const batch = kernel.runAll([
        { id: 'a', code: 'a = 1' },
        { id: 'b', code: SPIN },
        { id: 'c', code: 'c = 3' },
      ])
      for (let i = 0; i < 300; i += 1) {
        if (kernel.evals.busy) {
          await new Promise((resolve) => setTimeout(resolve, 200))
          const outcome = await kernel.interrupt()
          if (outcome.interrupted) break
        }
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const { results, stopped } = await batch
      assert.equal(stopped, true)
      assert.equal(results.length, 2)
      assert.equal(results[1].cancelled, true)
    } finally {
      kernel.stop()
    }
  })
})
