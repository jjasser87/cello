import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { findJulia } from './findJulia.ts'
import {
  buildJuliaWorkerEnv,
  JULIA_FIRST_EVAL_GRACE_COUNT,
  JULIA_FIRST_EVAL_TIMEOUT_MS,
  JULIA_REQUEST_TIMEOUT_MS,
  JuliaKernelProcess,
  juliaBootIdleMs,
  juliaBootTimeoutMs,
  juliaEvalTimeoutMs,
  juliaWorkerArgs,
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

describe('juliaWorkerArgs', () => {
  it('does not use --compile=min (keeps normal JIT for eval on Windows)', () => {
    const args = juliaWorkerArgs('/tmp/worker.jl')
    assert.ok(!args.includes('--compile=min'))
    assert.ok(args.includes('--project='))
    assert.equal(args[args.length - 1], '/tmp/worker.jl')
  })
})

describe('julia timeouts', () => {
  it('keeps steady eval budget at the post-#89 180s floor', () => {
    assert.ok(JULIA_REQUEST_TIMEOUT_MS >= 180_000)
  })

  it('gives first post-ready evals a longer progressive grace than steady-state', () => {
    assert.ok(JULIA_FIRST_EVAL_TIMEOUT_MS > JULIA_REQUEST_TIMEOUT_MS)
    assert.equal(juliaEvalTimeoutMs(0), JULIA_FIRST_EVAL_TIMEOUT_MS)
    assert.equal(
      juliaEvalTimeoutMs(JULIA_FIRST_EVAL_GRACE_COUNT - 1),
      JULIA_FIRST_EVAL_TIMEOUT_MS,
    )
    assert.equal(
      juliaEvalTimeoutMs(JULIA_FIRST_EVAL_GRACE_COUNT),
      JULIA_REQUEST_TIMEOUT_MS,
    )
  })

  it('gives win32 and darwin a longer absolute boot window than linux', () => {
    assert.equal(juliaBootTimeoutMs('linux'), 120_000)
    assert.equal(juliaBootTimeoutMs('win32'), 300_000)
    assert.equal(juliaBootTimeoutMs('darwin'), 300_000)
  })

  it('uses a shorter idle boot gap than the absolute ceiling (heartbeat refresh)', () => {
    assert.ok(juliaBootIdleMs('win32') < juliaBootTimeoutMs('win32'))
    assert.ok(juliaBootIdleMs('linux') < juliaBootTimeoutMs('linux'))
    assert.equal(juliaBootIdleMs('win32'), 90_000)
    assert.equal(juliaBootIdleMs('linux'), 60_000)
  })
})

describe('worker warmup contract', () => {
  it('emits boot heartbeats and warms stdlib/plot/table before ready', async () => {
    const { readFile } = await import('node:fs/promises')
    const worker = await readFile(
      path.join(ROOT, 'kernel', 'julia', 'worker.jl'),
      'utf8',
    )
    // Early heartbeat is a raw println with JSON escapes in the .jl source.
    assert.match(
      worker.slice(0, 800),
      /println\("\{\\"type\\":\\"boot\\",\\"phase\\":\\"start\\"\}"\)/,
    )
    const readyIdx = worker.indexOf(
      'emit(Dict("type" => "ready", "language" => "julia"',
    )
    assert.ok(readyIdx > 0)
    const beforeReady = worker.slice(0, readyIdx)
    assert.match(beforeReady, /"phase" => "warmup"/)
    assert.match(beforeReady, /run_eval\(warmup\)/)
    assert.match(beforeReady, /using Random/)
    assert.match(beforeReady, /using Statistics/)
    assert.match(beforeReady, /cello\.plot/)
    assert.match(beforeReady, /cello\.table/)
    assert.match(beforeReady, /handle_cwd\(/)
  })
})

describe('buildJuliaWorkerEnv', () => {
  it('pins @stdlib with a Unix load-path delimiter and drops inherited project', () => {
    const env = buildJuliaWorkerEnv(
      {
        PATH: '/usr/bin',
        JULIA_PROJECT: '/tmp/broken-project',
        JULIA_LOAD_PATH: '@',
        KEEP_ME: 'yes',
      },
      { platform: 'linux' },
    )
    assert.equal(env.JULIA_LOAD_PATH, '@:@stdlib')
    assert.equal(env.JULIA_PROJECT, undefined)
    assert.equal(env.KEEP_ME, 'yes')
    assert.equal(env.PATH, '/usr/bin')
  })

  it('uses ; on Windows so @stdlib is a real LOAD_PATH entry', () => {
    const env = buildJuliaWorkerEnv(
      { JULIA_PROJECT: 'C:\\proj', JULIA_LOAD_PATH: '@' },
      { platform: 'win32', bridgeFallbackDir: 'C:\\bridge' },
    )
    assert.equal(env.JULIA_LOAD_PATH, '@;@stdlib')
    assert.equal(env.JULIA_PROJECT, undefined)
    assert.equal(env.CELLO_BRIDGE_FALLBACK_DIR, 'C:\\bridge')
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

      const scatter = await kernel.eval(
        'cello.plot(Dict("title" => "S", "kind" => "scatter", "x" => [1, 2, 3], "y" => [3, 1, 4]))',
        'cell_2b',
      )
      assert.equal(scatter.error, undefined, scatter.error)
      assert.equal(scatter.plot?.kind, 'scatter')
      assert.deepEqual(scatter.plot?.x, [1, 2, 3])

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

  it('resolves stdlibs (Random) even when parent JULIA_PROJECT / LOAD_PATH are hostile', async (t) => {
    if (!(await findJulia())) {
      t.skip('Julia not available')
      return
    }

    const prevProject = process.env.JULIA_PROJECT
    const prevLoad = process.env.JULIA_LOAD_PATH
    process.env.JULIA_PROJECT = path.join(ROOT, 'demos', 'polyglot-pipeline')
    // Parent LOAD_PATH without @stdlib — the failure mode for `using Random`.
    process.env.JULIA_LOAD_PATH = '@'

    const kernel = new JuliaKernelProcess(resolveJuliaKernelPaths())
    try {
      await kernel.setProjectCwd(path.join(ROOT, 'demos', 'polyglot-pipeline'))
      const result = await kernel.eval(
        'using Random\nrng = MersenneTwister(61)\nrand(rng)',
        'stdlib_1',
      )
      assert.equal(result.error, undefined, result.error ?? undefined)
      assert.ok(result.logs.some((line) => /0\.\d+/.test(line)))
    } finally {
      kernel.stop()
      if (prevProject === undefined) delete process.env.JULIA_PROJECT
      else process.env.JULIA_PROJECT = prevProject
      if (prevLoad === undefined) delete process.env.JULIA_LOAD_PATH
      else process.env.JULIA_LOAD_PATH = prevLoad
    }
  })
})
