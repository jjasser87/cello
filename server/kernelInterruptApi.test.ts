/**
 * `/api/kernel/interrupt` through the shared session (Vite + Electron host path).
 * Uses the Python kernel; soft-skips when Python is not installed.
 */
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import { findPython } from './findPython.ts'
import { KERNEL_TOKEN_HEADER } from './kernelHttpGuard.ts'
import { createKernelSession } from './rKernelHost.ts'

const python = await findPython({ override: null })

async function withHost(
  run: (post: (path: string, body: unknown) => Promise<Record<string, any>>) => Promise<void>,
) {
  const session = createKernelSession()
  const token = session.authToken
  assert.ok(token, 'session must mint an auth token by default')
  const server: Server = createServer((req, res) => {
    void session.handleApi(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [KERNEL_TOKEN_HEADER]: token,
      },
      body: JSON.stringify(body),
    })
    return (await res.json()) as Record<string, any>
  }
  try {
    await run(post)
  } finally {
    session.stop()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

const SPIN = 'import time\nwhile True:\n    time.sleep(0.01)'
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function interruptWhenRunning(
  post: (path: string, body: unknown) => Promise<Record<string, any>>,
  body: Record<string, unknown> = {},
) {
  for (let i = 0; i < 100; i += 1) {
    await sleep(100)
    const outcome = await post('/api/kernel/interrupt', body)
    if (outcome.interrupted) return outcome
  }
  assert.fail('kernel never reported a running eval')
}

describe('POST /api/kernel/interrupt', { skip: !python }, () => {
  it('reports nothing running when idle', async () => {
    await withHost(async (post) => {
      await post('/api/kernel/config', { language: 'python' })
      const outcome = await post('/api/kernel/interrupt', {})
      assert.equal(outcome.interrupted, false)
      assert.equal(outcome.method, 'none')
    })
  })

  it('cancels a running eval and the next run works', {
    skip: process.platform === 'win32',
  }, async () => {
    await withHost(async (post) => {
      await post('/api/kernel/config', { language: 'python' })
      await post('/api/kernel/eval', { code: 'keep = 1', cellId: 'a', language: 'python' })
      const running = post('/api/kernel/eval', { code: SPIN, cellId: 'b', language: 'python' })
      const outcome = await interruptWhenRunning(post, { language: 'python' })
      assert.equal(outcome.method, 'sigint')
      assert.equal(outcome.restarted, false)

      const result = await running
      assert.equal(result.cancelled, true)
      assert.equal(result.error, undefined)

      const next = await post('/api/kernel/eval', {
        code: 'keep + 1',
        cellId: 'c',
        language: 'python',
      })
      assert.equal(next.error, undefined)
      assert.equal(next.cancelled, undefined)
      assert.ok(next.logs.some((line: string) => line.includes('2')))
    })
  })

  it('cancels run-all and skips the remaining cells', {
    skip: process.platform === 'win32',
  }, async () => {
    await withHost(async (post) => {
      await post('/api/kernel/config', { language: 'python' })
      const running = post('/api/kernel/run-all', {
        cells: [
          { id: 'a', code: 'a = 1', language: 'python' },
          { id: 'b', code: SPIN, language: 'python' },
          { id: 'c', code: 'c = 3', language: 'python' },
        ],
      })
      await interruptWhenRunning(post)
      const body = await running
      assert.equal(body.stopped, true)
      assert.equal(body.cancelled, true)
      assert.equal(body.results.length, 2)
      assert.equal(body.results[1].cancelled, true)
    })
  })
})
