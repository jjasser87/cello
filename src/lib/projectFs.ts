/**
 * Project filesystem bridge — Electron IPC when desktop; limited web fallback.
 */
import { getDesktopApi, type CelloDesktopApi } from './desktop'
import type { ProjectFile } from '../types'
import {
  createFolderManifest,
  isSidecarName,
  MANIFEST_NAME,
  sanitizeFolderName,
  stringifyFolderManifest,
} from './folderProject'

export { sanitizeFolderName }

export type DiskEntry = {
  name: string
  kind: 'file' | 'folder'
  /** Path relative to the project folder root (posix-ish `/`). */
  path: string
  children?: DiskEntry[]
}

export type OpenFolderResult =
  | { ok: true; root: string; manifestText: string | null; created: boolean }
  | { ok: false; error: string; cancelled?: boolean }

function desktop(): CelloDesktopApi | null {
  return getDesktopApi()
}

export function canOpenFolderNative(): boolean {
  return Boolean(desktop()?.openFolder)
}

function normalizeFolderPick(
  picked:
    | {
        ok: true
        root: string
        manifestText: string | null
        created: boolean
      }
    | { ok: false; error: string; cancelled?: boolean }
    | null
    | undefined,
  fallbackError: string,
): OpenFolderResult {
  if (!picked || !picked.ok) {
    if (picked && 'cancelled' in picked && picked.cancelled) {
      return { ok: false, error: 'Cancelled', cancelled: true }
    }
    return { ok: false, error: picked?.error ?? fallbackError }
  }
  return {
    ok: true,
    root: picked.root,
    manifestText: picked.manifestText ?? null,
    created: Boolean(picked.created),
  }
}

/** Native folder picker + ensure cello.json exists (creates stub when missing). */
export async function openProjectFolder(): Promise<OpenFolderResult> {
  const api = desktop()
  if (!api?.openFolder) {
    return openProjectFolderWeb()
  }
  return normalizeFolderPick(await api.openFolder(), 'Could not open folder')
}

/**
 * Reopen a known folder path (startup restore of lastProjectFolder).
 * Desktop only — web cannot rehydrate FS Access handles across sessions.
 */
export async function openProjectFolderAt(root: string): Promise<OpenFolderResult> {
  const trimmed = root.trim()
  if (!trimmed) {
    return { ok: false, error: 'Missing folder path' }
  }
  // Virtual web roots are not durable across reloads.
  if (trimmed.startsWith('web:')) {
    return { ok: false, error: 'Web folder handles cannot be restored across sessions' }
  }
  const api = desktop()
  if (!api?.openFolderPath) {
    return {
      ok: false,
      error: 'Restoring the last folder requires the Cello desktop app.',
    }
  }
  return normalizeFolderPick(
    await api.openFolderPath(trimmed),
    'Could not reopen folder',
  )
}

export type PickParentResult =
  | { ok: true; path: string }
  | { ok: false; error: string; cancelled?: boolean }

/** Web FS Access handles keyed by the display path returned from pickParentDirectory. */
const webParentHandles = new Map<string, FileSystemDirectoryHandle>()

/**
 * Ask the user to choose a parent directory (no project write).
 * Desktop: native folder dialog. Web: directory picker (stores handle for later create).
 */
export async function pickParentDirectory(): Promise<PickParentResult> {
  const api = desktop()
  if (api?.pickDirectory) {
    const picked = await api.pickDirectory()
    if (!picked || !picked.ok) {
      if (picked && 'cancelled' in picked && picked.cancelled) {
        return { ok: false, error: 'Cancelled', cancelled: true }
      }
      return { ok: false, error: picked?.error ?? 'Could not choose folder' }
    }
    return { ok: true, path: picked.path }
  }
  return pickParentDirectoryWeb()
}

async function pickParentDirectoryWeb(): Promise<PickParentResult> {
  const picked = await pickDirectoryViaFileSystemAccess()
  if (picked.ok === false) return picked
  const token = `web:${picked.handle.name || 'folder'}:${Math.random().toString(36).slice(2, 8)}`
  webParentHandles.set(token, picked.handle)
  // Prefer a readable label; real OS path is unavailable in the browser.
  return { ok: true, path: token }
}

