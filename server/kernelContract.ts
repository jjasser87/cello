/**
 * Shared process-kernel contract for Cello adapters (R, Python, Julia, …).
 *
 * Kernels speak NDJSON over stdin/stdout with the same ops the host routes:
 * `ready` boot, then `eval` | `reset` | `cwd` | `complete` | `ping`.
 * Result payloads are normalized via `normalizeKernelResult.ts`.
 *
 * Tabular polyglot handoff uses an explicit file bridge (`.cello/bridge/*.json`)
 * via `cello.export` / `cello.load` — not shared memory across processes.
 *
 * JavaScript stays an in-browser runtime and is not a process kernel.
 */

import type { EvalTracker, InterruptOptions, InterruptOutcome } from './kernelInterrupt.ts'
import type {
  KernelCompleteResult,
  KernelRunResult,
} from './normalizeKernelResult.ts'

/** Process kernels hosted by Node (desktop / Vite middleware). */
export type ProcessKernelLanguage = 'r' | 'python' | 'julia'

/** All project languages (process + in-browser). */
export type KernelLanguage = ProcessKernelLanguage | 'javascript'

export function isProcessKernelLanguage(
  value: unknown,
): value is ProcessKernelLanguage {
  return value === 'r' || value === 'python' || value === 'julia'
}

export function isKernelLanguage(value: unknown): value is KernelLanguage {
  return (
    value === 'r' ||
    value === 'python' ||
    value === 'julia' ||
    value === 'javascript'
  )
}

export type ProcessKernelStatus = {
  available: boolean
  language: ProcessKernelLanguage
  version: string | null
  message: string | null
  lastError: string | null
  /** Resolved interpreter path (Rscript / python / julia). */
  executablePath: string | null
  /** Settings override currently applied (`null` = auto-discover). */
  executableOverride: string | null
  projectCwd: string | null
}

/**
 * Minimal adapter surface every process kernel implements.
 * HTTP routing lives in the shared session — kernels stay language-specific.
 */
export type ProcessKernel = {
  status: () => ProcessKernelStatus
  setProjectCwd: (cwd: string | null) => Promise<ProcessKernelStatus>
  configure: (executablePath: string | null) => Promise<ProcessKernelStatus>
  ensureStarted: () => Promise<void>
  eval: (code: string, cellId: string) => Promise<KernelRunResult>
  reset: () => Promise<KernelRunResult>
  complete: (code: string, cursor: number) => Promise<KernelCompleteResult>
  runAll: (
    cells: { id: string; code: string }[],
    shouldStop?: () => boolean,
  ) => Promise<{ results: KernelRunResult[]; stopped: boolean }>
  /** Cancel the running eval (SIGINT, else kill + respawn). Resolves when settled. */
  interrupt: (options?: InterruptOptions) => Promise<InterruptOutcome>
  readonly evals: EvalTracker
  stop: () => void
}

/** Body of `POST /api/kernel/interrupt`. */
export type KernelInterruptBody = {
  /** Interrupt only this kernel; omit to interrupt every kernel with a running eval. */
  language?: ProcessKernelLanguage | null
}

export type KernelConfigBody = {
  /** Primary process kernel for the opened project (`javascript` is client-only). */
  language?: ProcessKernelLanguage | null
  rscriptPath?: string | null
  pythonPath?: string | null
  juliaPath?: string | null
}

/** Optional per-request language for polyglot cell eval / reset / complete. */
export type KernelEvalBody = {
  code?: string
  cellId?: string
  language?: ProcessKernelLanguage | null
}

/** Combined status returned by `/api/kernel/status` and `/api/kernel/config`. */
export type KernelHostStatus = {
  available: boolean
  language: ProcessKernelLanguage
  version: string | null
  message: string | null
  lastError: string | null
  rscriptPath: string | null
  rscriptOverride: string | null
  pythonPath: string | null
  pythonOverride: string | null
  juliaPath: string | null
  juliaOverride: string | null
  projectCwd: string | null
}
