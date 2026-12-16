/**
 * Client helpers for the multi-language Library palette (R / Python / Julia).
 */
import type { KernelLanguage } from '../types.ts'
export {
  annotatePackageError,
  formatInstallFailureMessage,
  formatInstallSuccessMessage,
  isPackageLoadOrInstallError,
  libraryEnvironmentNote,
  libraryInstallDestination,
  libraryPolicyHint,
  type PackageLibraryLanguage,
} from '../../shared/packageLibraryMessaging.ts'

export type LibraryLanguage = 'r' | 'python' | 'julia'

export type LibraryPackage = {
  name: string
  version: string
  path?: string
}

export type LibraryContext = {
  executablePath: string | null
  summary: string[]
  paths: string[]
  installTarget: string | null
  registry: string | null
  environment: string | null
}

export type LibrarySnapshot = {
  language: LibraryLanguage
  available: boolean
  message: string | null
  context: LibraryContext
  packages: LibraryPackage[]
}

export type LibraryInstallResult = {
  language: LibraryLanguage
  ok: boolean
  message: string
  packages?: LibraryPackage[]
  error?: string
}

export function isLibraryLanguage(value: unknown): value is LibraryLanguage {
  return value === 'r' || value === 'python' || value === 'julia'
}

/** Map project / cell language to a Library tab (JS has no process packages). */
export function libraryLanguageFromKernel(language: KernelLanguage): LibraryLanguage {
  if (language === 'python' || language === 'julia') return language
  return 'r'
}

async function parseJson<T>(res: Response): Promise<T> {
  const raw = await res.text()
  let body: T & { error?: string; message?: string }
  try {
    body = (raw.trim() ? JSON.parse(raw) : {}) as T & { error?: string; message?: string }
  } catch {
    throw new Error(`Library API returned non-JSON (${res.status})`)
  }
  if (!res.ok) {
    throw new Error(body.error || body.message || `Library request failed (${res.status})`)
  }
  return body
}

export async function fetchLibrarySnapshot(
  language: LibraryLanguage,
): Promise<LibrarySnapshot> {
  const { kernelRequestHeaders } = await import('./kernelClient.ts')
  const res = await fetch(`/api/kernel/library?language=${encodeURIComponent(language)}`, {
    headers: kernelRequestHeaders(false),
  })
  return parseJson<LibrarySnapshot>(res)
}

export async function installLibraryPackage(
  language: LibraryLanguage,
  name: string,
): Promise<LibraryInstallResult> {
  const { kernelRequestHeaders } = await import('./kernelClient.ts')
  const res = await fetch('/api/kernel/library/install', {
    method: 'POST',
    headers: kernelRequestHeaders(true),
    body: JSON.stringify({ language, name }),
  })
  const raw = await res.text()
  let body: LibraryInstallResult
  try {
    body = (raw.trim() ? JSON.parse(raw) : {}) as LibraryInstallResult
  } catch {
    throw new Error(`Library install returned non-JSON (${res.status})`)
  }
  if (!res.ok && body.ok !== false) {
    return {
      language,
      ok: false,
      message: body.error || body.message || `Install failed (${res.status})`,
    }
  }
  return body
}
