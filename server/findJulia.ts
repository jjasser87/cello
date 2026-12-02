import { access, constants } from 'node:fs/promises'
import path from 'node:path'

export type FindJuliaOptions = {
  /** Override PATH / Path env vars. Defaults to process.env. */
  env?: NodeJS.ProcessEnv
  /** Override platform. Defaults to process.platform. */
  platform?: NodeJS.Platform
  /**
   * Explicit path to a Julia binary. When set (non-empty), only this path
   * is considered — no PATH fallback on miss.
   */
  override?: string | null
  /**
   * When true (default), honor `CELLO_JULIA` from `env` if `override` is empty.
   * Same no-fallback rule as `override` when the env value is set.
   */
  honorEnv?: boolean
  /**
   * Injected existence check for tests. Defaults to fs.access with execute
   * bit on POSIX and existence on Windows.
   */
  pathExists?: (target: string) => Promise<boolean>
}

const POSIX_FALLBACK_DIRS = ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']

function juliaBasenames(platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    return ['julia.exe', 'julia']
  }
  return ['julia']
}

async function defaultPathExists(target: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (platform === 'win32') {
      await access(target, constants.F_OK)
    } else {
      await access(target, constants.X_OK)
    }
    return true
  } catch {
    return false
  }
}

function pathEntries(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const raw = env.PATH ?? env.Path ?? ''
  const splitOn = pathApi(platform).delimiter
  return raw
    .split(splitOn)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
}

function pathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

/**
 * Locate a Julia binary without spawning a shell.
 * Order: explicit `override` → `CELLO_JULIA` (unless honorEnv=false) → PATH
 * (and a few well-known locations). Never invokes bash/cmd/sh.
 */
export async function findJulia(options: FindJuliaOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const pathExists =
    options.pathExists ?? ((target: string) => defaultPathExists(target, platform))
  const names = juliaBasenames(platform)
  const paths = pathApi(platform)

  const explicit =
    (typeof options.override === 'string' ? options.override.trim() : '') ||
    (options.honorEnv === false ? '' : String(env.CELLO_JULIA ?? '').trim())
  if (explicit) {
    return (await pathExists(explicit)) ? explicit : null
  }

  const dirs = pathEntries(env, platform)
  if (platform !== 'win32') {
    const home = env.HOME ?? env.USERPROFILE ?? ''
    const fallbacks = [
      ...POSIX_FALLBACK_DIRS,
      ...(home ? [paths.join(home, '.juliaup', 'bin')] : []),
    ]
    for (const fallback of fallbacks) {
      if (fallback && !dirs.includes(fallback)) dirs.push(fallback)
    }
  }

  for (const dir of dirs) {
    for (const name of names) {
      const candidate = paths.join(dir, name)
      if (await pathExists(candidate)) return candidate
    }
  }

  return null
}
