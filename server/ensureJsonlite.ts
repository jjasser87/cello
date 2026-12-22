/**
 * Install jsonlite into Cello's private R lib, serializing concurrent attempts.
 *
 * Node's test runner runs server/*.test.ts in parallel processes that all share
 * kernel/r/.lib. Without a lock, Windows install.packages races create a stale
 * 00LOCK and fail with "failed to lock directory … for modifying".
 *
 * `install.packages` creates `libDir/jsonlite` before the package is loadable.
 * Treat jsonlite as present only after NAMESPACE and Meta/package.rds exist and
 * R's 00LOCK is gone, otherwise a sibling worker can start, fail to load
 * jsonlite, and exit before emitting ready.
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

async function rInstallLockPresent(libDir: string): Promise<boolean> {
  for (const name of R_LOCK_NAMES) {
    if (await pathExists(path.join(libDir, name))) return true
  }
  return false
}

async function clearRInstallLocks(libDir: string): Promise<void> {
  for (const name of R_LOCK_NAMES) {
    await rm(path.join(libDir, name), { recursive: true, force: true })
  }
}

/** True only when jsonlite is fully installed and not mid-write. */
export async function isJsonliteInstalled(libDir: string): Promise<boolean> {
  const pkg = path.join(libDir, 'jsonlite')
  if (!(await pathExists(path.join(pkg, 'NAMESPACE')))) return false
  if (!(await pathExists(path.join(pkg, 'Meta', 'package.rds')))) return false
  if (await rInstallLockPresent(libDir)) return false
  return true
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
    let settled = false
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      fn()
    }
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8')
    })
    child.on('error', (spawnErr) => {
      finish(() => reject(spawnErr))
    })
    child.on('close', (code) => {
      finish(() => {
        if (code === 0) resolve()
        else reject(new Error(`Failed to install jsonlite: ${err.trim() || `exit ${code}`}`))
      })
    })
  })
}

/**
 * Ensure `jsonlite` is present under `libDir`. Safe under parallel callers
 * (cross-process mkdir lock + clear R 00LOCK before installing).
 */
export async function ensureJsonlite(rscript: string, libDir: string): Promise<void> {
  await mkdir(libDir, { recursive: true })
  if (await isJsonliteInstalled(libDir)) return

  const lockDir = path.join(libDir, LOCK_DIR_NAME)
  const deadline = Date.now() + DEADLINE_MS

  while (Date.now() < deadline) {
    if (await isJsonliteInstalled(libDir)) return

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
      if (await isJsonliteInstalled(libDir)) return
      await clearRInstallLocks(libDir)
      await installJsonliteOnce(rscript, libDir)
      if (!(await isJsonliteInstalled(libDir))) {
        throw new Error(`jsonlite install finished but the package is incomplete in ${libDir}`)
      }
      return
    } finally {
      await rm(lockDir, { recursive: true, force: true }).catch(() => {})
    }
  }

  throw new Error(`Timed out waiting to install jsonlite into ${libDir}`)
}
