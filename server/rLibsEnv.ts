/**
 * R library search-path env for Cello kernels and Library UX.
 *
 * CEL-55: inherit system / user libs while keeping a writable Cello private
 * lib first on the path for kernel deps (jsonlite) and palette installs.
 * Default CRAN mirror matches the host bootstrap install.
 */

/** Default CRAN mirror used by Cello installs (jsonlite bootstrap + Library). */
export const DEFAULT_CRAN_REPOS = 'https://cloud.r-project.org'

export type BuildRWorkerEnvOptions = {
  /** Writable Cello package lib (prepended via R_LIBS). */
  libDir: string
  bridgeFallbackDir?: string
}

/**
 * Env for Rscript worker / library probes.
 *
 * - `R_LIBS` prepends the Cello private lib (kernel deps + palette installs).
 * - Does **not** override `R_LIBS_USER` / `R_LIBS_SITE`, so packages from the
 *   user's normal R install (RStudio, system site libs) stay visible.
 */
export function buildRWorkerEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options: BuildRWorkerEnvOptions,
): NodeJS.ProcessEnv {
  const libDir = options.libDir
  const env: NodeJS.ProcessEnv = { ...baseEnv }

  const existing = typeof env.R_LIBS === 'string' ? env.R_LIBS.trim() : ''
  // Keep any inherited R_LIBS entries after the Cello lib (rare, but safe).
  env.R_LIBS = existing && existing !== libDir ? `${libDir}${pathDelim()}${existing}` : libDir

  // Intentionally leave R_LIBS_USER / R_LIBS_SITE alone so system libs inherit.
  // Older Cello builds forced R_LIBS_USER=libDir which hid RStudio packages.

  if (options.bridgeFallbackDir) {
    env.CELLO_BRIDGE_FALLBACK_DIR = options.bridgeFallbackDir
  }

  return env
}

function pathDelim(): string {
  return process.platform === 'win32' ? ';' : ':'
}
