/**
 * Multi-language package library helpers for Cello's Library palette UX.
 *
 * Uses short-lived interpreter processes (not the long-lived kernel workers)
 * so list/install never share stdin with an eval session. Interpreters and
 * env match the Settings-resolved paths / worker spawn policy:
 * - R: libPaths with Cello private lib prepended + inherited user/site libs;
 *   installs go to the private lib via default CRAN (cloud.r-project.org).
 * - Python: pip against the configured interpreter (venv when VIRTUAL_ENV set).
 * - Julia: Pkg in the default shared env (`@`), same LOAD_PATH as the worker.
 */
import { spawn } from 'node:child_process'
import { access, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { findJulia } from './findJulia.ts'
import { findPython } from './findPython.ts'
import { findRscript } from './findRscript.ts'
import { buildJuliaWorkerEnv } from './juliaKernelProcess.ts'
import {
  isProcessKernelLanguage,
  type ProcessKernelLanguage,
} from './kernelContract.ts'
import { buildRWorkerEnv, DEFAULT_CRAN_REPOS } from './rLibsEnv.ts'

export type LibraryPackage = {
  name: string
  version: string
  path?: string
}

export type LibraryContext = {
  /** Resolved interpreter path. */
  executablePath: string | null
  /** Human-readable env summary lines for the UI. */
  summary: string[]
  /** R: .libPaths(); Python: site-packages; Julia: depot / project. */
  paths: string[]
  /** Where install.packages / pip / Pkg.add will write. */
  installTarget: string | null
  /** R CRAN mirror (or Python index / Julia registry hint). */
  registry: string | null
  /** Active venv / Julia project / R user lib note. */
  environment: string | null
}

export type LibrarySnapshot = {
  language: ProcessKernelLanguage
  available: boolean
  message: string | null
  context: LibraryContext
  packages: LibraryPackage[]
}

export type LibraryInstallResult = {
  language: ProcessKernelLanguage
  ok: boolean
  message: string
  packages?: LibraryPackage[]
}

export type PackageLibraryOptions = {
  language: ProcessKernelLanguage
  /** Settings override for the interpreter (null = auto-discover). */
  override?: string | null
  /** Writable Cello R lib (kernel/r/.lib). Required for R. */
  rLibDir?: string
  /** Working directory for the short-lived process (app/repo root). */
  cwd?: string
  /** Optional project folder (shown in context; Julia still uses --project=). */
  projectCwd?: string | null
  env?: NodeJS.ProcessEnv
  /** Injected runner for tests. */
  runCommand?: typeof runCommand
}

const LIST_TIMEOUT_MS = 45_000
const INSTALL_TIMEOUT_MS = 5 * 60_000

export function isValidPackageSpec(
  language: ProcessKernelLanguage,
  raw: string,
): boolean {
  const name = raw.trim()
  if (!name || name.length > 180) return false
  // Reject shell / path injection regardless of language.
  if (/[;|&`$<>\\]|[\r\n]/.test(name)) return false
  if (language === 'r') {
    // CRAN-style: letters, digits, dots; must start with a letter.
    return /^[A-Za-z][A-Za-z0-9.]*$/.test(name)
  }
  if (language === 'python') {
    // pip requirement fragment: name, optional extras, optional ==version.
    return /^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?(\[[A-Za-z0-9,_-]+\])?(==[A-Za-z0-9_.+-]+)?$/.test(
      name,
    )
  }
  // Julia package names are identifiers (typically CamelCase).
  return /^[A-Za-z][A-Za-z0-9]*$/.test(name)
}

export async function runCommand(
  command: string,
  args: string[],
  options: {
    cwd?: string
    env?: NodeJS.ProcessEnv
    timeoutMs?: number
  } = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const timeoutMs = options.timeoutMs ?? LIST_TIMEOUT_MS
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill('SIGKILL')
      reject(new Error(`Command timed out after ${timeoutMs}ms`))
    }, timeoutMs)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
      if (stdout.length > 8_000_000) stdout = stdout.slice(-4_000_000)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
      if (stderr.length > 400_000) stderr = stderr.slice(-200_000)
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    })
  })
}

function emptyContext(executablePath: string | null = null): LibraryContext {
  return {
    executablePath,
    summary: [],
    paths: [],
    installTarget: null,
    registry: null,
    environment: null,
  }
}

function parseJsonPayload(stdout: string): Record<string, unknown> {
  const trimmed = stdout.trim()
  if (!trimmed) throw new Error('Empty library response')
  // Prefer the last JSON object line (interpreters may print warnings first).
  const lines = trimmed.split(/\r?\n/).filter((line) => line.trim())
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim() ?? ''
    if (!line.startsWith('{')) continue
    try {
      return JSON.parse(line) as Record<string, unknown>
    } catch {
      /* try earlier */
    }
  }
  return JSON.parse(trimmed) as Record<string, unknown>
}

function normalizePackages(raw: unknown): LibraryPackage[] {
  if (!Array.isArray(raw)) return []
  const out: LibraryPackage[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (!name) continue
    const version =
      typeof row.version === 'string' && row.version.trim()
        ? row.version.trim()
        : '?'
    const pkg: LibraryPackage = { name, version }
    if (typeof row.path === 'string' && row.path.trim()) {
      pkg.path = row.path.trim()
    }
    out.push(pkg)
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return out
}

async function resolveExecutable(
  language: ProcessKernelLanguage,
  override: string | null | undefined,
): Promise<string | null> {
  if (language === 'r') return findRscript({ override: override ?? null })
  if (language === 'python') return findPython({ override: override ?? null })
  return findJulia({ override: override ?? null })
}

async function ensureRLibDir(libDir: string): Promise<void> {
  await mkdir(libDir, { recursive: true })
  try {
    await access(libDir)
  } catch {
    throw new Error(`R library directory is not writable: ${libDir}`)
  }
}

/** Base-R JSON list (no jsonlite required). */
function buildRListScript(defaultRepos: string): string {
  return `
paths <- .libPaths()
ip <- tryCatch(installed.packages(lib.loc = paths), error = function(e) matrix(character(), 0, 3))
esc <- function(x) {
  x <- gsub("\\\\", "\\\\\\\\", as.character(x), fixed = TRUE)
  x <- gsub("\\"", "\\\\\\"", x, fixed = TRUE)
  x <- gsub("\\r", "\\\\r", x, fixed = TRUE)
  x <- gsub("\\n", "\\\\n", x, fixed = TRUE)
  x
}
parts <- character(0)
if (NROW(ip) > 0) {
  for (i in seq_len(nrow(ip))) {
    parts <- c(parts, sprintf(
      "{\\"name\\":\\"%s\\",\\"version\\":\\"%s\\",\\"path\\":\\"%s\\"}",
      esc(ip[i, "Package"]), esc(ip[i, "Version"]), esc(ip[i, "LibPath"])
    ))
  }
}
path_parts <- sprintf("\\"%s\\"", vapply(as.character(paths), esc, character(1)))
repos <- getOption("repos")
repos_chr <- if (is.null(repos)) ${JSON.stringify(defaultRepos)} else {
  hits <- as.character(repos)
  hits <- hits[nzchar(hits) & hits != "@CRAN@"]
  if (length(hits) == 0) ${JSON.stringify(defaultRepos)} else hits[[1]]
}
cat(sprintf(
  "{\\"packages\\":[%s],\\"libPaths\\":[%s],\\"repos\\":[\\"%s\\"],\\"version\\":\\"%s\\"}\\n",
  paste(parts, collapse = ","),
  paste(path_parts, collapse = ","),
  esc(repos_chr),
  esc(paste(R.version$major, R.version$minor, sep = "."))
))
`
}

function buildRInstallScript(pkg: string, libDir: string, repos: string): string {
  return `
lib <- ${JSON.stringify(libDir)}
dir.create(lib, recursive = TRUE, showWarnings = FALSE)
install.packages(
  ${JSON.stringify(pkg)},
  lib = lib,
  repos = ${JSON.stringify(repos)},
  quiet = TRUE
)
ok <- requireNamespace(${JSON.stringify(pkg)}, quietly = TRUE, lib.loc = lib)
cat(sprintf('{"ok":%s,"lib":%s}\\n', if (isTRUE(ok)) "true" else "false", deparse(lib)))
`
}

const PY_LIST_SCRIPT = `
import json, os, sys, site
try:
    from importlib import metadata as md
except ImportError:
    import importlib_metadata as md  # type: ignore

pkgs = []
for dist in md.distributions():
    name = dist.metadata["Name"] if dist.metadata else None
    if not name:
        continue
    locate = ""
    try:
        locate = str(dist.locate_file(""))
    except Exception:
        locate = ""
    pkgs.append({"name": name, "version": dist.version or "?", "path": locate})

site_paths = []
try:
    site_paths = list(site.getsitepackages())
except Exception:
    pass
usersite = None
try:
    usersite = site.getusersitepackages()
except Exception:
    pass

print(json.dumps({
    "packages": pkgs,
    "executable": sys.executable,
    "prefix": sys.prefix,
    "version": sys.version.split()[0],
    "venv": os.environ.get("VIRTUAL_ENV"),
    "sitePackages": site_paths,
    "userSite": usersite,
}))
`

/** Stdlib-only Julia JSON emitter for Pkg.status-style listing. */
const JL_LIST_SCRIPT = `
using Pkg
function jesc(s)
    t = replace(String(s), "\\\\" => "\\\\\\\\")
    t = replace(t, "\\"" => "\\\\\\"")
    t = replace(t, "\\n" => "\\\\n")
    t = replace(t, "\\r" => "\\\\r")
    return t
end
jstr(s) = "\\"" * jesc(string(s)) * "\\""
deps = Pkg.dependencies()
parts = String[]
for (_, info) in deps
    name = info.name
    ver = info.version === nothing ? "?" : string(info.version)
    src = info.source === nothing ? "" : string(info.source)
    piece = "{\\"name\\":" * jstr(name) * ",\\"version\\":" * jstr(ver)
    if !isempty(src)
        piece *= ",\\"path\\":" * jstr(src)
    end
    piece *= "}"
    push!(parts, piece)
end
ctx = Pkg.Types.Context()
proj = ctx.env.project_file === nothing ? "" : string(ctx.env.project_file)
print("{\\"packages\\":[")
print(join(parts, ","))
print("],\\"project\\":", jstr(proj))
print(",\\"depotPath\\":[", join([jstr(p) for p in DEPOT_PATH], ","), "]")
print(",\\"loadPath\\":[", join([jstr(p) for p in LOAD_PATH], ","), "]")
print(",\\"version\\":", jstr(string(VERSION)), "}")
println()
`

async function listR(options: PackageLibraryOptions): Promise<LibrarySnapshot> {
  const libDir = options.rLibDir
  if (!libDir) {
    return {
      language: 'r',
      available: false,
      message: 'R library path is not configured.',
      context: emptyContext(),
      packages: [],
    }
  }
  await ensureRLibDir(libDir)
  const executable = await resolveExecutable('r', options.override)
  if (!executable) {
    return {
      language: 'r',
      available: false,
      message: options.override
        ? `R path not found: ${options.override}. Check Settings → R path.`
        : 'R is not installed. Install R or set Settings → R path.',
      context: emptyContext(),
      packages: [],
    }
  }

  const run = options.runCommand ?? runCommand
  const env = buildRWorkerEnv(options.env ?? process.env, { libDir })
  const script = buildRListScript(DEFAULT_CRAN_REPOS)

  try {
    const result = await run(executable, ['--vanilla', '-e', script], {
      cwd: options.cwd,
      env,
      timeoutMs: LIST_TIMEOUT_MS,
    })
    if (result.code !== 0) {
      return {
        language: 'r',
        available: false,
        message: result.stderr.trim() || `Rscript exited (${result.code})`,
        context: {
          ...emptyContext(executable),
          installTarget: libDir,
          registry: DEFAULT_CRAN_REPOS,
          summary: [`R · ${executable}`, `Install lib · ${libDir}`],
          paths: [libDir],
        },
        packages: [],
      }
    }
    const payload = parseJsonPayload(result.stdout)
    const libPaths = Array.isArray(payload.libPaths)
      ? payload.libPaths.map(String)
      : [libDir]
    const repos = Array.isArray(payload.repos)
      ? payload.repos.map(String).filter(Boolean)
      : []
    const registry =
      repos.find((r) => /^https?:\/\//i.test(r)) ?? DEFAULT_CRAN_REPOS
    return {
      language: 'r',
      available: true,
      message: null,
      context: {
        executablePath: executable,
        summary: [
          `R ${typeof payload.version === 'string' ? payload.version : ''}`.trim(),
          `Rscript · ${executable}`,
          `Install → ${libDir}`,
          `CRAN · ${registry}`,
        ],
        paths: libPaths,
        installTarget: libDir,
        registry,
        environment: options.projectCwd
          ? `Project cwd · ${options.projectCwd}`
          : 'Inherits system / user library paths; Cello lib is first.',
      },
      packages: normalizePackages(payload.packages),
    }
  } catch (err) {
    return {
      language: 'r',
      available: false,
      message: err instanceof Error ? err.message : String(err),
      context: {
        ...emptyContext(executable),
        installTarget: libDir,
        registry: DEFAULT_CRAN_REPOS,
        summary: [`Rscript · ${executable}`],
        paths: [libDir],
      },
      packages: [],
    }
  }
}

async function listPython(options: PackageLibraryOptions): Promise<LibrarySnapshot> {
  const executable = await resolveExecutable('python', options.override)
  if (!executable) {
    return {
      language: 'python',
      available: false,
      message: options.override
        ? `Python path not found: ${options.override}. Check Settings → Python path.`
        : 'Python is not installed. Install Python 3 or set Settings → Python path.',
      context: emptyContext(),
      packages: [],
    }
  }
  const run = options.runCommand ?? runCommand
  const env = { ...(options.env ?? process.env) }
  try {
    const result = await run(executable, ['-c', PY_LIST_SCRIPT], {
      cwd: options.cwd,
      env,
      timeoutMs: LIST_TIMEOUT_MS,
    })
    if (result.code !== 0) {
      return {
        language: 'python',
        available: false,
        message: result.stderr.trim() || `Python exited (${result.code})`,
        context: emptyContext(executable),
        packages: [],
      }
    }
    const payload = parseJsonPayload(result.stdout)
    const sitePackages = Array.isArray(payload.sitePackages)
      ? payload.sitePackages.map(String)
      : []
    const venv =
      typeof payload.venv === 'string' && payload.venv.trim()
        ? payload.venv.trim()
        : typeof env.VIRTUAL_ENV === 'string' && env.VIRTUAL_ENV.trim()
          ? env.VIRTUAL_ENV.trim()
          : null
    const prefix = typeof payload.prefix === 'string' ? payload.prefix : null
    const installTarget = sitePackages[0] ?? prefix
    return {
      language: 'python',
      available: true,
      message: null,
      context: {
        executablePath: executable,
        summary: [
          `Python ${typeof payload.version === 'string' ? payload.version : ''}`.trim(),
          `Interpreter · ${executable}`,
          venv ? `venv · ${venv}` : `prefix · ${prefix ?? 'unknown'}`,
          'Install via pip (user/site of this interpreter)',
        ],
        paths: [
          ...sitePackages,
          ...(typeof payload.userSite === 'string' && payload.userSite
            ? [payload.userSite]
            : []),
        ],
        installTarget: installTarget ?? null,
        registry: 'https://pypi.org/simple',
        environment: venv
          ? `VIRTUAL_ENV · ${venv}`
          : options.projectCwd
            ? `Project cwd · ${options.projectCwd}`
            : 'System / interpreter site-packages',
      },
      packages: normalizePackages(payload.packages),
    }
  } catch (err) {
    return {
      language: 'python',
      available: false,
      message: err instanceof Error ? err.message : String(err),
      context: emptyContext(executable),
      packages: [],
    }
  }
}

async function listJulia(options: PackageLibraryOptions): Promise<LibrarySnapshot> {
  const executable = await resolveExecutable('julia', options.override)
  if (!executable) {
    return {
      language: 'julia',
      available: false,
      message: options.override
        ? `Julia path not found: ${options.override}. Check Settings → Julia path.`
        : 'Julia is not installed. Install Julia or set Settings → Julia path.',
      context: emptyContext(),
      packages: [],
    }
  }
  const run = options.runCommand ?? runCommand
  const env = buildJuliaWorkerEnv(options.env ?? process.env)
  try {
    const result = await run(
      executable,
      [
        '--project=',
        '--startup-file=no',
        '--history-file=no',
        '--color=no',
        '--quiet',
        '-e',
        JL_LIST_SCRIPT,
      ],
      {
        cwd: options.cwd,
        env,
        timeoutMs: LIST_TIMEOUT_MS,
      },
    )
    if (result.code !== 0) {
      return {
        language: 'julia',
        available: false,
        message: result.stderr.trim() || `Julia exited (${result.code})`,
        context: emptyContext(executable),
        packages: [],
      }
    }
    const payload = parseJsonPayload(result.stdout)
    const depotPath = Array.isArray(payload.depotPath)
      ? payload.depotPath.map(String)
      : []
    const loadPath = Array.isArray(payload.loadPath)
      ? payload.loadPath.map(String)
      : []
    const project =
      typeof payload.project === 'string' && payload.project.trim()
        ? payload.project.trim()
        : null
    return {
      language: 'julia',
      available: true,
      message: null,
      context: {
        executablePath: executable,
        summary: [
          `Julia ${typeof payload.version === 'string' ? payload.version : ''}`.trim(),
          `julia · ${executable}`,
          project ? `Project · ${project}` : 'Default shared env (@)',
          `LOAD_PATH · ${loadPath.join(process.platform === 'win32' ? ';' : ':') || '@:@stdlib'}`,
        ],
        paths: [...depotPath, ...loadPath],
        installTarget: depotPath[0] ? path.join(depotPath[0], 'packages') : null,
        registry: 'General (Pkg)',
        environment: project
          ? `Project.toml · ${project}`
          : 'Default depot · same as the Julia kernel (--project=)',
      },
      packages: normalizePackages(payload.packages),
    }
  } catch (err) {
    return {
      language: 'julia',
      available: false,
      message: err instanceof Error ? err.message : String(err),
      context: emptyContext(executable),
      packages: [],
    }
  }
}

export async function getLibrarySnapshot(
  options: PackageLibraryOptions,
): Promise<LibrarySnapshot> {
  if (!isProcessKernelLanguage(options.language)) {
    throw new Error(`Unsupported library language: ${String(options.language)}`)
  }
  if (options.language === 'r') return listR(options)
  if (options.language === 'python') return listPython(options)
  return listJulia(options)
}

export async function installLibraryPackage(
  options: PackageLibraryOptions & { name: string },
): Promise<LibraryInstallResult> {
  const language = options.language
  const name = options.name.trim()
  if (!isValidPackageSpec(language, name)) {
    return {
      language,
      ok: false,
      message: `Invalid ${language} package name: ${name}`,
    }
  }

  const executable = await resolveExecutable(language, options.override)
  if (!executable) {
    return {
      language,
      ok: false,
      message: `${language} interpreter not found. Check Settings → language paths.`,
    }
  }

  const run = options.runCommand ?? runCommand

  try {
    if (language === 'r') {
      const libDir = options.rLibDir
      if (!libDir) {
        return { language, ok: false, message: 'R library path is not configured.' }
      }
      await ensureRLibDir(libDir)
      const env = buildRWorkerEnv(options.env ?? process.env, { libDir })
      const result = await run(
        executable,
        ['--vanilla', '-e', buildRInstallScript(name, libDir, DEFAULT_CRAN_REPOS)],
        {
          cwd: options.cwd,
          env,
          timeoutMs: INSTALL_TIMEOUT_MS,
        },
      )
      if (result.code !== 0) {
        return {
          language,
          ok: false,
          message:
            result.stderr.trim() ||
            result.stdout.trim() ||
            `install.packages failed (${result.code})`,
        }
      }
      const snapshot = await getLibrarySnapshot(options)
      return {
        language,
        ok: true,
        message: `Installed ${name} into ${libDir} (CRAN ${DEFAULT_CRAN_REPOS})`,
        packages: snapshot.packages,
      }
    }

    if (language === 'python') {
      const result = await run(
        executable,
        ['-m', 'pip', 'install', '--disable-pip-version-check', name],
        {
          cwd: options.cwd,
          env: options.env ?? process.env,
          timeoutMs: INSTALL_TIMEOUT_MS,
        },
      )
      if (result.code !== 0) {
        return {
          language,
          ok: false,
          message:
            result.stderr.trim() ||
            result.stdout.trim() ||
            `pip install failed (${result.code})`,
        }
      }
      const snapshot = await getLibrarySnapshot(options)
      return {
        language,
        ok: true,
        message: `pip install ${name} succeeded`,
        packages: snapshot.packages,
      }
    }

    // Julia
    const env = buildJuliaWorkerEnv(options.env ?? process.env)
    const jlInstall = `
using Pkg
Pkg.add(${JSON.stringify(name)})
println("{\\"ok\\":true,\\"name\\":${JSON.stringify(name)}}")
`
    const result = await run(
      executable,
      [
        '--project=',
        '--startup-file=no',
        '--history-file=no',
        '--color=no',
        '--quiet',
        '-e',
        jlInstall,
      ],
      {
        cwd: options.cwd,
        env,
        timeoutMs: INSTALL_TIMEOUT_MS,
      },
    )
    if (result.code !== 0) {
      return {
        language,
        ok: false,
        message:
          result.stderr.trim() ||
          result.stdout.trim() ||
          `Pkg.add failed (${result.code})`,
      }
    }
    const snapshot = await getLibrarySnapshot(options)
    return {
      language,
      ok: true,
      message: `Pkg.add(${name}) succeeded`,
      packages: snapshot.packages,
    }
  } catch (err) {
    return {
      language,
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    }
  }
}