/**
 * Create a new project folder under an already-chosen parent path.
 * Parent must come from pickParentDirectory — never invent a default location.
 */
export async function createProjectFolder(
  name: string,
  parent: string,
): Promise<OpenFolderResult> {
  const folderName = sanitizeFolderName(name)
  const parentPath = parent.trim()
  if (!parentPath) {
    return {
      ok: false,
      error: 'Choose a parent folder before creating the project.',
    }
  }
  const api = desktop()
  if (!api?.createProjectFolder) {
    return createProjectFolderWeb(folderName, parentPath)
  }
  return normalizeFolderPick(
    await api.createProjectFolder(folderName, parentPath),
    'Could not create project folder',
  )
}

async function openProjectFolderWeb(): Promise<OpenFolderResult> {
  const picked = await pickDirectoryViaFileSystemAccess()
  if (picked.ok === false) return picked
  return ensureManifestInDirectoryHandle(picked.handle, picked.handle.name || 'project')
}

async function createProjectFolderWeb(
  folderName: string,
  parentPath: string,
): Promise<OpenFolderResult> {
  const handle = webParentHandles.get(parentPath)
  if (!handle) {
    // No prior picker result — require an explicit location (no silent default).
    return {
      ok: false,
      error: 'Choose a parent folder before creating the project.',
    }
  }
  try {
    const child = await handle.getDirectoryHandle(folderName, { create: true })
    const result = await ensureManifestInDirectoryHandle(child, folderName)
    webParentHandles.delete(parentPath)
    return result
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

type DirectoryPickerResult =
  | { ok: true; handle: FileSystemDirectoryHandle }
  | { ok: false; error: string; cancelled?: boolean }

async function pickDirectoryViaFileSystemAccess(): Promise<DirectoryPickerResult> {
  const picker = (
    window as Window & {
      showDirectoryPicker?: (options?: {
        mode?: 'read' | 'readwrite'
      }) => Promise<FileSystemDirectoryHandle>
    }
  ).showDirectoryPicker
  if (typeof picker !== 'function') {
    return {
      ok: false,
      error:
        'Folder projects need the Cello desktop app, or a browser that supports directory picking (Chromium).',
    }
  }
  try {
    const handle = await picker({ mode: 'readwrite' })
    return { ok: true, handle }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/abort|cancel/i.test(message) || (err && typeof err === 'object' && 'name' in err && err.name === 'AbortError')) {
      return { ok: false, error: 'Cancelled', cancelled: true }
    }
    return { ok: false, error: message || 'Could not open folder' }
  }
}

async function ensureManifestInDirectoryHandle(
  handle: FileSystemDirectoryHandle,
  preferredName: string,
): Promise<OpenFolderResult> {
  // Web FS Access cannot expose a real OS path; use a virtual root keyed by folder name.
  // Persist/list still need the desktop shell — here we only bootstrap an in-app project
  // from cello.json when readable, or return WEB_IN_MEMORY when we cannot write.
  try {
    const existing = await handle.getFileHandle(MANIFEST_NAME)
    const file = await existing.getFile()
    const manifestText = await file.text()
    return {
      ok: true,
      root: `web:${handle.name || preferredName}`,
      manifestText,
      created: false,
    }
  } catch {
    /* missing — try create */
  }

  try {
    const fileHandle = await handle.getFileHandle(MANIFEST_NAME, { create: true })
    const writable = await fileHandle.createWritable()
    const name = preferredName.trim() || handle.name || 'project'
    const manifestText = stringifyFolderManifest(createFolderManifest(name, 'r'))
    await writable.write(manifestText)
    await writable.close()
    try {
      await handle.getDirectoryHandle('.cello', { create: true })
    } catch {
      /* sidecar optional on web bootstrap */
    }
    return {
      ok: true,
      root: `web:${handle.name || name}`,
      manifestText,
      created: true,
    }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export function canCreateProjectFolderNative(): boolean {
  return Boolean(desktop()?.createProjectFolder)
}

export async function listProjectFolder(
  root: string,
  options?: { showSidecar?: boolean; maxDepth?: number },
): Promise<{ ok: true; entries: DiskEntry[] } | { ok: false; error: string }> {
  const api = desktop()
  if (!api?.listFolder) {
    return { ok: false, error: 'Folder listing requires the desktop app.' }
  }
  const result = await api.listFolder(root, {
    showSidecar: options?.showSidecar ?? false,
    maxDepth: options?.maxDepth ?? 6,
  })
  if (!result?.ok) {
    return { ok: false, error: result?.error ?? 'List failed' }
  }
  return { ok: true, entries: result.entries ?? [] }
}

export async function writeProjectText(
  absolutePath: string,
  contents: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const api = desktop()
  if (!api?.writeTextFile) {
    return { ok: false, error: 'Writing project files requires the desktop app.' }
  }
  const result = await api.writeTextFile(absolutePath, contents)
  if (!result?.ok) return { ok: false, error: result?.error ?? 'Write failed' }
  return { ok: true }
}

export async function readProjectText(
  absolutePath: string,
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const api = desktop()
  if (!api?.readTextFile) {
    return { ok: false, error: 'Reading project files requires the desktop app.' }
  }
  const result = await api.readTextFile(absolutePath)
  if (!result?.ok) return { ok: false, error: result?.error ?? 'Read failed' }
  return { ok: true, text: result.text ?? '' }
}

export async function setKernelProjectCwd(
  cwd: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const api = desktop()
  if (api?.setProjectCwd) {
    const result = await api.setProjectCwd(cwd)
    if (!result?.ok) return { ok: false, error: result?.error ?? 'Could not set project cwd' }
    return { ok: true }
  }
  // Web / Vite host: POST to kernel API.
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    const token =
      (typeof window !== 'undefined' ? window.celloDesktop?.kernelToken : null) ??
      (typeof document !== 'undefined'
        ? document.querySelector('meta[name="cello-kernel-token"]')?.getAttribute('content')
        : null)
    if (typeof token === 'string' && token.trim()) {
      headers['X-Cello-Token'] = token.trim()
    }
    const res = await fetch('/api/kernel/cwd', {
      method: 'POST',
      headers,
      body: JSON.stringify({ cwd }),
    })
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      return { ok: false, error: body.error ?? `HTTP ${res.status}` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Convert a disk listing into the ProjectFile tree the Files panel already renders. */
export function diskEntriesToProjectFiles(
  folderName: string,
  entries: DiskEntry[],
  options?: { showSidecar?: boolean },
): ProjectFile[] {
  const showSidecar = options?.showSidecar ?? false
  const filtered = entries.filter((entry) => showSidecar || !isSidecarName(entry.name))

  const toNode = (entry: DiskEntry): ProjectFile => {
    if (entry.kind === 'folder') {
      return {
        id: `disk:${entry.path || entry.name}`,
        name: entry.name,
        kind: 'folder',
        children: (entry.children ?? [])
          .filter((child) => showSidecar || !isSidecarName(child.name))
          .map(toNode),
      }
    }
    return {
      id: `disk:${entry.path}`,
      name: entry.name,
      kind: 'file',
    }
  }

  return [
    {
      id: 'disk:',
      name: folderName,
      kind: 'folder',
      children: filtered.map(toNode),
    },
  ]
}

export function joinProjectPath(root: string, relative: string): string {
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/'
  const base = root.replace(/[/\\]+$/, '')
  const rel = relative.replace(/^[/\\]+/, '').replace(/\\/g, sep)
  return rel ? `${base}${sep}${rel}` : base
}

export function folderDisplayName(root: string): string {
  const cleaned = root.replace(/[/\\]+$/, '')
  const parts = cleaned.split(/[/\\]/).filter(Boolean)
  return parts[parts.length - 1] || MANIFEST_NAME
}
