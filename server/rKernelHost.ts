import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { findRscript } from './findRscript.ts'
import { resolveSpawnCwd } from './spawnCwd.ts'
import {
  isLoopbackRemoteAddress,
  MAX_KERNEL_BODY_BYTES,
  PayloadTooLargeError,
  validateKernelRequest,
} from './kernelHttpGuard.ts'
import {
  isProcessKernelLanguage,
  type KernelHostStatus,
  type ProcessKernelLanguage,
} from './kernelContract.ts'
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
  type KernelCompletionItem,
  type KernelEnvBinding,
  type KernelPlotPayload,
  type KernelRunResult,
  type KernelTablePayload,
} from './normalizeKernelResult.ts'
import { normalizeRSource } from './normalizeRSource.ts'
import {
  PythonKernelProcess,
  normalizePythonSource,
  resolvePythonKernelPaths,
  type CreatePythonKernelOptions,
} from './pythonKernelProcess.ts'
import {
  JuliaKernelProcess,
  normalizeJuliaSource,
  resolveJuliaKernelPaths,
  type CreateJuliaKernelOptions,
} from './juliaKernelProcess.ts'
import {
  getLibrarySnapshot,
  installLibraryPackage,
  isValidPackageSpec,
} from './packageLibrary.ts'
import { ensureJsonlite } from './ensureJsonlite.ts'
import { buildRWorkerEnv } from './rLibsEnv.ts'

export type KernelLanguage = 'r' | 'python' | 'julia' | 'javascript'
export type {
  KernelCompleteResult,
  KernelCompletionItem,
  KernelEnvBinding,
  KernelPlotPayload,
  KernelRunResult,
  KernelTablePayload,
  KernelHostStatus,
  ProcessKernelLanguage,
}
export { normalizeCompletions, normalizeResult, isProcessKernelLanguage }
export { resolvePythonKernelPaths, resolveJuliaKernelPaths }
export { buildRWorkerEnv, DEFAULT_CRAN_REPOS } from './rLibsEnv.ts'

interface Pending {
  resolve: (value: Record<string, unknown>) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

const REQUEST_TIMEOUT_MS = 60_000
const COMPLETE_TIMEOUT_MS = 5_000

/** Paths for the R worker script and writable package lib. */
export type KernelPaths = {
  /** App / repo root (always used as Rscript spawn cwd; project folder uses setwd). */
  root: string
  /** Absolute path to `worker.R` (must be a real filesystem path — not inside asar). */
  worker: string
  /** Writable directory for R packages (`jsonlite`, etc.). */
  libDir: string
  /** Optional fallback bridge dir when no project folder cwd is active. */
  bridgeFallbackDir?: string
}

export type CreateKernelSessionOptions = {
  root?: string
  workerPath?: string
  libDir?: string
  /** Packaged Python worker path (outside asar). */
  pythonWorkerPath?: string
  /** Packaged Julia worker path (outside asar). */
  juliaWorkerPath?: string
  /**
   * Per-session auth token required in `X-Cello-Token` on `/api/kernel/*`.
   * - omit / undefined → auto-generate a random token (default)
   * - string → use that shared secret
   * - null → disable token auth (in-process tests only; Host/Origin/CT still apply)
   */
  authToken?: string | null
  /** Fallback directory for `.cello/bridge` when no folder project is open. */
  bridgeFallbackDir?: string
}

function defaultRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

export { resolveSpawnCwd } from './spawnCwd.ts'

function describeSpawnFailure(rscript: string, cwd: string, err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : ''
  const message = err instanceof Error ? err.message : String(err)
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return (
      `Could not start R (${rscript}): ${message}. ` +
      `If R is installed, set Settings → R path to Rscript. Spawn cwd was ${cwd}.`
    )
  }
  return message || `Could not start R (${rscript}).`
}

