/**
 * Live polyglot bridge tests: export/load under a temp project cwd.
 * Soft-skips languages whose interpreter is missing on the machine.
 */
import assert from 'node:assert/strict'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  bridgeRelativePath,
  parseBridgeTableDocument,
} from './bridgeTable.ts'
import { ensureJsonlite } from './ensureJsonlite.ts'
import { findJulia } from './findJulia.ts'
import { findPython } from './findPython.ts'
import { findRscript } from './findRscript.ts'
import {
  JuliaKernelProcess,
  resolveJuliaKernelPaths,
} from './juliaKernelProcess.ts'
import {
  PythonKernelProcess,
  resolvePythonKernelPaths,
} from './pythonKernelProcess.ts'
import { createKernelSession } from './rKernelHost.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const R_WORKER = path.join(ROOT, 'kernel', 'r', 'worker.R')
const R_LIB = path.join(ROOT, 'kernel', 'r', '.lib')

class RWorkerClient {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<
    string,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >()
  private ready: Promise<void>

  constructor(rscript: string) {
    this.child = spawn(rscript, ['--vanilla', R_WORKER], {
      cwd: ROOT,
      env: { ...process.env, R_LIBS_USER: R_LIB, R_LIBS: R_LIB },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.ready = new Promise((resolve, reject) => {
      let settled = false
      let stderr = ''
      const finish = (err?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (err) reject(err)
        else resolve()
      }
      const timer = setTimeout(() => {
        const detail = stderr.trim()
        finish(
          new Error(
            detail ? `R worker ready timeout: ${detail}` : 'R worker ready timeout',
          ),
        )
      }, 20_000)
      this.child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (stderr.length > 4000) stderr = stderr.slice(-4000)
      })
      const rl = createInterface({ input: this.child.stdout })
      rl.on('line', (line) => {
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        } catch {
          return
        }
        if (msg.type === 'ready') {
          finish()
          return
        }
        if (msg.type === 'fatal') {
          finish(new Error(String(msg.error ?? 'R worker fatal')))
          return
        }
        const id = typeof msg.id === 'string' ? msg.id : null
        if (!id) return
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        pending.resolve(msg)
      })
      this.child.on('error', (err) => {
        finish(err)
      })
      this.child.on('exit', (code) => {
        for (const [, pending] of this.pending) {
          pending.reject(new Error('R worker exited'))
        }
        this.pending.clear()
        const detail = stderr.trim()
        finish(
          new Error(
            detail
              ? `R worker exited before ready (${code}): ${detail}`
              : `R worker exited before ready (${code})`,
          ),
        )
      })
    })
  }

  async request(op: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    await this.ready
    const id = `req_${Math.random().toString(36).slice(2, 8)}`
    const payload = JSON.stringify({ op, id, ...body })
    return await new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin.write(`${payload}\n`)
    })
  }

  stop() {
    this.child.kill()
  }
}

/**
 * Windows keeps a directory locked while a child process has it as cwd.
 * Leave the project folder before kill, then retry deletes (EBUSY).
 */
async function releaseProjectCwd(
  kernel: { setProjectCwd: (cwd: string | null) => Promise<unknown> },
): Promise<void> {
  try {
    await kernel.setProjectCwd(os.tmpdir())
  } catch {
    /* shutting down */
  }
}

async function withTempCwd<T>(fn: (cwd: string) => Promise<T>): Promise<T> {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'cello-bridge-'))
  try {
    return await fn(cwd)
  } finally {
    try {
      await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    } catch {
      // Windows may still report EBUSY after kill; ignore cleanup in tests.
    }
  }
}

async function postJson(
  session: ReturnType<typeof createKernelSession>,
  url: string,
  body: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return await new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void session.handleApi(req, res).then((handled) => {
        if (!handled) {
          res.statusCode = 404
          res.end('no')
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('no address'))
        return
      }
      const payload = JSON.stringify(body)
      const token = session.authToken
      const req = {
        hostname: '127.0.0.1',
        port: address.port,
        path: url,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...(token ? { 'X-Cello-Token': token } : {}),
        },
      }
      import('node:http').then(({ request }) => {
        const client = request(req, (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk) => chunks.push(chunk as Buffer))
          res.on('end', () => {
            server.close()
            const text = Buffer.concat(chunks).toString('utf8')
            let json: Record<string, unknown> = {}
            try {
              json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
            } catch {
              json = { raw: text }
            }
            resolve({ status: res.statusCode ?? 0, json })
          })
        })
        client.on('error', (err) => {
          server.close()
          reject(err)
        })
        client.write(payload)
        client.end()
      }, reject)
    })
  })
}

