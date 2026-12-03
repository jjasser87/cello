/**
 * Install jsonlite into Cello's private R lib, serializing concurrent attempts.
 *
 * Node's test runner runs server/*.test.ts in parallel processes that all share
 * kernel/r/.lib. Without a lock, Windows install.packages races create a stale
 * 00LOCK and fail with "failed to lock directory … for modifying".
 */
import { spawn } from 'node:child_process'
import { access, mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { buildRWorkerEnv, DEFAULT_CRAN_REPOS } from './rLibsEnv.ts'

const LOCK_DIR_NAME = '.cello-jsonlite-lock'
const R_LOCK_NAMES = ['00LOCK', '00LOCK-jsonlite'] as const
const WAIT_MS = 500
const DEADLINE_MS = 120_000

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function clearRInstallLocks(libDir: string): Promise<void> {
  for (const name of R_LOCK_NAMES) {
    await rm(path.join(libDir, name), { recursive: true, force: true })
  }
}

async function installJsonliteOnce(rscript: string, libDir: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      rscript,
      [
        '-e',
        `install.packages("jsonlite", repos=${JSON.stringify(DEFAULT_CRAN_REPOS)}, lib=${JSON.stringify(libDir)})`,
      ],
      {
        env: buildRWorkerEnv(process.env, { libDir }),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    )
    let err = ''
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8')
    })
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`Failed to install jsonlite: ${err.trim() || `exit ${code}`}`))
    })
  })
}

/**
 * Ensure `jsonlite` is present under `libDir`. Safe under parallel callers
 * (cross-process mkdir lock + clear R 00LOCK before installing).
 */
export async function ensureJsonlite(rscript: string, libDir: string): Promise<void> {
  await mkdir(libDir, { recursive: true })
  const marker = path.join(libDir, 'jsonlite')
  if (await pathExists(marker)) return

  const lockDir = path.join(libDir, LOCK_DIR_NAME)
  const deadline = Date.now() + DEADLINE_MS

  while (Date.now() < deadline) {
    if (await pathExists(marker)) return

    try {
      await mkdir(lockDir)
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code: unknown }).code)
          : ''
      if (code === 'EEXIST' || code === 'EPERM') {
        await sleep(WAIT_MS)
        continue
      }
      throw err
    }

    try {
      if (await pathExists(marker)) return
      await clearRInstallLocks(libDir)
      await installJsonliteOnce(rscript, libDir)
      return
    } finally {
      await rm(lockDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  throw new Error(`Timed out waiting to install jsonlite into ${libDir}`)
}
