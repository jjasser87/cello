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