export function resolveKernelPaths(options: CreateKernelSessionOptions = {}): KernelPaths {
  const root = options.root ? path.resolve(options.root) : defaultRoot()
  const worker = options.workerPath
    ? path.resolve(options.workerPath)
    : path.join(root, 'kernel', 'r', 'worker.R')
  const libDir = options.libDir
    ? path.resolve(options.libDir)
    : path.join(root, 'kernel', 'r', '.lib')
  return {
    root,
    worker,
    libDir,
    ...(options.bridgeFallbackDir ? { bridgeFallbackDir: options.bridgeFallbackDir } : {}),
  }
}

function createId(): string {
  return `req_${Math.random().toString(36).slice(2, 10)}`
}

async function resolveRscript(override: string | null): Promise<string | null> {
  // Node PATH walk — no bash/cmd/sh. Soft-null when R is absent (Windows-safe).
  // A missing Settings / CELLO_RSCRIPT path is ignored so install locations still match.
  return findRscript({ override })
}

/**
 * Human-readable reason when the R worker child exits.
 * Windows STATUS_APPLICATION_HANG is 0xCFFFFFFF (unsigned 3489660927 /
 * signed -805306369) — often seen when Rscript is spawned with a bad cwd
 * (e.g. a brand-new project folder) or a GUI/console hang.
 */
export function describeWorkerExit(code: number | null | undefined, stderr: string): string {
  const trimmed = stderr.trim()
  if (trimmed) return trimmed
  if (code === null || code === undefined) return 'R worker exited'
  const unsigned = code < 0 ? code + 0x1_0000_0000 : code
  if (unsigned === 0xcfffffff || code === -805306369) {
    return (
      'R worker hung and was terminated by Windows (STATUS_APPLICATION_HANG). ' +
      'Cello keeps the worker process cwd on the app root and only setwd() into the opened folder — ' +
      'if this persists, set Settings → R path to Rscript.exe (not Rgui/R.exe).'
    )
  }
  return `R worker exited (${code})`
}

class RKernelProcess {
  private child: ChildProcessWithoutNullStreams | null = null
  private pending = new Map<string, Pending>()
  private ready: Promise<void> | null = null
  private booted = false
  private version: string | null = null
  private lastError: string | null = null
  private unavailableReason: string | null = null
  private rscriptOverride: string | null = null
  private resolvedRscript: string | null = null
  /** Opened project folder — R setwd target only (spawn cwd stays paths.root). */
  private projectCwd: string | null = null
  /** When true, ignore exit reason from an intentional stop/reconfigure. */
  private suppressExitReason = false
  private readonly paths: KernelPaths
  private starting: Promise<void> | null = null
  readonly language = 'r' as const
  readonly evals = new EvalTracker()

  constructor(paths: KernelPaths) {
    this.paths = paths
  }

  status() {
    return {
      available: Boolean(this.child) && !this.unavailableReason,
      language: 'r' as const,
      version: this.version,
      message: this.unavailableReason,
      lastError: this.lastError,
      rscriptPath: this.resolvedRscript,
      rscriptOverride: this.rscriptOverride,
      projectCwd: this.projectCwd,
    }
  }

