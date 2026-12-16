/**
 * Package Library UX copy: private vs user/system libs, and install/load hints.
 *
 * R: installs go to Cello's private kernel lib (CRAN); loads search private first
 * then inherited user/site libs. Python/Julia use the Settings interpreter env
 * (no separate Cello private package tree).
 */

export type PackageLibraryLanguage = 'r' | 'python' | 'julia'

const HINT_MARK = 'Cello packages:'

/** Short Library-panel policy line (Environment section). */
export function libraryPolicyHint(language: PackageLibraryLanguage): string {
  switch (language) {
    case 'r':
      return (
        'Loads from the Cello private lib first, then your user/site libraries. ' +
        'Installs write only to the private lib via CRAN — not your RStudio library.'
      )
    case 'python':
      return (
        'Lists and installs against the Settings Python (venv when VIRTUAL_ENV is set). ' +
        'There is no separate Cello private package tree for Python.'
      )
    case 'julia':
      return (
        'Uses the default shared env (@), same as the Julia kernel. ' +
        'Pkg.add updates that env — not a project Project.toml under the cwd.'
      )
  }
}

/** One-line install destination for success/status messages. */
export function libraryInstallDestination(
  language: PackageLibraryLanguage,
  installTarget?: string | null,
): string {
  const target = installTarget?.trim()
  switch (language) {
    case 'r':
      return target
        ? `Cello private lib (${target}) via CRAN`
        : 'Cello private lib via CRAN'
    case 'python':
      return target
        ? `this Python interpreter (${target})`
        : 'this Python interpreter (venv/site-packages)'
    case 'julia':
      return target
        ? `default shared env @ (${target})`
        : 'default shared Julia env (@)'
  }
}

/** Environment note under Library summary (R inherits user libs). */
export function libraryEnvironmentNote(
  language: PackageLibraryLanguage,
  projectCwd?: string | null,
): string {
  if (language === 'r') {
    return (
      'Search path: Cello private lib → your user/site libraries. ' +
      'Palette installs never write into the user library.'
    )
  }
  if (language === 'python') {
    return projectCwd
      ? `Project cwd · ${projectCwd}`
      : 'Installs use this interpreter’s site-packages (or active venv).'
  }
  return projectCwd
    ? `Project.toml · ${projectCwd}`
    : 'Default depot · same as the Julia kernel (--project=).'
}

/** Detect missing-package / failed-load / failed-install style errors. */
export function isPackageLoadOrInstallError(message: string): boolean {
  const text = message.trim()
  if (!text) return false
  return (
    /there is no package called/i.test(text) ||
    /package or namespace load failed/i.test(text) ||
    /installation of package .+ had non-zero exit/i.test(text) ||
    /is not available \(for (R|r) version/i.test(text) ||
    /ModuleNotFoundError/i.test(text) ||
    /No module named/i.test(text) ||
    /ImportError:\s*cannot import name/i.test(text) ||
    /Package .+ not found/i.test(text) ||
    /not found in current path/i.test(text) ||
    /ArgumentError:\s*Package/i.test(text) ||
    /could not find a version that satisfies/i.test(text) ||
    /No matching distribution found/i.test(text) ||
    /ERROR: Could not find a version/i.test(text)
  )
}

function loadHint(language: PackageLibraryLanguage): string {
  switch (language) {
    case 'r':
      return (
        `${HINT_MARK} missing from the Cello private lib and your user/site libraries. ` +
        'Open Library… to install into the private lib (CRAN) — that does not change your RStudio library. ' +
        'Packages already in RStudio should load here unless the R path differs (Settings → R path).'
      )
    case 'python':
      return (
        `${HINT_MARK} not installed for this Settings Python. ` +
        'Open Library… (or pip install) for that interpreter/venv — Cello does not keep a separate private Python lib.'
      )
    case 'julia':
      return (
        `${HINT_MARK} not in the default shared env (@). ` +
        'Open Library… to Pkg.add there (same env as the Julia kernel).'
      )
  }
}

function installHint(language: PackageLibraryLanguage): string {
  switch (language) {
    case 'r':
      return (
        `${HINT_MARK} install targets the Cello private lib via CRAN, not your user/RStudio library. ` +
        'Check the package name and network; your existing user-lib packages remain readable for library().'
      )
    case 'python':
      return (
        `${HINT_MARK} pip install uses the Settings Python (venv when active). ` +
        'Confirm the package name / index and that Settings → Python path is the env you expect.'
      )
    case 'julia':
      return (
        `${HINT_MARK} Pkg.add uses the default shared env (@). ` +
        'Confirm the package name and registry access.'
      )
  }
}

function looksLikeInstallFailure(message: string): boolean {
  return (
    /install\.packages/i.test(message) ||
    /installation of package/i.test(message) ||
    /pip install/i.test(message) ||
    /Could not find a version/i.test(message) ||
    /No matching distribution/i.test(message) ||
    /Pkg\.add/i.test(message) ||
    /failed to (pre)?compile/i.test(message)
  )
}

/**
 * Append a one-shot private-vs-user (or interpreter) hint when the error looks
 * like a missing package or failed install. Idempotent if already annotated.
 */
export function annotatePackageError(
  language: PackageLibraryLanguage | string | null | undefined,
  message: string,
): string {
  const text = String(message ?? '').trim()
  if (!text) return text
  if (text.includes(HINT_MARK)) return text
  if (language !== 'r' && language !== 'python' && language !== 'julia') {
    return text
  }
  if (!isPackageLoadOrInstallError(text)) return text
  const hint = looksLikeInstallFailure(text)
    ? installHint(language)
    : loadHint(language)
  return `${text}\n\n${hint}`
}

export function formatInstallSuccessMessage(
  language: PackageLibraryLanguage,
  name: string,
  installTarget?: string | null,
): string {
  const dest = libraryInstallDestination(language, installTarget)
  if (language === 'r') {
    return `Installed ${name} into ${dest}. library("${name}") searches private lib first, then your user/site libs.`
  }
  if (language === 'python') {
    return `pip install ${name} succeeded for ${dest}.`
  }
  return `Pkg.add(${name}) succeeded in ${dest}.`
}

export function formatInstallFailureMessage(
  language: PackageLibraryLanguage,
  name: string,
  detail: string,
): string {
  const trimmed = detail.trim() || `Install of ${name} failed`
  return annotatePackageError(language, trimmed)
}
