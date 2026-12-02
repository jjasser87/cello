import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findJulia } from './findJulia.ts'
import {
  JuliaKernelProcess,
  normalizeJuliaSource,
  resolveJuliaKernelPaths,
} from './juliaKernelProcess.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('resolveJuliaKernelPaths', () => {
  it('defaults to repo kernel/julia paths', () => {
    const paths = resolveJuliaKernelPaths()
    assert.equal(paths.root, ROOT)
    assert.equal(paths.worker, path.join(ROOT, 'kernel', 'julia', 'worker.jl'))
  })

  it('accepts packaged-style worker overrides', () => {
    const root = path.join(ROOT, 'packaged-app')
    const worker = path.join(ROOT, 'resources', 'kernel', 'julia', 'worker.jl')
    const paths = resolveJuliaKernelPaths({ root, workerPath: worker })
    assert.equal(paths.root, root)
    assert.equal(paths.worker, worker)
  })
})

describe('normalizeJuliaSource', () => {
  it('strips BOM and normalizes newlines', () => {
    assert.equal(normalizeJuliaSource('\ufeffa\r\nb\rc'), 'a\nb\nc')
  })
})

describe('JuliaKernelProcess', () => {
  it('evals cells, captures stdout, and surfaces errors', async (t) => {
    if (!(await findJulia())) {
      t.skip('Julia not available')
      return
    }
    const kernel = new JuliaKernelProcess(resolveJuliaKernelPaths())
    try {
      const ok = await kernel.eval('println("hello")\nx = 1 + 2\nx', 'cell_1')
      assert.equal(ok.error, undefined)
      assert.ok(ok.logs.some((line) => line.includes('hello')))
      assert.ok(ok.logs.some((line) => line.includes('3')))
      assert.ok(ok.env.some((b) => b.name === 'x'))

      const plot = await kernel.eval(
        'cello.plot(Dict("title" => "T", "kind" => "bar", "labels" => ["a", "b"], "values" => [1, 2]))',
        'cell_2',
      )
      assert.equal(plot.error, undefined)
      assert.ok(plot.plot)
      assert.equal(plot.plot?.kind, 'bar')
      assert.deepEqual(plot.plot?.labels, ['a', 'b'])

      const table = await kernel.eval(
        'rows = [Dict("n" => 1), Dict("n" => 2)]\ncello.table(rows, "rows")',
        'cell_3',
      )
      assert.equal(table.error, undefined)
      assert.ok(table.table)
      assert.equal(table.table?.name, 'rows')
      assert.equal(table.table?.rows.length, 2)

      const boom = await kernel.eval('error("nope")', 'cell_4')
      assert.ok(boom.error)
      assert.match(boom.error ?? '', /nope/)
    } finally {
      kernel.stop()
    }
  })
})