  /**
   * Point the kernel at an opened project folder (structure B).
   * Does **not** change the OS spawn cwd (that stays on the app/repo root so
   * worker.R + R_LIBS resolve stably). Applies `setwd` inside the live worker
   * via a lightweight `cwd` op — never through full eval/plot capture.
   */
  async setProjectCwd(cwd: string | null): Promise<ReturnType<RKernelProcess['status']>> {
    const next =
      typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd.trim()) : null
    this.projectCwd = next
    if (this.child && this.booted) {
      await this.applyProjectCwd()
    }
    return this.status()
  }

  /** Lightweight setwd inside the worker (no PNG device / run_eval). */
  private async applyProjectCwd(): Promise<void> {
    if (!this.child || !this.booted) return
    const rPath = this.projectCwd ? this.projectCwd.replace(/\\/g, '/') : null
    try {
      const msg = await this.send(
        {
          op: 'cwd',
          id: createId(),
          path: rPath,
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

  /**
   * Apply Settings R path override. Restarts the worker when the override changes.
   * Pass `null` / empty string to clear and fall back to auto-discovery.
   */
  async configure(rscriptPath: string | null): Promise<ReturnType<RKernelProcess['status']>> {
    const next =
      typeof rscriptPath === 'string' && rscriptPath.trim() ? rscriptPath.trim() : null
    if (next === this.rscriptOverride) {
      return this.status()
    }

    this.rscriptOverride = next
    this.stop()
    this.unavailableReason = null
    this.lastError = null
    this.version = null
    this.resolvedRscript = null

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
    const rscript = await resolveRscript(this.rscriptOverride)
    this.resolvedRscript = rscript
    if (!rscript) {
      this.unavailableReason = this.rscriptOverride
        ? `R was not found. Settings → R path is missing (${this.rscriptOverride}), and auto-discovery did not find Rscript. Install R or set Settings → R path.`
        : 'R is not installed. Install R and restart the app, or set Settings → R path to Rscript.'
      throw new Error(this.unavailableReason)
    }

    try {
      await ensureJsonlite(rscript, this.paths.libDir)
    } catch (err) {
      this.unavailableReason =
        err instanceof Error
          ? err.message
          : 'Could not install the jsonlite R package required by the kernel.'
      throw new Error(this.unavailableReason)
    }

    this.ready = new Promise<void>((resolve, reject) => {
      // Always spawn from a real directory — never the opened project folder,
      // and never a packaged asar file. A brand-new or synced folder as process
      // cwd has hung Rscript on Windows (exit 3489660927 / STATUS_APPLICATION_HANG).
      // Project paths are applied with setwd via applyProjectCwd after ready.
      const cwd = resolveSpawnCwd(this.paths.root)
      let child: ChildProcessWithoutNullStreams
      try {
        child = spawn(rscript, ['--vanilla', this.paths.worker], {
          cwd,
          env: buildRWorkerEnv(process.env, {
            libDir: this.paths.libDir,
            bridgeFallbackDir: this.paths.bridgeFallbackDir,
          }),
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        })
      } catch (err) {
        this.unavailableReason = describeSpawnFailure(rscript, cwd, err)
        this.lastError = this.unavailableReason
        reject(new Error(this.unavailableReason))
        return
      }
      this.child = child

      const rl = createInterface({ input: child.stdout })
      rl.on('line', (line) => this.onLine(line))

      let stderr = ''
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
        if (stderr.length > 4000) stderr = stderr.slice(-4000)
      })

      const bootTimer = setTimeout(() => {
        this.unavailableReason = 'R kernel did not become ready in time.'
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
        const detail = describeWorkerExit(code, stderr)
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

  private bootHandler: ((msg: Record<string, unknown>) => void) | null = null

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
      return Promise.reject(new Error('R kernel is not running'))
    }
    const id = String(payload.id ?? createId())
    payload.id = id

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('R kernel request timed out'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      // UTF-8 bytes only — avoid locale-dependent stdin encoding on Windows.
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
        code: normalizeRSource(code),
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
        code: normalizeRSource(code),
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
    this.rejectPending(new Error('R kernel stopped'))
    // suppressExitReason stays true until the next start() so async 'close'
    // from this kill does not overwrite a fresh configure() failure reason.
    await stopProcessGracefully(child, options)
  }
}

async function readJson(
  req: IncomingMessage,
  maxBytes = MAX_KERNEL_BODY_BYTES,
): Promise<unknown> {
  const chunks: Buffer[] = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      throw new PayloadTooLargeError(maxBytes)
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  const raw = Buffer.concat(chunks).toString('utf8')
  if (!raw.trim()) return {}
  return JSON.parse(raw) as unknown
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(payload)
}

/**
 * Shared multi-language kernel session for Vite middleware and Electron.
 * Same `/api/kernel/*` JSON contracts in both hosts. Project primary language
 * is R, Python, or Julia; cells may route eval to a sibling process kernel
 * (polyglot bridge). Multiple process kernels may stay warm. JavaScript stays
 * client-side.
 */
export type KernelSession = {
  /** Per-session token required in `X-Cello-Token`, or null when auth disabled. */
  readonly authToken: string | null
  ensureStarted: () => Promise<void>
  /** Fire-and-forget SIGTERM→kill for all process kernels. */
  stop: () => void
  /** Await SIGTERM→kill so quit paths leave no orphan R/Python/Julia workers. */
  shutdown: (options?: ShutdownOptions) => Promise<void>
  status: () => KernelHostStatus
  setLanguage: (language: ProcessKernelLanguage) => Promise<KernelHostStatus>
  setProjectCwd: (cwd: string | null) => Promise<KernelHostStatus>
  /**
   * Handle a `/api/kernel*` request. Returns true when handled
   * (caller must not call `next` / continue).
   */
  handleApi: (req: IncomingMessage, res: ServerResponse) => Promise<boolean>
}

type ActiveProcess = RKernelProcess | PythonKernelProcess | JuliaKernelProcess

function hostStatus(
  active: ProcessKernelLanguage,
  r: ReturnType<RKernelProcess['status']>,
  py: ReturnType<PythonKernelProcess['status']>,
  jl: ReturnType<JuliaKernelProcess['status']>,
): KernelHostStatus {
  const current = active === 'python' ? py : active === 'julia' ? jl : r
  return {
    available: current.available,
    language: active,
    version: current.version,
    message: current.message,
    lastError: current.lastError,
    rscriptPath: r.rscriptPath,
    rscriptOverride: r.rscriptOverride,
    pythonPath: py.executablePath,
    pythonOverride: py.executableOverride,
    juliaPath: jl.executablePath,
    juliaOverride: jl.executableOverride,
    projectCwd: current.projectCwd,
  }
}

function normalizeSourceFor(language: ProcessKernelLanguage, code: string): string {
  if (language === 'python') return normalizePythonSource(code)
  if (language === 'julia') return normalizeJuliaSource(code)
  return normalizeRSource(code)
}

export function createKernelSession(options: CreateKernelSessionOptions = {}): KernelSession {
  // Default: require a per-session secret so other local processes cannot casually
  // hit /api/kernel/*. Pass `authToken: null` only for in-process unit tests.
  const authToken =
    options.authToken === null
      ? null
      : typeof options.authToken === 'string' && options.authToken.trim()
        ? options.authToken.trim()
        : randomBytes(32).toString('hex')
  const ownsFallbackDir = !options.bridgeFallbackDir
  const bridgeFallbackDir =
    options.bridgeFallbackDir ??
    path.join(os.tmpdir(), `cello-bridge-${randomBytes(6).toString('hex')}`)

  const rPaths = resolveKernelPaths({ ...options, bridgeFallbackDir })
  const rKernel = new RKernelProcess(rPaths)
  const pythonOptions: CreatePythonKernelOptions = {
    root: options.root,
    workerPath: options.pythonWorkerPath,
    bridgeFallbackDir,
  }
  const pyKernel = new PythonKernelProcess(resolvePythonKernelPaths(pythonOptions))
  const juliaOptions: CreateJuliaKernelOptions = {
    root: options.root,
    workerPath: options.juliaWorkerPath,
    bridgeFallbackDir,
  }
  const jlKernel = new JuliaKernelProcess(resolveJuliaKernelPaths(juliaOptions))
  let activeLanguage: ProcessKernelLanguage = 'r'
  let sharedProjectCwd: string | null = null
  /** Bumped by every interrupt so multi-cell runs stop between cells. */
  let cancelGeneration = 0

  const activeKernel = (): ActiveProcess => {
    if (activeLanguage === 'python') return pyKernel
    if (activeLanguage === 'julia') return jlKernel
    return rKernel
  }

  const status = (): KernelHostStatus =>
    hostStatus(activeLanguage, rKernel.status(), pyKernel.status(), jlKernel.status())

  const kernelFor = (language: ProcessKernelLanguage): ActiveProcess => {
    if (language === 'python') return pyKernel
    if (language === 'julia') return jlKernel
    return rKernel
  }

  const ensureLanguage = async (
    language: ProcessKernelLanguage,
  ): Promise<ActiveProcess> => {
    const kernel = kernelFor(language)
    if (sharedProjectCwd) await kernel.setProjectCwd(sharedProjectCwd)
    await kernel.ensureStarted()
    return kernel
  }

  const setLanguage = async (
    language: ProcessKernelLanguage,
  ): Promise<KernelHostStatus> => {
    // Keep sibling process kernels warm so polyglot cells can hand off via
    // `.cello/bridge` without cold-starting R/Python/Julia each switch.
    activeLanguage = language
    try {
      await ensureLanguage(language)
    } catch {
      /* status surfaces the reason */
    }
    return status()
  }

  const resolveEvalLanguage = (
    requested: unknown,
  ): ProcessKernelLanguage => {
    if (isProcessKernelLanguage(requested)) return requested
    return activeLanguage
  }

  const cleanupBridgeDir = () => {
    if (ownsFallbackDir) {
      void rm(bridgeFallbackDir, { recursive: true, force: true }).catch(() => {
        /* ignore temp cleanup errors */
      })
    }
  }

  const shutdown = async (options?: ShutdownOptions) => {
    await Promise.all([
      rKernel.shutdown(options),
      pyKernel.shutdown(options),
      jlKernel.shutdown(options),
    ])
    cleanupBridgeDir()
  }

  return {
    authToken,
    ensureStarted: () => activeKernel().ensureStarted(),
    stop: () => {
      void shutdown()
    },
    shutdown,
    status,
    setLanguage,
    async setProjectCwd(cwd) {
      sharedProjectCwd =
        typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd.trim()) : null
      await rKernel.setProjectCwd(sharedProjectCwd)
      await pyKernel.setProjectCwd(sharedProjectCwd)
      await jlKernel.setProjectCwd(sharedProjectCwd)
      return status()
    },
    async handleApi(req, res) {
      const url = req.url?.split('?')[0] ?? ''
      if (!url.startsWith('/api/kernel')) return false

      const remote = req.socket?.remoteAddress
      if (remote && !isLoopbackRemoteAddress(remote)) {
        sendJson(res, 403, { error: 'Forbidden remote' })
        return true
      }

      const guard = validateKernelRequest(req, authToken)
      if (!guard.ok) {
        sendJson(res, guard.status, { error: guard.error })
        return true
      }

      try {
        if (req.method === 'GET' && url === '/api/kernel/status') {
          if (!status().available && !status().message) {
            try {
              await activeKernel().ensureStarted()
            } catch {
              /* reported below */
            }
          }
          sendJson(res, 200, status())
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/config') {
          const body = (await readJson(req)) as {
            language?: string | null
            rscriptPath?: string | null
            pythonPath?: string | null
            juliaPath?: string | null
          }

          if (body.language !== undefined && body.language !== null) {
            if (!isProcessKernelLanguage(body.language)) {
              sendJson(res, 400, {
                error: `Unsupported process kernel language: ${String(body.language)}`,
                ...status(),
              })
              return true
            }
            await setLanguage(body.language)
          }

          if (body.rscriptPath !== undefined) {
            const raw = body.rscriptPath
            const pathValue = raw === null ? null : String(raw)
            await rKernel.configure(pathValue)
          }
          if (body.pythonPath !== undefined) {
            const raw = body.pythonPath
            const pathValue = raw === null ? null : String(raw)
            await pyKernel.configure(pathValue)
          }
          if (body.juliaPath !== undefined) {
            const raw = body.juliaPath
            const pathValue = raw === null ? null : String(raw)
            await jlKernel.configure(pathValue)
          }

          // Warm the active kernel after path / language changes.
          try {
            await activeKernel().ensureStarted()
          } catch {
            /* status */
          }
          sendJson(res, 200, status())
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/cwd') {
          const body = (await readJson(req)) as { cwd?: string | null }
          const raw = body.cwd
          const cwdValue = raw === null || raw === undefined || raw === '' ? null : String(raw)
          const next = await (async () => {
            sharedProjectCwd =
              cwdValue && cwdValue.trim() ? path.resolve(cwdValue.trim()) : null
            await rKernel.setProjectCwd(sharedProjectCwd)
            await pyKernel.setProjectCwd(sharedProjectCwd)
            await jlKernel.setProjectCwd(sharedProjectCwd)
            return status()
          })()
          sendJson(res, 200, next)
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/eval') {
          const body = (await readJson(req)) as {
            code?: string
            cellId?: string
            language?: string | null
          }
          const language = resolveEvalLanguage(body.language)
          const kernel = await ensureLanguage(language)
          const result = await kernel.eval(
            String(body.code ?? ''),
            String(body.cellId ?? ''),
          )
          sendJson(res, 200, result)
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/reset') {
          const body = (await readJson(req)) as { language?: string | null }
          const language = resolveEvalLanguage(body.language)
          const kernel = await ensureLanguage(language)
          const result = await kernel.reset()
          sendJson(res, 200, result)
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/run-all') {
          const body = (await readJson(req)) as {
            cells?: { id: string; code: string; language?: string | null }[]
          }
          const cells = Array.isArray(body.cells) ? body.cells : []
          const planned = cells.map((cell) => ({
            id: String(cell.id),
            code: String(cell.code ?? ''),
            language: resolveEvalLanguage(cell.language),
          }))
          const uniqueLangs = [...new Set(planned.map((cell) => cell.language))]
          // Homogeneous run keeps the fast single-kernel reset+eval path.
          if (uniqueLangs.length === 1) {
            const language = uniqueLangs[0] ?? activeLanguage
            const kernel = await ensureLanguage(language)
            const startedAt = cancelGeneration
            const result = await kernel.runAll(
              planned.map((cell) => ({
                id: cell.id,
                code: normalizeSourceFor(language, cell.code),
              })),
              () => cancelGeneration !== startedAt,
            )
            sendJson(res, 200, {
              ...result,
              ...(cancelGeneration !== startedAt ? { cancelled: true } : {}),
            })
            return true
          }

          // Polyglot: reset each involved kernel once, then eval in order.
          const results: KernelRunResult[] = []
          let stopped = false
          const startedAt = cancelGeneration
          for (const language of uniqueLangs) {
            const kernel = await ensureLanguage(language)
            await kernel.reset()
          }
          for (const cell of planned) {
            if (cancelGeneration !== startedAt) {
              stopped = true
              break
            }
            const kernel = await ensureLanguage(cell.language)
            const result = await kernel.eval(
              normalizeSourceFor(cell.language, cell.code),
              cell.id,
            )
            results.push(result)
            if (result.error || result.cancelled) {
              stopped = true
              break
            }
          }
          sendJson(res, 200, {
            results,
            stopped,
            ...(cancelGeneration !== startedAt ? { cancelled: true } : {}),
          })
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/interrupt') {
          const body = (await readJson(req)) as { language?: string | null }
          const targets = isProcessKernelLanguage(body.language)
            ? [kernelFor(body.language)]
            : [rKernel, pyKernel, jlKernel]
          cancelGeneration += 1
          const outcomes = await Promise.all(
            targets.filter((kernel) => kernel.evals.busy).map((kernel) => kernel.interrupt()),
          )
          const primary = outcomes[0]
          sendJson(res, 200, {
            interrupted: outcomes.some((outcome) => outcome.interrupted),
            restarted: outcomes.some((outcome) => outcome.restarted),
            method: primary?.method ?? 'none',
            language: primary?.language ?? null,
            message: primary?.message ?? 'Nothing is running.',
            outcomes,
          })
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/complete') {
          const body = (await readJson(req)) as {
            code?: string
            cursor?: number
            language?: string | null
          }
          const language = resolveEvalLanguage(body.language)
          const code = String(body.code ?? '')
          const normalized = normalizeSourceFor(language, code)
          const cursor =
            typeof body.cursor === 'number' && Number.isFinite(body.cursor)
              ? Math.max(0, Math.floor(body.cursor))
              : normalized.length
          try {
            const kernel = await ensureLanguage(language)
            const result = await kernel.complete(code, cursor)
            sendJson(res, 200, result)
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            sendJson(res, 200, {
              items: [],
              prefix: '',
              error: message,
              ...status(),
            })
          }
          return true
        }

        if (req.method === 'GET' && url === '/api/kernel/library') {
          const rawUrl = req.url ?? ''
          const query = rawUrl.includes('?') ? new URL(rawUrl, 'http://127.0.0.1').searchParams : null
          const requested = query?.get('language')
          const language = isProcessKernelLanguage(requested)
            ? requested
            : activeLanguage
          const host = status()
          const override =
            language === 'python'
              ? host.pythonOverride
              : language === 'julia'
                ? host.juliaOverride
                : host.rscriptOverride
          const snapshot = await getLibrarySnapshot({
            language,
            override,
            rLibDir: rPaths.libDir,
            cwd: rPaths.root,
            projectCwd: sharedProjectCwd,
          })
          sendJson(res, 200, snapshot)
          return true
        }

        if (req.method === 'POST' && url === '/api/kernel/library/install') {
          const body = (await readJson(req)) as {
            language?: string | null
            name?: string
            package?: string
          }
          const language = isProcessKernelLanguage(body.language)
            ? body.language
            : activeLanguage
          const name = String(body.name ?? body.package ?? '').trim()
          if (!isValidPackageSpec(language, name)) {
            sendJson(res, 400, {
              error: `Invalid ${language} package name`,
              language,
              ok: false,
              message: `Invalid ${language} package name: ${name || '(empty)'}`,
            })
            return true
          }
          const host = status()
          const override =
            language === 'python'
              ? host.pythonOverride
              : language === 'julia'
                ? host.juliaOverride
                : host.rscriptOverride
          const result = await installLibraryPackage({
            language,
            name,
            override,
            rLibDir: rPaths.libDir,
            cwd: rPaths.root,
            projectCwd: sharedProjectCwd,
          })
          sendJson(res, result.ok ? 200 : 500, result)
          return true
        }

        sendJson(res, 404, { error: 'not found' })
      } catch (err) {
        if (err instanceof PayloadTooLargeError) {
          sendJson(res, 413, { error: err.message })
          return true
        }
        if (err instanceof SyntaxError) {
          sendJson(res, 400, { error: `Invalid JSON: ${err.message}` })
          return true
        }
        const message = err instanceof Error ? err.message : String(err)
        sendJson(res, 503, { error: message, ...status() })
      }
      return true
    },
  }
}

export function rKernelPlugin(): Plugin {
  const authToken = randomBytes(32).toString('hex')
  const session = createKernelSession({ authToken })
  let shuttingDown = false

  const teardown = () => {
    if (shuttingDown) return
    shuttingDown = true
    // Awaitable path; stopProcessGracefully also force-kills on process `exit`.
    void session.shutdown()
  }

  return {
    name: 'cello-kernel',
    transformIndexHtml(html, ctx) {
      // Inject per-session token only on live Vite dev server (never into `dist/`).
      if (!ctx.server) return html
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: { name: 'cello-kernel-token', content: authToken },
            injectTo: 'head',
          },
        ],
      }
    },
    configureServer(server) {
      // Probe the default R kernel in the background; Python starts on demand.
      void session.ensureStarted().catch(() => {
        /* status endpoint surfaces the reason */
      })

      server.middlewares.use(async (req, res, next) => {
        const handled = await session.handleApi(req, res)
        if (!handled) next()
      })

      // Dev-server close (Ctrl+C / vite restart) and host signals.
      server.httpServer?.once('close', teardown)
      process.once('SIGINT', teardown)
      process.once('SIGTERM', teardown)
      process.once('SIGHUP', teardown)
    },
  }
}
