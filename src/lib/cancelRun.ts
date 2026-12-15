import type { ConsoleEntry } from '../types.ts'
import { packageRunOutputs } from './runArtifacts.ts'
import type { RunArtifacts } from './runtime.ts'

export const CANCELLED_LABEL = 'Cancelled'

export const KERNEL_RESTART_WARNING =
  'Warning: the kernel was restarted to stop this run, so Env variables were cleared. ' +
  'Re-run earlier cells to restore them.'

/** Console lines for a cancelled cell: partial output, status, restart warning. */
export function cancelledConsoleLines(
  result: Pick<RunArtifacts, 'logs' | 'restarted'>,
): string[] {
  return [
    ...result.logs,
    CANCELLED_LABEL,
    ...(result.restarted ? [KERNEL_RESTART_WARNING] : []),
  ]
}

/**
 * Console entry for a cancelled run. History / Plot / Data are untouched — a
 * cancel is not a code change and produces no new artifacts.
 */
export function buildCancelledConsole(args: {
  cellId: string
  cellName: string
  code: string
  result: RunArtifacts
  previousConsole?: ConsoleEntry | null
}): { entry: ConsoleEntry; reused: boolean; lines: string[] } {
  const lines = cancelledConsoleLines(args.result)
  const packaged = packageRunOutputs({
    cellId: args.cellId,
    cellName: args.cellName,
    code: args.code,
    previousConsole: args.previousConsole ?? null,
    result: {
      logs: lines,
      plot: null,
      table: null,
      env: args.result.env,
    },
  })
  return {
    entry: { ...packaged.consoleEntry, status: 'cancelled' },
    reused: packaged.consoleReused,
    lines,
  }
}

/** Extra Console line when Cancel landed between cells of a multi-cell run. */
export function cancelledBetweenCellsLines(restarted: boolean): string[] {
  return [CANCELLED_LABEL, ...(restarted ? [KERNEL_RESTART_WARNING] : [])]
}

/**
 * Retry schedule for Stop pressed before the host has started the eval
 * (request still in flight). Returns delays in ms.
 */
export const CANCEL_RETRY_DELAYS_MS = [120, 200, 300, 400, 600] as const