describe('polyglot bridge handoff', () => {
  it('Python cello.export writes a cello-bridge document and load restores rows', async (t) => {
    const python = await findPython()
    if (!python) {
      t.skip('Python not available')
      return
    }

    await withTempCwd(async (cwd) => {
      const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
      try {
        await kernel.setProjectCwd(cwd)
        const exported = await kernel.eval(
          'rows = [{"month": "Jan", "revenue": 42}, {"month": "Feb", "revenue": 51}]\ncello.export(rows, "sales")',
          'cell_export',
        )
        assert.equal(exported.error, undefined, exported.error)
        assert.ok(exported.table)
        assert.equal(exported.table?.name, 'sales')
        assert.equal(exported.table?.rows.length, 2)
        assert.ok(
          exported.logs.some((line) => line.includes('cello.export ->')),
          'export log should stay ASCII-safe for Windows stdout',
        )

        const bridgePath = path.join(cwd, ...bridgeRelativePath('sales').split('/'))
        const raw = JSON.parse(await readFile(bridgePath, 'utf8')) as unknown
        const doc = parseBridgeTableDocument(raw)
        assert.equal(doc.sourceLanguage, 'python')
        assert.deepEqual(doc.columns, ['month', 'revenue'])

        await kernel.reset()
        const loaded = await kernel.eval('sales = cello.load("sales")\nsales', 'cell_load')
        assert.equal(loaded.error, undefined, loaded.error)
        assert.ok(loaded.table)
        assert.equal(loaded.table?.rows.length, 2)
        assert.equal(loaded.table?.rows[0]?.month, 'Jan')
      } finally {
        await releaseProjectCwd(kernel)
        kernel.stop()
      }
    })
  })

  it('R export → Python load (when both interpreters exist)', async (t) => {
    const rscript = await findRscript()
    const python = await findPython()
    if (!rscript) {
      t.skip('Rscript not available')
      return
    }
    if (!python) {
      t.skip('Python not available')
      return
    }

    await ensureJsonlite(rscript, R_LIB)
    await withTempCwd(async (cwd) => {
      const r = new RWorkerClient(rscript)
      const py = new PythonKernelProcess(resolvePythonKernelPaths({ root: ROOT }))
      try {
        await r.request('cwd', { path: cwd })
        await py.setProjectCwd(cwd)

        const exported = await r.request('eval', {
          code:
            'sales <- data.frame(month = c("Jan", "Feb"), revenue = c(42, 51))\ncello.export(sales, "sales")',
          cellId: 'r_export',
        })
        assert.equal(exported.error ?? null, null, String(exported.error ?? ''))
        assert.ok(exported.table)

        const loaded = await py.eval(
          [
            'sales = cello.load("sales")',
            'rows = sales.to_dict("records") if hasattr(sales, "to_dict") else sales',
            'cello.table(rows, "sales")',
          ].join('\n'),
          'py_load',
        )
        assert.equal(loaded.error, undefined, loaded.error)
        assert.ok(loaded.table)
        assert.equal(loaded.table?.rows.length, 2)
        assert.equal(loaded.table?.rows[0]?.month, 'Jan')
        assert.equal(loaded.table?.rows[0]?.revenue, 42)
      } finally {
        await releaseProjectCwd(py)
        r.stop()
        py.stop()
      }
    })
  })

  it('Python export → Julia load (when both interpreters exist)', async (t) => {
    const python = await findPython()
    const julia = await findJulia()
    if (!python) {
      t.skip('Python not available')
      return
    }
    if (!julia) {
      t.skip('Julia not available')
      return
    }

    await withTempCwd(async (cwd) => {
      const py = new PythonKernelProcess(resolvePythonKernelPaths({ root: ROOT }))
      const jl = new JuliaKernelProcess(resolveJuliaKernelPaths({ root: ROOT }))
      try {
        await py.setProjectCwd(cwd)
        await jl.setProjectCwd(cwd)

        const exported = await py.eval(
          'rows = [{"n": 1}, {"n": 2}]\ncello.export(rows, "nums")',
          'py_export',
        )
        assert.equal(exported.error, undefined, exported.error)

        const loaded = await jl.eval(
          'nums = cello.load("nums")\ncello.table(nums, "nums")',
          'jl_load',
        )
        assert.equal(loaded.error, undefined, loaded.error)
        assert.ok(loaded.table)
        assert.equal(loaded.table?.rows.length, 2)
        assert.equal(loaded.table?.rows[0]?.n, 1)
      } finally {
        await releaseProjectCwd(py)
        await releaseProjectCwd(jl)
        py.stop()
        jl.stop()
      }
    })
  })

  it('host /api/kernel/eval accepts per-request language', async (t) => {
    const python = await findPython()
    if (!python) {
      t.skip('Python not available')
      return
    }

    await withTempCwd(async (cwd) => {
      const session = createKernelSession({ root: ROOT })
      try {
        await session.setProjectCwd(cwd)
        await session.setLanguage('python')
        const res = await postJson(session, '/api/kernel/eval', {
          code: 'rows = [{"k": 1}]\ncello.export(rows, "host")',
          cellId: 'host_eval',
          language: 'python',
        })
        assert.equal(res.status, 200)
        assert.equal(res.json.error ?? null, null)
        assert.ok(res.json.table)

        const bridgePath = path.join(cwd, ...bridgeRelativePath('host').split('/'))
        const doc = parseBridgeTableDocument(
          JSON.parse(await readFile(bridgePath, 'utf8')) as unknown,
        )
        assert.equal(doc.name, 'host')
      } finally {
        try {
          await session.setProjectCwd(os.tmpdir())
        } catch {
          /* shutting down */
        }
        session.stop()
      }
    })
  })

  it('exports >250 rows without silent truncation and normalizes Inf/-Inf/NaN', async (t) => {
    const python = await findPython()
    if (!python) {
      t.skip('Python not available')
      return
    }

    await withTempCwd(async (cwd) => {
      const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
      try {
        await kernel.setProjectCwd(cwd)
        const exported = await kernel.eval(
          [
            'rows = [{"id": i, "val": float("inf") if i == 0 else (float("-inf") if i == 1 else (float("nan") if i == 2 else float(i)))} for i in range(320)]',
            'cello.export(rows, "big_frame")',
          ].join('\n'),
          'cell_big_export',
        )
        assert.equal(exported.error, undefined, exported.error)
        // Data-panel preview stays capped at 250 rows for UI responsiveness.
        assert.equal(exported.table?.rows.length, 250)

        // Bridge JSON must retain all 320 rows with non-finite floats as null.
        const bridgePath = path.join(cwd, ...bridgeRelativePath('big_frame').split('/'))
        const raw = JSON.parse(await readFile(bridgePath, 'utf8')) as unknown
        const doc = parseBridgeTableDocument(raw)
        assert.equal(doc.rows.length, 320)
        assert.equal(doc.rows[0]?.val, null)
        assert.equal(doc.rows[1]?.val, null)
        assert.equal(doc.rows[2]?.val, null)
        assert.equal(doc.rows[319]?.id, 319)
        assert.equal(doc.rows[319]?.val, 319)

        // Reloading restores all 320 rows in Python.
        await kernel.reset()
        const loaded = await kernel.eval(
          'big = cello.load("big_frame")\nprint(len(big))',
          'cell_big_load',
        )
        assert.equal(loaded.error, undefined, loaded.error)
        assert.ok(loaded.logs.some((line) => line.trim() === '320'))
      } finally {
        await releaseProjectCwd(kernel)
        kernel.stop()
      }
    })
  })

  it('uses bridgeFallbackDir when no project folder cwd is active', async (t) => {
    const python = await findPython()
    if (!python) {
      t.skip('Python not available')
      return
    }

    await withTempCwd(async (fallbackDir) => {
      const kernel = new PythonKernelProcess(
        resolvePythonKernelPaths({ root: ROOT, bridgeFallbackDir: fallbackDir }),
      )
      try {
        const exported = await kernel.eval(
          'cello.export([{"x": 1}, {"x": 2}], "in_memory_tbl")',
          'cell_mem_export',
        )
        assert.equal(exported.error, undefined, exported.error)

        const fallbackFile = path.join(fallbackDir, 'in_memory_tbl.json')
        const doc = parseBridgeTableDocument(
          JSON.parse(await readFile(fallbackFile, 'utf8')) as unknown,
        )
        assert.equal(doc.rows.length, 2)

        const loaded = await kernel.eval(
          'tbl = cello.load("in_memory_tbl")\nprint(len(tbl))',
          'cell_mem_load',
        )
        assert.equal(loaded.error, undefined, loaded.error)
        assert.ok(loaded.logs.some((line) => line.trim() === '2'))
      } finally {
        kernel.stop()
      }
    })
  })
})
