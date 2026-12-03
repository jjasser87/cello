import { access, constants, readdir } from 'node:fs/promises'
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
  /**
   * Injected directory listing for macOS Applications / juliaup scans (tests).
   */
  listDir?: (dir: string) => Promise<string[]>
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

async function defaultListDir(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch {
    return []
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

function windowsProgramFilesRoots(env: NodeJS.ProcessEnv): string[] {
  const roots = new Set<string>()
  for (const key of ['ProgramFiles', 'ProgramFiles(x86)', 'PROGRAMFILES', 'PROGRAMFILES(X86)']) {
    const value = env[key]
    if (value) roots.add(value)
  }
  roots.add('C:\\Program Files')
  roots.add('C:\\Program Files (x86)')
  return [...roots]
}

/**
 * Extra dirs to probe when PATH is sparse (Electron GUI apps often omit
 * juliaup / Homebrew / user Local\\Programs shims).
 */
export function juliaFallbackDirs(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = {},
): string[] {
  const paths = pathApi(platform)
  if (platform === 'win32') {
    const home = env.USERPROFILE ?? env.HOME ?? ''
    const local = env.LOCALAPPDATA ?? (home ? paths.join(home, 'AppData', 'Local') : '')
    const dirs: string[] = []
    if (home) {
      // juliaup user shim (Windows desktop / Start Menu launches often miss PATH).
      dirs.push(paths.join(home, '.juliaup', 'bin'))
    }
    if (local) {
      dirs.push(paths.join(local, 'juliaup', 'bin'))
      dirs.push(paths.join(local, 'Programs', 'Julia', 'bin'))
    }
    return dirs
  }
  const home = env.HOME ?? env.USERPROFILE ?? ''
  const dirs = [...POSIX_FALLBACK_DIRS]
  if (home) {
    dirs.push(paths.join(home, '.juliaup', 'bin'))
    // Some juliaup layouts also expose shims under ~/.local/bin.
    dirs.push(paths.join(home, '.local', 'bin'))
  }
  return dirs
}

/**
 * Locate Windows Julia installs under Program Files / Local\\Programs
 * (Julia-1.x folders and juliaup-managed layouts). Prefer newer-looking names.
 */
export async function juliaWindowsInstallCandidates(
  options: {
    env?: NodeJS.ProcessEnv
    listDir?: (dir: string) => Promise<string[]>
  } = {},
): Promise<string[]> {
  const env = options.env ?? process.env
  const listDir = options.listDir ?? defaultListDir
  const paths = path.win32
  const home = env.USERPROFILE ?? env.HOME ?? ''
  const local = env.LOCALAPPDATA ?? (home ? paths.join(home, 'AppData', 'Local') : '')
  const scanRoots = [...windowsProgramFilesRoots(env)]
  if (local) scanRoots.push(paths.join(local, 'Programs'))

  const candidates: string[] = []
  for (const root of scanRoots) {
    const entries = await listDir(root)
    const apps = entries
      .filter((name) => /^Julia([-_ ]?\d|\b)/i.test(name) || /^Julia$/i.test(name))
      .sort()
      .reverse()
    for (const app of apps) {
      candidates.push(paths.join(root, app, 'bin', 'julia.exe'))
      candidates.push(paths.join(root, app, 'bin', 'julia'))
    }
  }
  return candidates
}

/**
 * Locate Julia.app bundle binaries under Applications (macOS).
 * Prefer newest-looking Julia-*.app names (lexical reverse works for 1.x).
 */
export async function juliaAppBundleCandidates(
  options: {
    env?: NodeJS.ProcessEnv
    listDir?: (dir: string) => Promise<string[]>
  } = {},
): Promise<string[]> {
  const env = options.env ?? process.env
  const listDir = options.listDir ?? defaultListDir
  const paths = path.posix
  const home = env.HOME ?? env.USERPROFILE ?? ''
  const roots = ['/Applications']
  if (home) roots.push(paths.join(home, 'Applications'))

  const candidates: string[] = []
  for (const root of roots) {
    const entries = await listDir(root)
    const apps = entries
      .filter((name) => /^Julia[- ].*\.app$/i.test(name) || /^Julia\.app$/i.test(name))
      .sort()
      .reverse()
    for (const app of apps) {
      candidates.push(
        paths.join(root, app, 'Contents', 'Resources', 'julia', 'bin', 'julia'),
      )
    }
  }
  return candidates
}

/**
 * Locate a Julia binary without spawning a shell.
 * Order: explicit `override` → `CELLO_JULIA` (unless honorEnv=false) → PATH
 * → well-known locations (juliaup, Homebrew, macOS .app bundles).
 * Never invokes bash/cmd/sh.
 */
export async function findJulia(options: FindJuliaOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const pathExists =
    options.pathExists ?? ((target: string) => defaultPathExists(target, platform))
  const listDir = options.listDir ?? defaultListDir
  const names = juliaBasenames(platform)
  const paths = pathApi(platform)

  const explicit =
    (typeof options.override === 'string' ? options.override.trim() : '') ||
    (options.honorEnv === false ? '' : String(env.CELLO_JULIA ?? '').trim())
  if (explicit) {
    return (await pathExists(explicit)) ? explicit : null
  }

  const dirs = pathEntries(env, platform)
  for (const fallback of juliaFallbackDirs(platform, env)) {
    if (fallback && !dirs.includes(fallback)) dirs.push(fallback)
  }

  for (const dir of dirs) {
    for (const name of names) {
      const candidate = paths.join(dir, name)
      if (await pathExists(candidate)) return candidate
    }
  }

  if (platform === 'darwin') {
    for (const candidate of await juliaAppBundleCandidates({ env, listDir })) {
      if (await pathExists(candidate)) return candidate
    }
  }

  if (platform === 'win32') {
    for (const candidate of await juliaWindowsInstallCandidates({ env, listDir })) {
      if (await pathExists(candidate)) return candidate
    }
  }

  return null
}
