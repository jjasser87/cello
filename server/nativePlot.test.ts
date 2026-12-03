import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { access, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { findRscript } from './findRscript.ts'
import { normalizeResult } from './normalizeKernelResult.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORKER = path.join(ROOT, 'kernel', 'r', 'worker.R')
const LIB_DIR = path.join(ROOT, 'kernel', 'r', '.lib')

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function ensureJsonlite(rscript: string): Promise<void> {
  await mkdir(LIB_DIR, { recursive: true })
  if (await pathExists(path.join(LIB_DIR, 'jsonlite'))) return
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      rscript,
      [
        '-e',
        `install.packages("jsonlite", repos="https://cloud.r-project.org", lib=${JSON.stringify(LIB_DIR)})`,
      ],
      {
        env: { ...process.env, R_LIBS_USER: LIB_DIR },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let err = ''
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8')
    })
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(err.trim() || `jsonlite install failed (${code})`))
    })
  })
}

class WorkerClient {
  private child
  private pending = new Map<
    string,
    { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }
  >()
  private ready: Promise<void>

  constructor(rscript: string) {
    this.child = spawn(rscript, ['--vanilla', WORKER], {
      cwd: ROOT,
      env: { ...process.env, R_LIBS_USER: LIB_DIR, R_LIBS: LIB_DIR },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker ready timeout')), 20_000)
      const rl = createInterface({ input: this.child.stdout })
      rl.on('line', (line) => {
        let msg: Record<string, unknown>
        try {
          msg = JSON.parse(line) as Record<string, unknown>
        } catch {
          return
        }
        if (msg.type === 'ready') {
          clearTimeout(timer)
          resolve()
          return
        }
        const id = typeof msg.id === 'string' ? msg.id : null
        if (!id) return
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        pending.resolve(msg)
      })
      this.child.on('error', reject)
      this.child.stderr.on('data', () => {})
    })
  }

  async eval(code: string, cellId = 'c1') {
    await this.ready
    const id = `t_${Math.random().toString(36).slice(2, 8)}`
    const msg = await new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin.write(
        Buffer.from(`${JSON.stringify({ op: 'eval', id, code, cellId })}\n`, 'utf8'),
      )
    })
    return normalizeResult(msg)
  }

  async reset() {
    await this.ready
    const id = `t_${Math.random().toString(36).slice(2, 8)}`
    await new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.child.stdin.write(Buffer.from(`${JSON.stringify({ op: 'reset', id })}\n`, 'utf8'))
    })
  }

  stop() {
    this.child.kill()
  }
}

describe('native R plot capture', () => {
  it('captures base plot() as kind image', async (t) => {
    const rscript = await findRscript()
    if (!rscript) {
      t.skip('Rscript not available')
      return
    }
    await ensureJsonlite(rscript)
    const client = new WorkerClient(rscript)
    t.after(() => client.stop())

    await client.reset()
    const result = await client.eval('plot(1:10, 1:10)\n42', 'cell_simple')
    assert.equal(result.error, undefined)
    assert.ok(result.plot, 'expected native plot payload')
    assert.equal(result.plot?.kind, 'image')
    assert.ok(
      result.plot?.imageData?.startsWith('data:image/png;base64,'),
      'expected PNG data URL',
    )
    assert.equal(result.plot?.cellId, 'cell_simple')
  })

  it('captures multi-layer calibration-style plots (demo cell 5.1 shape)', async (t) => {
    const rscript = await findRscript()
    if (!rscript) {
      t.skip('Rscript not available')
      return
    }
    await ensureJsonlite(rscript)
    const client = new WorkerClient(rscript)
    t.after(() => client.stop())

    await client.reset()
    // Mirrors demos/polyglot-pipeline cell_r_calib_both: plot + points + abline + legend,
    // then a later stopifnot. Plot must still be returned even if checks fail.
    const result = await client.eval(
      `
cal_glm <- data.frame(
  predicted = c(0.20, 0.40, 0.55, 0.70, 0.81),
  observed = c(0.31, 0.42, 0.50, 0.68, 0.88)
)
cal_gbdt <- data.frame(
  predicted = c(0.10, 0.30, 0.50, 0.75, 0.93),
  observed = c(0.10, 0.28, 0.52, 0.70, 0.85)
)
plot(cal_glm$predicted, cal_glm$observed, xlim = c(0, 1),
     ylim = c(0, 1), pch = 19, col = "#c48a3a",
     xlab = "Predicted risk", ylab = "Observed event rate",
     main = "Out-of-fold calibration: GLM vs GBDT")
points(cal_gbdt$predicted, cal_gbdt$observed, pch = 17, col = "#6b4f3a")
abline(0, 1, lty = 2, col = "#888888")
legend("topleft", c("GLM (R)", "GBDT (Python)"), pch = c(19, 17),
       col = c("#c48a3a", "#6b4f3a"), bty = "n")
stopifnot(FALSE)
`,
      'cell_r_calib_both',
    )
    assert.ok(result.error, 'expected stopifnot failure')
    assert.ok(result.plot, 'plot must survive a later stopifnot error')
    assert.equal(result.plot?.kind, 'image')
    assert.ok(
      (result.plot?.imageData?.length ?? 0) > 1000,
      'expected a non-trivial PNG payload',
    )
    assert.equal(result.plot?.cellId, 'cell_r_calib_both')
  })

  it('lets explicit cello.plot win over native capture', async (t) => {
    const rscript = await findRscript()
    if (!rscript) {
      t.skip('Rscript not available')
      return
    }
    await ensureJsonlite(rscript)
    const client = new WorkerClient(rscript)
    t.after(() => client.stop())

    await client.reset()
    const result = await client.eval(`
plot(1:5)
cello.plot(list(title = "Structured", kind = "bar", labels = c("a", "b"), values = c(1, 2)))
`)
    assert.equal(result.error, undefined)
    assert.ok(result.plot)
    assert.equal(result.plot?.kind, 'bar')
    assert.deepEqual(result.plot?.labels, ['a', 'b'])
    assert.equal(result.plot?.imageData, undefined)
  })
})
