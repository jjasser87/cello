import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findJulia } from './findJulia.ts'
import type { ProcessKernel, ProcessKernelStatus } from './kernelContract.ts'
import {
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

/**
 * Eval/reset/cwd request budget. Longer than R/Python: even after boot
 * warmup, first use of packages / Methods can still JIT for a while, and
 * `--compile=min` (needed for fast ready) shifts more work into requests.
 */
export const JULIA_REQUEST_TIMEOUT_MS = 180_000
const COMPLETE_TIMEOUT_MS = 5_000
/**
 * Julia first boot can compile the worker script. Windows CI and macOS
 * juliaup cold starts are especially slow; keep a longer ready window than
 * R/Python and prefer `--compile=min` so "ready" is not blocked on compiling
 * the whole file. The worker warms the eval/cwd path before emitting ready so
 * that deferred compile does not become a user-facing request timeout.
 */
export function juliaBootTimeoutMs(
  platform: NodeJS.Platform = process.platform,
): number {
  // Linux CI/dev is usually warm; win32 + darwin (juliaup / .app) need more.
  return platform === 'linux' ? 90_000 : 180_000
}
const BOOT_TIMEOUT_MS = juliaBootTimeoutMs()
const BOOT_ATTEMPTS = 2

export type JuliaKernelPaths = {
  /** App / repo root (always used as Julia spawn cwd; project folder uses cd). */
  root: string
  /** Absolute path to `worker.jl` (must be a real filesystem path — not inside asar). */
  worker: string
  /** Optional fallback bridge dir when no project folder cwd is active. */
  bridgeFallbackDir?: string
}

export type CreateJuliaKernelOptions = {
  root?: string
  workerPath?: string
  bridgeFallbackDir?: string
}

function defaultRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

export function resolveJuliaKernelPaths(
  options: CreateJuliaKernelOptions = {},
): JuliaKernelPaths {
  const root = options.root ? path.resolve(options.root) : defaultRoot()
  const worker = options.workerPath
    ? path.resolve(options.workerPath)
    : path.join(root, 'kernel', 'julia', 'worker.jl')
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

async function resolveJulia(override: string | null): Promise<string | null> {
  return findJulia({ override })
}

/**
 * Env for the Julia worker process.
 *
 * Parent shells often set `JULIA_PROJECT` / `JULIA_LOAD_PATH` for a specific
 * package project. Inheriting those can hide stdlibs (`using Random` fails with
 * "Package Random not found") or activate a broken Project.toml under the
 * notebook folder. Always pin a platform-correct LOAD_PATH that includes
 * `@stdlib`, and drop inherited project activation.
 */
export function buildJuliaWorkerEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: {
    bridgeFallbackDir?: string
    platform?: NodeJS.Platform
  } = {},
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform
  const delim = platform === 'win32' ? ';' : ':'
  const env: NodeJS.ProcessEnv = { ...baseEnv }

  // Drop inherited project / load-path so a shell-activated env cannot hide
  // stdlibs or force a bad Project.toml onto notebook cells.
  delete env.JULIA_PROJECT
  delete env.JULIA_LOAD_PATH

  // `@` = default shared env (packages the user installed globally);
  // `@stdlib` = Random, Statistics, … — required for polyglot demo cells.
  env.JULIA_LOAD_PATH = ['@', '@stdlib'].join(delim)

  if (options.bridgeFallbackDir) {
    env.CELLO_BRIDGE_FALLBACK_DIR = options.bridgeFallbackDir
  }

  return env
}

/** Normalize cell source before sending to the worker (CRLF / BOM). */
export function normalizeJuliaSource(code: string): string {
  let text = String(code ?? '')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

/** Args passed to `julia` when spawning the NDJSON worker. */
export function juliaWorkerArgs(workerPath: string): string[] {
  return [
    // Empty --project disables auto-activation of a Project.toml next to
    // cwd (app root or an opened folder). Notebook cells still `cd` via
    // the cwd op without turning that folder into the active project.
    '--project=',
    '--startup-file=no',
    '--history-file=no',
    '--color=no',
    '--quiet',
    // Defer method compile until first use so "ready" is not gated on
    // compiling the whole worker (helps slow Windows CI runners).
    '--compile=min',
    workerPath,
  ]
}

export function describeJuliaWorkerExit(
  code: number | null | undefined,
  stderr: string,
): string {
  const trimmed = stderr.trim()
  if (trimmed) return trimmed
  if (code === null || code === undefined) return 'Julia worker exited'
  return `Julia worker exited (${code})`
}

export class JuliaKernelProcess implements ProcessKernel {
  private child: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<string, Pending>()
  private ready: Promise<void> | null = null
  private booted = false
  private version: string | null = null
  private lastError: string | null = null
  private unavailableReason: string | null = null
  private juliaOverride: string | null = null
  private resolvedJulia: string | null = null
  private projectCwd: string | null = null
  private suppressExitReason = false
  private readonly paths: JuliaKernelPaths
  private bootHandler: ((msg: Record<string, unknown>) => void) | null = null

  constructor(paths: JuliaKernelPaths) {
    this.paths = paths
  }

  status(): ProcessKernelStatus {
    return {
      available: Boolean(this.child) && !this.unavailableReason,
      language: 'julia',
      version: this.version,
      message: this.unavailableReason,
      lastError: this.lastError,
      executablePath: this.resolvedJulia,
      executableOverride: this.juliaOverride,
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
    const jlPath = this.projectCwd ? this.projectCwd.replace(/\\/g, '/') : null
    try {
      // Same budget as eval — post-ready cwd is often the first real request
      // and still pays residual JIT under `--compile=min`.
      const msg = await this.send(
        {
          op: 'cwd',
          id: createId(),
          path: jlPath,
        },
        JULIA_REQUEST_TIMEOUT_MS,
      )
      if (typeof msg.error === 'string' && msg.error) {
        this.lastError = msg.error
      }
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err)
    }
  }

  async configure(juliaPath: string | null): Promise<ProcessKernelStatus> {
    const next =
      typeof juliaPath === 'string' && juliaPath.trim() ? juliaPath.trim() : null
    if (next === this.juliaOverride) {
      return this.status()
    }

    this.juliaOverride = next
    this.stop()
    this.unavailableReason = null
    this.lastError = null
    this.version = null
    this.resolvedJulia = null

    try {
      await this.ensureStarted()
    } catch {
      /* status surfaces the reason */
    }
    return this.status()
  }

  async ensureStarted(): Promise<void> {
    if (this.child && this.ready) {
      await this.ready
      return
    }
    // Prior boot failures clear `child`/`ready` in cleanup; allow a fresh start
    // instead of permanently sticky unavailableReason.
    await this.start()
  }

  private async start(): Promise<void> {
    const julia = await resolveJulia(this.juliaOverride)
    this.resolvedJulia = julia
    if (!julia) {
      this.unavailableReason = this.juliaOverride
        ? `Julia path not found: ${this.juliaOverride}. Check Settings → Julia path.`
        : 'Julia is not installed. Install Julia and restart the app, or set Settings → Julia path.'
      throw new Error(this.unavailableReason)
    }

    if (!(await pathExists(this.paths.worker))) {
      this.unavailableReason = `Julia worker not found: ${this.paths.worker}`
      throw new Error(this.unavailableReason)
    }

    let lastError: Error | null = null
    for (let attempt = 1; attempt <= BOOT_ATTEMPTS; attempt += 1) {
      this.unavailableReason = null
      this.lastError = null
      try {
        await this.spawnWorker(julia)
        if (this.projectCwd) {
          await this.applyProjectCwd()
        }
        return
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err))
        this.stop()
        if (attempt < BOOT_ATTEMPTS) {
          // Brief pause before retry — Windows runners occasionally stall on first spawn.
          await new Promise((resolve) => setTimeout(resolve, 750))
        }
      }
    }
    this.unavailableReason = lastError?.message ?? 'Julia kernel failed to start.'
    throw lastError ?? new Error(this.unavailableReason)
  }

  private async spawnWorker(julia: string): Promise<void> {
    this.suppressExitReason = false
    this.ready = new Promise<void>((resolve, reject) => {
      const child = spawn(
        julia,
        juliaWorkerArgs(this.paths.worker),
        {
          cwd: this.paths.root,
          env: buildJuliaWorkerEnv(process.env, {
            bridgeFallbackDir: this.paths.bridgeFallbackDir,
          }),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )
      this.child = child

      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => this.onLine(line))

      let stderr = ''
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (stderr.length > 4000) stderr = stderr.slice(-4000)
      })

      const bootTimer = setTimeout(() => {
        const detail = stderr.trim()
        this.unavailableReason = detail
          ? `Julia kernel did not become ready in time. ${detail}`
          : 'Julia kernel did not become ready in time.'
        reject(new Error(this.unavailableReason))
        this.stop()
      }, BOOT_TIMEOUT_MS)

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
        const detail = describeJuliaWorkerExit(code, stderr)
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
    timeoutMs = JULIA_REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    if (!this.child) {
      return Promise.reject(new Error('Julia kernel is not running'))
    }
    const id = String(payload.id ?? createId())
    payload.id = id
    const op = typeof payload.op === 'string' ? payload.op : 'request'

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(
          new Error(
            `Julia kernel ${op} timed out after ${Math.round(timeoutMs / 1000)}s`,
          ),
        )
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      const line = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8')
      this.child!.stdin.write(line)
    })
  }

  async eval(code: string, cellId: string): Promise<KernelRunResult> {
    await this.ensureStarted()
    const msg = await this.send({
      op: 'eval',
      id: createId(),
      code: normalizeJuliaSource(code),
      cellId,
    })
    return normalizeResult(msg)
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
        code: normalizeJuliaSource(code),
        cursor,
      },
      COMPLETE_TIMEOUT_MS,
    )
    return normalizeCompletions(msg)
  }

  async runAll(
    cells: { id: string; code: string }[],
  ): Promise<{ results: KernelRunResult[]; stopped: boolean }> {
    await this.ensureStarted()
    await this.reset()
    const results: KernelRunResult[] = []
    let stopped = false
    for (const cell of cells) {
      const result = await this.eval(cell.code, cell.id)
      results.push(result)
      if (result.error) {
        stopped = true
        break
      }
    }
    return { results, stopped }
  }

  stop() {
    if (this.child) {
      this.suppressExitReason = true
      this.child.kill('SIGTERM')
      this.cleanupChild()
    }
  }
}
