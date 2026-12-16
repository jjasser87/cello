import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { describe, it } from 'node:test'
import {
  EvalTracker,
  cancelledResult,
  killProcessTree,
  runInterrupt,
  stopProcessGracefully,
  supportsSigint,
  type InterruptTarget,
} from './kernelInterrupt.ts'

function fakeTarget(opts: { settlesOnSigint: boolean; hasWorker?: boolean }) {
  const evals = new EvalTracker()
  const calls = { sigint: 0, restart: 0 }
  const run = evals.begin()
  const target: InterruptTarget = {
    language: 'python',
    evals,
    sendSigint: () => {
      calls.sigint += 1
      if (opts.hasWorker === false) return false
      if (opts.settlesOnSigint) setTimeout(() => run.end(), 5)
      return true
    },
    restart: () => {
      calls.restart += 1
      run.end()
    },
  }
  return { target, calls, evals, run }
}

describe('supportsSigint', () => {
  it('is false only on Windows', () => {
    assert.equal(supportsSigint('win32'), false)
    assert.equal(supportsSigint('linux'), true)
    assert.equal(supportsSigint('darwin'), true)
  })
})

describe('EvalTracker', () => {
  it('tracks busy state and cancel requests', async () => {
    const tracker = new EvalTracker()
    assert.equal(tracker.busy, false)
    assert.equal(tracker.requestCancel(), false)
    const run = tracker.begin()
    assert.equal(tracker.busy, true)
    assert.equal(run.cancelRequested, false)
    assert.equal(tracker.requestCancel(), true)
    assert.equal(run.cancelRequested, true)
    assert.equal(await tracker.waitForSettle(10), false)
    run.end()
    assert.equal(tracker.busy, false)
    assert.equal(await tracker.waitForSettle(10), true)
  })
})

describe('runInterrupt', () => {
  it('reports nothing running when idle', async () => {
    const evals = new EvalTracker()
    const outcome = await runInterrupt({
      language: 'r',
      evals,
      sendSigint: () => assert.fail('no signal when idle'),
      restart: () => assert.fail('no restart when idle'),
    })
    assert.equal(outcome.interrupted, false)
    assert.equal(outcome.method, 'none')
    assert.equal(outcome.restarted, false)
  })

  it('uses SIGINT when the kernel settles within the grace window', async () => {
    const { target, calls } = fakeTarget({ settlesOnSigint: true })
    const outcome = await runInterrupt(target, { platform: 'linux', graceMs: 500 })
    assert.equal(outcome.method, 'sigint')
    assert.equal(outcome.interrupted, true)
    assert.equal(outcome.restarted, false)
    assert.deepEqual(calls, { sigint: 1, restart: 0 })
  })

  it('restarts when SIGINT is ignored past the grace window', async () => {
    const { target, calls } = fakeTarget({ settlesOnSigint: false })
    const outcome = await runInterrupt(target, { platform: 'darwin', graceMs: 20 })
    assert.equal(outcome.method, 'restart')
    assert.equal(outcome.restarted, true)
    assert.match(outcome.message, /Env variables were cleared/)
    assert.deepEqual(calls, { sigint: 1, restart: 1 })
  })

  it('restarts when no worker could receive the signal', async () => {
    const { target, calls } = fakeTarget({ settlesOnSigint: true, hasWorker: false })
    const outcome = await runInterrupt(target, { platform: 'linux', graceMs: 500 })
    assert.equal(outcome.method, 'restart')
    assert.deepEqual(calls, { sigint: 1, restart: 1 })
  })

  it('skips SIGINT entirely on Windows and kills + respawns', async () => {
    const { target, calls } = fakeTarget({ settlesOnSigint: true })
    const outcome = await runInterrupt(target, { platform: 'win32', graceMs: 500 })
    assert.equal(outcome.method, 'restart')
    assert.equal(outcome.restarted, true)
    assert.deepEqual(calls, { sigint: 0, restart: 1 })
  })
})

describe('cancelledResult', () => {
  it('keeps partial output after a cooperative interrupt', () => {
    const result = cancelledResult(
      {
        logs: ['partial'],
        plot: null,
        table: null,
        env: [{ name: 'x', kind: 'number', preview: '1' }],
      },
      false,
    )
    assert.equal(result.cancelled, true)
    assert.equal(result.restarted, undefined)
    assert.equal(result.error, undefined)
    assert.deepEqual(result.logs, ['partial'])
    assert.equal(result.env.length, 1)
  })

  it('clears Env and flags restarted after a kill + respawn', () => {
    const result = cancelledResult(null, true)
    assert.equal(result.cancelled, true)
    assert.equal(result.restarted, true)
    assert.deepEqual(result.env, [])
  })
})

describe('killProcessTree', () => {
  it('SIGKILLs on POSIX', () => {
    const signals: unknown[] = []
    killProcessTree({ pid: 123, kill: (signal) => (signals.push(signal), true) }, 'linux')
    assert.deepEqual(signals, ['SIGKILL'])
  })

  it('never throws when the process is already gone', () => {
    assert.doesNotThrow(() =>
      killProcessTree(
        {
          pid: 1,
          kill: () => {
            throw new Error('ESRCH')
          },
        },
        'linux',
      ),
    )
  })
})

describe('stopProcessGracefully', () => {
  it('is a no-op for null / already-exited children', async () => {
    await stopProcessGracefully(null)
    await stopProcessGracefully(undefined)
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
    })
    await new Promise<void>((resolve) => child.once('exit', () => resolve()))
    await stopProcessGracefully(child)
  })

  it('SIGTERMs a cooperative child and waits for exit', async () => {
    const child = spawn(
      process.execPath,
      ['-e', 'process.on("SIGTERM", () => process.exit(0)); setInterval(() => {}, 1000)'],
      { stdio: 'ignore' },
    )
    const signals: string[] = []
    const origKill = child.kill.bind(child)
    child.kill = ((signal?: NodeJS.Signals | number) => {
      if (typeof signal === 'string') signals.push(signal)
      return origKill(signal)
    }) as typeof child.kill

    await stopProcessGracefully(child, { graceMs: 1_000 })
    assert.equal(child.exitCode !== null || child.signalCode !== null, true)
    assert.ok(signals.includes('SIGTERM'))
    assert.ok(!signals.includes('SIGKILL'))
  })

  it('escalates to SIGKILL when SIGTERM is ignored', async () => {
    // Stub SIGTERM as a no-op: on Windows a real Node child cannot ignore
    // SIGTERM, so we simulate a stubborn worker and only forward SIGKILL.
    const child = spawn(
      process.execPath,
      ['-e', 'process.stdout.write("ready"); setInterval(() => {}, 1000)'],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('child ready timeout')), 5_000)
      child.stdout?.once('data', () => {
        clearTimeout(timer)
        resolve()
      })
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`child exited early (${code})`))
      })
    })

    const signals: string[] = []
    const origKill = child.kill.bind(child)
    child.kill = ((signal?: NodeJS.Signals | number) => {
      if (typeof signal === 'string') signals.push(signal)
      if (signal === 'SIGTERM') return true
      return origKill(signal)
    }) as typeof child.kill

    await stopProcessGracefully(child, { graceMs: 40, platform: 'linux' })
    assert.equal(child.exitCode !== null || child.signalCode !== null, true)
    assert.ok(signals.includes('SIGTERM'))
    assert.ok(signals.includes('SIGKILL'))
  })
})
