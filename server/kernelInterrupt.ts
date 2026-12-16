import { spawnSync, type ChildProcess } from 'node:child_process'
import type { ProcessKernelLanguage } from './kernelContract.ts'
import type { KernelRunResult } from './normalizeKernelResult.ts'

/** How long a cooperative SIGINT may take before the kernel is restarted. */
export const INTERRUPT_GRACE_MS = 3_000

/** How long a polite SIGTERM may take before the process tree is hard-killed. */
export const SHUTDOWN_GRACE_MS = 2_000

/** Workers still exiting after SIGTERM — force-killed on process `exit`. */
const pendingShutdowns = new Set<ChildProcess>()
let exitHookInstalled = false

function ensureShutdownExitHook() {
  if (exitHookInstalled) return
  exitHookInstalled = true
  process.on('exit', () => {
    for (const child of pendingShutdowns) {
      killProcessTree(child)
    }
    pendingShutdowns.clear()
  })
}

export type ShutdownOptions = {
  graceMs?: number
  platform?: NodeJS.Platform
}

/**
 * SIGTERM first, then `killProcessTree` if the worker is still alive after the
 * grace window. Resolves when the process has exited (or was force-killed).
 * Registers an `exit` hook so a host process death cannot leave orphans.
 */
export function stopProcessGracefully(
  child: ChildProcess | null | undefined,
  options: ShutdownOptions = {},
): Promise<void> {
  if (!child) return Promise.resolve()
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve()

  ensureShutdownExitHook()
  pendingShutdowns.add(child)

  const graceMs = options.graceMs ?? SHUTDOWN_GRACE_MS
  const platform = options.platform ?? process.platform

  return new Promise((resolve) => {
    let settled = false
    let timer: NodeJS.Timeout | undefined
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      pendingShutdowns.delete(child)
      resolve()
    }

    child.once('exit', done)

    try {
      child.kill('SIGTERM')
    } catch {
      done()
      return
    }

    if (child.exitCode !== null || child.signalCode !== null) {
      done()
      return
    }

    timer = setTimeout(() => {
      killProcessTree(child, platform)
      // taskkill / SIGKILL is sync; still give the `exit` event a beat.
      const forceTimer = setTimeout(done, 50)
      child.once('exit', () => {
        clearTimeout(forceTimer)
        done()
      })
    }, graceMs)
  })
}

export type InterruptMethod = 'sigint' | 'restart' | 'none'

export type InterruptOutcome = {
  language: ProcessKernelLanguage
  /** True when an eval was running and has been cancelled. */
  interrupted: boolean
  method: InterruptMethod
  /** The kernel process was killed and respawned — in-memory state is gone. */
  restarted: boolean
  message: string
}

/** Rejected into the pending eval when the host restarts the kernel to cancel it. */
export class KernelInterruptedError extends Error {
  constructor() {
    super('Cancelled')
    this.name = 'KernelInterruptedError'
  }
}

/** SIGINT reaches the interpreter only on POSIX; Windows falls back to kill + respawn. */
export function supportsSigint(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32'
}

/**
 * Hard-kill a kernel and anything it spawned. `Rscript.exe` on Windows
 * launches `R.exe` as a child, so a plain `kill()` would orphan the worker.
 * Uses sync `taskkill` so process-`exit` hooks and quit paths cannot race.
 */
export function killProcessTree(
  child: Pick<ChildProcess, 'pid' | 'kill'>,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === 'win32' && child.pid) {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      })
      return
    } catch {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      return
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    /* already gone */
  }
}

/** Tracks the single in-flight eval of a process kernel. */
export class EvalTracker {
  private current: {
    cancelRequested: boolean
    settled: Promise<void>
    release: () => void
  } | null = null

  get busy(): boolean {
    return this.current !== null
  }

  begin(): { readonly cancelRequested: boolean; end: () => void } {
    let release = () => {}
    const settled = new Promise<void>((resolve) => {
      release = resolve
    })
    const entry = { cancelRequested: false, settled, release }
    this.current = entry
    return {
      get cancelRequested() {
        return entry.cancelRequested
      },
      end: () => {
        if (this.current === entry) this.current = null
        entry.release()
      },
    }
  }

  /** Flag the running eval as cancelled. Returns false when nothing is running. */
  requestCancel(): boolean {
    if (!this.current) return false
    this.current.cancelRequested = true
    return true
  }

  /** Resolves true when the eval finished within `ms`, false on timeout. */
  async waitForSettle(ms: number): Promise<boolean> {
    const entry = this.current
    if (!entry) return true
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms)
    })
    try {
      return await Promise.race([entry.settled.then(() => true as const), timeout])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** What `runInterrupt` needs from a process kernel. */
export type InterruptTarget = {
  readonly language: ProcessKernelLanguage
  readonly evals: EvalTracker
  /** Deliver SIGINT to the worker. Returns false when no worker exists. */
  sendSigint: () => boolean
  /** Reject the pending eval, kill the worker tree, and respawn lazily. */
  restart: () => void
}

export type InterruptOptions = { platform?: NodeJS.Platform; graceMs?: number }

export async function runInterrupt(
  target: InterruptTarget,
  options: InterruptOptions = {},
): Promise<InterruptOutcome> {
  const platform = options.platform ?? process.platform
  const graceMs = options.graceMs ?? INTERRUPT_GRACE_MS
  const { language } = target

  if (!target.evals.requestCancel()) {
    return {
      language,
      interrupted: false,
      method: 'none',
      restarted: false,
      message: 'Nothing is running.',
    }
  }

  if (supportsSigint(platform) && target.sendSigint()) {
    const settled = await target.evals.waitForSettle(graceMs)
    if (settled) {
      return {
        language,
        interrupted: true,
        method: 'sigint',
        restarted: false,
        message: 'Cancelled.',
      }
    }
  }

  target.restart()
  return {
    language,
    interrupted: true,
    method: 'restart',
    restarted: true,
    message: 'Cancelled by restarting the kernel; Env variables were cleared.',
  }
}

/**
 * Shape a worker reply for a cancelled eval. A worker marks its own reply with
 * `interrupted: true` after catching the interrupt; a host restart has no reply.
 */
export function cancelledResult(
  base: KernelRunResult | null,
  restarted: boolean,
): KernelRunResult {
  return {
    logs: base?.logs ?? [],
    plot: base?.plot ?? null,
    table: base?.table ?? null,
    env: restarted ? [] : (base?.env ?? []),
    cancelled: true,
    ...(restarted ? { restarted: true } : {}),
  }
}
