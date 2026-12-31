import { access, constants, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

export type FindRscriptOptions = {
  /** Override PATH / Path env vars. Defaults to process.env. */
  env?: NodeJS.ProcessEnv
  /** Override platform. Defaults to process.platform. */
  platform?: NodeJS.Platform
  /**
   * Explicit path to an Rscript binary. When set (non-empty) and the file
   * exists, it wins. A missing override is ignored so auto-discovery can run.
   */
  override?: string | null
  /**
   * When true (default), honor `CELLO_RSCRIPT` from `env` if `override` is empty
   * or missing. A missing env path is ignored the same way as a missing override.
   */
  honorEnv?: boolean
  /**
   * Injected existence check for tests. Defaults to a real file that is
   * executable on POSIX.
   */
  pathExists?: (target: string) => Promise<boolean>
  /**
   * Injected directory listing for install-location scans (tests).
   */
  listDir?: (dir: string) => Promise<string[]>
}

const POSIX_FALLBACK_DIRS = [
  '/usr/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/opt/local/bin',
]

const DARWIN_RSCRIPT_FILES = [
  '/Library/Frameworks/R.framework/Resources/bin/Rscript',
  '/Library/Frameworks/R.framework/Versions/Current/Resources/bin/Rscript',
]

function rscriptBasenames(platform: NodeJS.Platform): string[] {
  if (platform === 'win32') {
    return ['Rscript.exe', 'Rscript.cmd', 'Rscript.bat', 'Rscript']
  }
  return ['Rscript']
}

async function defaultPathExists(target: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(target)
    if (!info.isFile()) return false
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

function windowsProgramFilesRoots(env: NodeJS.ProcessEnv): string[] {
  const roots = new Set<string>()
  for (const key of [
    'ProgramFiles',
    'ProgramFiles(x86)',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'ProgramW6432',
    'PROGRAMW6432',
  ]) {
    const value = env[key]
    if (value) roots.add(value)
  }
  // Sensible defaults when env is sparse (e.g. unit tests / odd shells).
  roots.add('C:\\Program Files')
  roots.add('C:\\Program Files (x86)')
  const localAppData = env.LOCALAPPDATA ?? env.LocalAppData
  if (localAppData) roots.add(localAppData)
  return [...roots]
}

function windowsRInstallRoots(env: NodeJS.ProcessEnv): string[] {
  const paths = path.win32
  const roots: string[] = []
  for (const root of windowsProgramFilesRoots(env)) {
    roots.push(paths.join(root, 'R'))
    // Per-user installs: %LOCALAPPDATA%\Programs\R\R-*\...
    roots.push(paths.join(root, 'Programs', 'R'))
  }
  return roots
}

function pathApi(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

/** Numeric R version key so R-4.10.0 sorts above R-4.5.2. */
export function rVersionSortKey(name: string): number[] {
  const match = name.match(/(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  if (!match) return [0, 0, 0]
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)]
}

function compareRVersionDesc(a: string, b: string): number {
  const left = rVersionSortKey(a)
  const right = rVersionSortKey(b)
  for (let i = 0; i < 3; i++) {
    if (left[i] !== right[i]) return right[i] - left[i]
  }
  return b.localeCompare(a)
}

async function firstExisting(
  candidates: string[],
  pathExists: (target: string) => Promise<boolean>,
): Promise<string | null> {
  for (const candidate of candidates) {
    if (candidate && (await pathExists(candidate))) return candidate
  }
  return null
}

async function scanNamedBins(
  dirs: string[],
  names: string[],
  paths: typeof path.posix | typeof path.win32,
  pathExists: (target: string) => Promise<boolean>,
): Promise<string | null> {
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = paths.join(dir, name)
      if (await pathExists(candidate)) return candidate
    }
  }
  return null
}

async function scanWindowsInstalls(
  env: NodeJS.ProcessEnv,
  names: string[],
  pathExists: (target: string) => Promise<boolean>,
  listDir: (dir: string) => Promise<string[]>,
): Promise<string | null> {
  const paths = path.win32
  for (const rRoot of windowsRInstallRoots(env)) {
    const versions = await listDir(rRoot)
    const ordered = [...versions].sort(compareRVersionDesc)
    for (const version of ordered) {
      for (const binRel of ['bin', paths.join('bin', 'x64'), paths.join('bin', 'i386')]) {
        for (const name of names) {
          const candidate = paths.join(rRoot, version, binRel, name)
          if (await pathExists(candidate)) return candidate
        }
      }
    }
  }
  return null
}

async function scanDarwinFrameworks(
  names: string[],
  pathExists: (target: string) => Promise<boolean>,
  listDir: (dir: string) => Promise<string[]>,
): Promise<string | null> {
  const direct = await firstExisting(DARWIN_RSCRIPT_FILES, pathExists)
  if (direct) return direct

  const versionsRoot = '/Library/Frameworks/R.framework/Versions'
  const versions = (await listDir(versionsRoot)).filter((name) => name !== 'Current')
  const ordered = [...versions].sort(compareRVersionDesc)
  for (const version of ordered) {
    for (const name of names) {
      const candidate = path.posix.join(
        versionsRoot,
        version,
        'Resources',
        'bin',
        name,
      )
      if (await pathExists(candidate)) return candidate
    }
  }
  return null
}

function rHomeCandidates(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  names: string[],
): string[] {
  const home = String(env.R_HOME ?? '').trim()
  if (!home) return []
  const paths = pathApi(platform)
  const dirs =
    platform === 'win32'
      ? [paths.join(home, 'bin'), paths.join(home, 'bin', 'x64'), home]
      : [paths.join(home, 'bin'), home]
  const candidates: string[] = []
  for (const dir of dirs) {
    for (const name of names) candidates.push(paths.join(dir, name))
  }
  return candidates
}

/**
 * Locate an Rscript binary without spawning a shell.
 * Order: usable Settings `override` → usable `CELLO_RSCRIPT` → PATH →
 * well-known install locations (Homebrew / CRAN framework on macOS,
 * Program Files and per-user R on Windows). Missing override / env paths
 * are skipped rather than kept. Never invokes bash/cmd/sh.
 */
export async function findRscript(options: FindRscriptOptions = {}): Promise<string | null> {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const pathExists =
    options.pathExists ?? ((target: string) => defaultPathExists(target, platform))
  const listDir = options.listDir ?? defaultListDir
  const names = rscriptBasenames(platform)
  const paths = pathApi(platform)

  const override = typeof options.override === 'string' ? options.override.trim() : ''
  if (override && (await pathExists(override))) return override

  if (options.honorEnv !== false) {
    const fromEnv = String(env.CELLO_RSCRIPT ?? '').trim()
    if (fromEnv && (await pathExists(fromEnv))) return fromEnv
  }

  const dirs = pathEntries(env, platform)
  if (platform !== 'win32') {
    for (const fallback of POSIX_FALLBACK_DIRS) {
      if (!dirs.includes(fallback)) dirs.push(fallback)
    }
  }

  const fromPath = await scanNamedBins(dirs, names, paths, pathExists)
  if (fromPath) return fromPath

  const fromHome = await firstExisting(rHomeCandidates(env, platform, names), pathExists)
  if (fromHome) return fromHome

  if (platform === 'darwin') {
    const fromFramework = await scanDarwinFrameworks(names, pathExists, listDir)
    if (fromFramework) return fromFramework
  }

  if (platform === 'win32') {
    return scanWindowsInstalls(env, names, pathExists, listDir)
  }

  return null
}
