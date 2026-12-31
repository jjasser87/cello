import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findJulia } from './findJulia.ts'
import { resolveSpawnCwd } from './spawnCwd.ts'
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

/**
 * Steady-state eval/reset/cwd budget. Longer than R/Python because residual
 * first-use JIT (user-defined methods, stdlib) still happens on cold Windows
 * boxes even after boot warmup.
 */
export const JULIA_REQUEST_TIMEOUT_MS = 180_000
/**
 * First few post-ready evals get extra headroom: user cell methods are not
 * in the worker warmup, and Windows Defender / cold disk can stretch first
 * JIT. After that we fall back to JULIA_REQUEST_TIMEOUT_MS — not a permanent
 * huge blind timeout.
 */
export const JULIA_FIRST_EVAL_TIMEOUT_MS = 300_000
/** How many successful evals keep the first-eval grace budget. */
export const JULIA_FIRST_EVAL_GRACE_COUNT = 2
const COMPLETE_TIMEOUT_MS = 5_000
/**
 * Absolute boot ceiling. The worker emits `{"type":"boot",...}` heartbeats;
 * the host also applies JULIA_BOOT_IDLE_MS and refreshes it on each heartbeat
 * so a slow-but-alive Windows cold compile is not killed mid-boot.
 */
export function juliaBootTimeoutMs(
  platform: NodeJS.Platform = process.platform,
): number {
  // Linux CI/dev is usually warm; win32 + darwin (juliaup / .app) need more.
  return platform === 'linux' ? 120_000 : 300_000
}
/**
 * Idle gap without a boot heartbeat before we declare boot dead. Absolute
 * ceiling still comes from juliaBootTimeoutMs().
 */
export function juliaBootIdleMs(
  platform: NodeJS.Platform = process.platform,
): number {
  return platform === 'linux' ? 60_000 : 90_000
}
const BOOT_TIMEOUT_MS = juliaBootTimeoutMs()
const BOOT_IDLE_MS = juliaBootIdleMs()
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
    // Do NOT pass --compile=min. That flag made "ready" cheap on Windows CI
    // (#79) but left the process interpret-heavy for the whole lifetime, so
    // ordinary cells (plots / bootstrap loops) still hit the host eval
    // timeout after #89's 180s bump. Prefer real JIT + boot heartbeats.
    workerPath,
  ]
}

/** Request budget for an eval given how many evals have already succeeded. */
export function juliaEvalTimeoutMs(evalsCompleted: number): number {
  return evalsCompleted < JULIA_FIRST_EVAL_GRACE_COUNT
    ? JULIA_FIRST_EVAL_TIMEOUT_MS
    : JULIA_REQUEST_TIMEOUT_MS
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
  /** Successful evals since last start — drives first-eval grace timeout. */
  private evalsCompleted = 0
  private starting: Promise<void> | null = null
  readonly language = 'julia' as const
  readonly evals = new EvalTracker()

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
      // cwd can still be the first host request after ready (folder project).
      const msg = await this.send(
        {
          op: 'cwd',
          id: createId(),
          path: jlPath,
        },
        JULIA_FIRST_EVAL_TIMEOUT_MS,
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
    if (!this.starting) {
      this.starting = this.start().finally(() => {
        this.starting = null
      })
    }
    await this.starting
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
    this.evalsCompleted = 0
    this.ready = new Promise<void>((resolve, reject) => {
      const child = spawn(
        julia,
        juliaWorkerArgs(this.paths.worker),
        {
          cwd: resolveSpawnCwd(this.paths.root),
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

      let settled = false
      const failBoot = (reason: string) => {
        if (settled) return
        settled = true
        clearTimeout(absoluteTimer)
        clearTimeout(idleTimer)
        this.unavailableReason = reason
        reject(new Error(reason))
        this.stop()
      }

      const bootDeadlineMessage = () => {
        const detail = stderr.trim()
        return detail
          ? `Julia kernel did not become ready in time. ${detail}`
          : 'Julia kernel did not become ready in time.'
      }

      // Absolute ceiling — even a chatty-but-stuck boot cannot run forever.
      const absoluteTimer = setTimeout(() => {
        failBoot(bootDeadlineMessage())
      }, BOOT_TIMEOUT_MS)

      // Idle gap — refreshed on each `boot` heartbeat from the worker.
      let idleTimer = setTimeout(() => {
        failBoot(bootDeadlineMessage())
      }, BOOT_IDLE_MS)

      const refreshBootIdle = () => {
        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => {
          failBoot(bootDeadlineMessage())
        }, BOOT_IDLE_MS)
      }

      const onReady = (msg: Record<string, unknown>) => {
        if (msg.type === 'boot') {
          refreshBootIdle()
          return
        }
        if (msg.type === 'ready') {
          if (settled) return
          settled = true
          clearTimeout(absoluteTimer)
          clearTimeout(idleTimer)
          this.booted = true
          this.version = typeof msg.version === 'string' ? msg.version : null
          this.unavailableReason = null
          resolve()
        }
      }
      this.bootHandler = onReady

      child.on('error', (err) => {
        clearTimeout(absoluteTimer)
        clearTimeout(idleTimer)
        this.unavailableReason = err.message
        this.lastError = err.message
        if (!this.booted && !settled) {
          settled = true
          reject(err)
        }
        this.cleanupChild()
      })

      child.on('close', (code) => {
        clearTimeout(absoluteTimer)
        clearTimeout(idleTimer)
        // A restarted kernel already owns a newer child — don't clobber it.
        if (this.child !== null && this.child !== child) return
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
        if (!wasBooted && !this.suppressExitReason && !settled) {
          settled = true
          reject(new Error(detail))
        }
      })
    })

    await this.ready
  }

  private cleanupChild() {
    this.child = null
    this.ready = null
    this.booted = false
    this.bootHandler = null
    this.evalsCompleted = 0
  }

  private onLine(line: string) {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line) as Record<string, unknown>
    } catch {
      return
    }

    if (msg.type === 'boot' || msg.type === 'ready' || msg.type === 'fatal') {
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
    const timeoutMs = juliaEvalTimeoutMs(this.evalsCompleted)
    const run = this.evals.begin()
    try {
      const msg = await this.send(
        {
          op: 'eval',
          id: createId(),
          code: normalizeJuliaSource(code),
          cellId,
        },
        timeoutMs,
      )
      const result = normalizeResult(msg)
      // Count completed attempts (including soft errors) — grace is about JIT
      // residual, not about success. Hard send() failures throw before here.
      this.evalsCompleted += 1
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
        code: normalizeJuliaSource(code),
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
    this.rejectPending(new Error('Julia kernel stopped'))
    await stopProcessGracefully(child, options)
  }
}
