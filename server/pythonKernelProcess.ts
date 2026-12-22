import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { resolveSpawnCwd } from './spawnCwd.ts'
import { createInterface } from 'node:readline'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findPython } from './findPython.ts'
import type { ProcessKernel, ProcessKernelStatus } from './kernelContract.ts'
import {
  EvalTracker,
  KernelInterruptedError,
  cancelledResult,
  killProcessTree,
  runInterrupt,
  stopProcessGracefully,
  type InterruptOptions,
  type InterruptOutcome,
  type ShutdownOptions,
} from './kernelInterrupt.ts'
import {
  isInterruptedReply,
  normalizeCompletions,
  normalizeResult,
  type KernelCompleteResult,
  type KernelRunResult,
} from './normalizeKernelResult.ts'

interface Pending {
  resolve: (value: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

const REQUEST_TIMEOUT_MS = 60_000
const COMPLETE_TIMEOUT_MS = 5_000

export type PythonKernelPaths = {
  /** App / repo root (always used as Python spawn cwd; project folder uses chdir). */
  root: string
  /** Absolute path to `worker.py` (must be a real filesystem path — not inside asar). */
  worker: string
  /** Optional fallback bridge dir when no project folder cwd is active. */
  bridgeFallbackDir?: string
}

export type CreatePythonKernelOptions = {
  root?: string
  workerPath?: string
  bridgeFallbackDir?: string
}

function defaultRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

export function resolvePythonKernelPaths(
  options: CreatePythonKernelOptions = {},
): PythonKernelPaths {
  const root = options.root ? path.resolve(options.root) : defaultRoot()
  const worker = options.workerPath
    ? path.resolve(options.workerPath)
    : path.join(root, 'kernel', 'python', 'worker.py')
  return {
    root,
    worker,
    ...(options.bridgeFallbackDir ? { bridgeFallbackDir: options.bridgeFallbackDir } : {}),
  }
}

function createId(): string {
  return `req_${Math.random().toString(36).slice(2, 10)}`
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

async function resolvePython(override: string | null): Promise<string | null> {
  return findPython({ override })
}

/** Normalize cell source before sending to the worker (CRLF / BOM). */
export function normalizePythonSource(code: string): string {
  let text = String(code ?? '')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

export function describePythonWorkerExit(
  code: number | null | undefined,
  stderr: string,
): string {
  const trimmed = stderr.trim()
  if (trimmed) return trimmed
  if (code === null || code === undefined) return 'Python worker exited'
  return `Python worker exited (${code})`
}

export class PythonKernelProcess implements ProcessKernel {
  private child: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<string, Pending>()
  private ready: Promise<void> | null = null
  private booted = false
  private version: string | null = null
  private lastError: string | null = null
  private unavailableReason: string | null = null
  private pythonOverride: string | null = null
  private resolvedPython: string | null = null
  private projectCwd: string | null = null
  private suppressExitReason = false
  private readonly paths: PythonKernelPaths
  private bootHandler: ((msg: Record<string, unknown>) => void) | null = null
  private starting: Promise<void> | null = null
  readonly language = 'python' as const
  readonly evals = new EvalTracker()

  constructor(paths: PythonKernelPaths) {
    this.paths = paths
  }

  status(): ProcessKernelStatus {
    return {
      available: Boolean(this.child) && !this.unavailableReason,
      language: 'python',
      version: this.version,
      message: this.unavailableReason,
      lastError: this.lastError,
      executablePath: this.resolvedPython,
      executableOverride: this.pythonOverride,
      projectCwd: this.projectCwd,
    }
  }

  async setProjectCwd(cwd: string | null): Promise<ProcessKernelStatus> {
    const next =
      typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd.trim()) : null
    this.projectCwd = next
    if (this.child && this.booted) {
      await this.applyProjectCwd()
    }
    return this.status()
  }

  private async applyProjectCwd(): Promise<void> {
    if (!this.child || !this.booted) return
    const pyPath = this.projectCwd ? this.projectCwd.replace(/\\/g, '/') : null
    try {
      const msg = await this.send(
        {
          op: 'cwd',
          id: createId(),
          path: pyPath,
        },
        10_000,
      )
      if (typeof msg.error === 'string' && msg.error) {
        this.lastError = msg.error
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
    }
  }

  async configure(pythonPath: string | null): Promise<ProcessKernelStatus> {
    const next =
      typeof pythonPath === 'string' && pythonPath.trim() ? pythonPath.trim() : null
    if (next === this.pythonOverride) {
      return this.status()
    }

    this.pythonOverride = next
    this.stop()
    this.unavailableReason = null
    this.lastError = null
    this.version = null
    this.resolvedPython = null

    try {
      await this.ensureStarted()
    } catch {
      /* status surfaces the reason */
    }
    return this.status()
  }

  async ensureStarted(): Promise<void> {
    if (this.unavailableReason) {
      throw new Error(this.unavailableReason)
    }
    if (this.child && this.ready) {
      await this.ready
      return
    }
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null
      })
    }
    await this.starting
  }

  private async start(): Promise<void> {
    this.suppressExitReason = false
    const python = await resolvePython(this.pythonOverride)
    this.resolvedPython = python
    if (!python) {
      this.unavailableReason = this.pythonOverride
        ? `Python path not found: ${this.pythonOverride}. Check Settings → Python path.`
        : 'Python is not installed. Install Python 3 and restart the app, or set Settings → Python path.'
      throw new Error(this.unavailableReason)
    }

    if (!(await pathExists(this.paths.worker))) {
      this.unavailableReason = `Python worker not found: ${this.paths.worker}`
      throw new Error(this.unavailableReason)
    }

    this.ready = new Promise<void>((resolve, reject) => {
      const child = spawn(python, ['-u', this.paths.worker], {
        cwd: resolveSpawnCwd(this.paths.root),
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          ...(this.paths.bridgeFallbackDir
            ? { CELLO_BRIDGE_FALLBACK_DIR: this.paths.bridgeFallbackDir }
            : {}),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      })
      this.child = child

      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => this.onLine(line))

      let stderr = ''
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (stderr.length > 4000) stderr = stderr.slice(-4000)
      })

      const bootTimer = setTimeout(() => {
        this.unavailableReason = 'Python kernel did not become ready in time.'
        reject(new Error(this.unavailableReason))
        this.stop()
      }, 20_000)

      const onReady = (msg: Record<string, unknown>) => {
        if (msg.type === 'ready') {
          clearTimeout(bootTimer)
          this.booted = true
          this.version = typeof msg.version === 'string' ? msg.version : null
          this.unavailableReason = null
          resolve()
        }
      }
      this.bootHandler = onReady

      child.on('error', (err) => {
        clearTimeout(bootTimer)
        this.unavailableReason = err.message
        this.lastError = err.message
        if (!this.booted) reject(err)
        this.cleanupChild()
      })

      child.on('close', (code) => {
        clearTimeout(bootTimer)
        // A restarted kernel already owns a newer child — don't clobber it.
        if (this.child !== null && this.child !== child) return
        const detail = describePythonWorkerExit(code, stderr)
        if (!this.suppressExitReason) {
          this.lastError = detail
          if (!this.unavailableReason) {
            this.unavailableReason = detail
          }
        }
        for (const [, pending] of this.pending) {
          clearTimeout(pending.timer)
          pending.reject(new Error(detail))
        }
        this.pending.clear()
        const wasBooted = this.booted
        this.cleanupChild()
        if (!wasBooted && !this.suppressExitReason) reject(new Error(detail))
      })
    })

    await this.ready
    if (this.projectCwd) {
      await this.applyProjectCwd()
    }
  }

  private cleanupChild() {
    this.child = null
    this.ready = null
    this.booted = false
    this.bootHandler = null
  }

  private onLine(line: string) {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    if (msg.type === 'ready' || msg.type === 'fatal') {
      this.bootHandler?.(msg)
      if (msg.type === 'fatal' && typeof msg.error === 'string') {
        this.unavailableReason = msg.error
      }
      return
    }

    const id = typeof msg.id === 'string' ? msg.id : null
    if (!id) return
    const pending = this.pending.get(id)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(id)
    pending.resolve(msg)
  }

  private send(
    payload: Record<string, unknown>,
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (!this.child) {
      return Promise.reject(new Error('Python kernel is not running'))
    }
    const id = String(payload.id ?? createId())
    payload.id = id

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('Python kernel request timed out'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      const line = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8')
      this.child!.stdin.write(line)
    })
  }

  async eval(code: string, cellId: string): Promise<KernelRunResult> {
    await this.ensureStarted()
    const run = this.evals.begin()
    try {
      const msg = await this.send({
        op: 'eval',
        id: createId(),
        code: normalizePythonSource(code),
        cellId,
      })
      const result = normalizeResult(msg)
      if (isInterruptedReply(msg)) return cancelledResult(result, false)
      return result
    } catch (err) {
      if (run.cancelRequested) return cancelledResult(null, true)
      throw err
    } finally {
      run.end()
    }
  }

  /** Cancel the running eval: SIGINT first, kill + respawn as the fallback. */
  interrupt(options?: InterruptOptions): Promise<InterruptOutcome> {
    return runInterrupt(
      {
        language: this.language,
        evals: this.evals,
        sendSigint: () => this.child?.kill('SIGINT') ?? false,
        restart: () => this.restartForInterrupt(),
      },
      options,
    )
  }

  private restartForInterrupt() {
    const child = this.child
    this.rejectPending(new KernelInterruptedError())
    this.suppressExitReason = true
    this.cleanupChild()
    if (child) killProcessTree(child)
    void this.ensureStarted().catch(() => {
      /* status surfaces the reason */
    })
  }

  private rejectPending(err: Error) {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(err)
    }
    this.pending.clear()
  }

  async reset(): Promise<KernelRunResult> {
    await this.ensureStarted()
    const msg = await this.send({ op: 'reset', id: createId() })
    return normalizeResult(msg)
  }

  async complete(code: string, cursor: number): Promise<KernelCompleteResult> {
    await this.ensureStarted()
    const msg = await this.send(
      {
        op: 'complete',
        id: createId(),
        code: normalizePythonSource(code),
        cursor,
      },
      COMPLETE_TIMEOUT_MS,
    )
    return normalizeCompletions(msg)
  }

  async runAll(
    cells: { id: string; code: string }[],
    shouldStop: () => boolean = () => false,
  ): Promise<{ results: KernelRunResult[]; stopped: boolean }> {
    await this.ensureStarted()
    await this.reset()
    const results: KernelRunResult[] = []
    let stopped = false
    for (const cell of cells) {
      if (shouldStop()) {
        stopped = true
        break
      }
      const result = await this.eval(cell.code, cell.id)
      results.push(result)
      if (result.error || result.cancelled) {
        stopped = true
        break
      }
    }
    return { results, stopped }
  }

  stop() {
    void this.shutdown()
  }

  /** SIGTERM then kill — await so Electron/Vite quit leaves no orphan workers. */
  async shutdown(options?: ShutdownOptions): Promise<void> {
    if (!this.child) return
    this.suppressExitReason = true
    const child = this.child
    this.cleanupChild()
    this.rejectPending(new Error('Python kernel stopped'))
    await stopProcessGracefully(child, options)
  }
}
