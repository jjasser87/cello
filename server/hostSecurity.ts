import { realpath } from 'node:fs/promises'
import path from 'node:path'

/**
 * Only allow web links (`http:` / `https:`) to open via `shell.openExternal`.
 * Blocks `file:`, `smb:`, `ms-msdt:`, `javascript:`, etc. from untrusted docs.
 */
export function isSafeExternalUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  return parsed.protocol === 'https:' || parsed.protocol === 'http:'
}

/**
 * Lexical containment check with trailing-separator boundary and Windows
 * case-insensitivity. Always pair with `isRealPathInsideDir` for disk IPC
 * so symlinks cannot escape `root`.
 */
export function isPathInsideDir(
  root: string,
  target: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  const resolvedRoot =
    platform === process.platform ? path.resolve(root) : pathMod.resolve(root)
  const resolvedTarget =
    platform === process.platform ? path.resolve(target) : pathMod.resolve(target)
  const sep = platform === 'win32' ? '\\' : '/'
  const normRoot =
    platform === 'win32' ? resolvedRoot.toLowerCase() : resolvedRoot
  const normTarget =
    platform === 'win32' ? resolvedTarget.toLowerCase() : resolvedTarget
  const rootWithSep = normRoot.endsWith(sep) ? normRoot : `${normRoot}${sep}`
  return normTarget === normRoot || normTarget.startsWith(rootWithSep)
}

/**
 * Resolve `target` through symlinks by resolving the deepest existing ancestor
 * and re-attaching any not-yet-created suffix (e.g. for `write-text`).
 */
async function resolveExistingRealPath(target: string): Promise<string> {
  const resolved = path.resolve(target)
  const suffix: string[] = []
  let cursor = resolved

  for (;;) {
    try {
      const real = await realpath(cursor)
      return suffix.length > 0 ? path.join(real, ...suffix.reverse()) : real
    } catch {
      const parent = path.dirname(cursor)
      if (parent === cursor) {
        return resolved
      }
      suffix.push(path.basename(cursor))
      cursor = parent
    }
  }
}

/**
 * Symlink-aware containment check for Electron filesystem IPC.
 * Resolves `root` and `target` (or nearest existing ancestor) via `realpath`.
 */
export async function isRealPathInsideDir(
  root: string,
  target: string,
): Promise<boolean> {
  if (!root || !target) return false
  if (!isPathInsideDir(root, target)) return false
  try {
    const realRoot = await realpath(path.resolve(root))
    const realTarget = await resolveExistingRealPath(target)
    return isPathInsideDir(realRoot, realTarget)
  } catch {
    return false
  }
}

/**
 * Resolve a request URL path safely inside `distRoot`.
 * Returns 400 on malformed percent-encoding and 403 on traversal / prefix escape.
 */
export function resolveDistPath(
  distRoot: string,
  rawUrl: string | undefined,
): { ok: true; filePath: string } | { ok: false; status: 400 | 403 } {
  const pathname = (rawUrl ?? '/').split('?')[0] || '/'
  let rel: string
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    return { ok: false, status: 400 }
  }
  if (rel.includes('\0')) {
    return { ok: false, status: 400 }
  }
  if (rel === '/') rel = '/index.html'
  const resolvedDist = path.resolve(distRoot)
  // Strip leading slashes so path.resolve treats `rel` as relative to distRoot.
  const stripped = rel.replace(/^[/\\]+/, '')
  const filePath = path.resolve(resolvedDist, stripped)
  if (!isPathInsideDir(resolvedDist, filePath)) {
    return { ok: false, status: 403 }
  }
  return { ok: true, filePath }
}
