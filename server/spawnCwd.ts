import { statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * Interpreters cannot chdir into an asar archive (a file). Packaged Electron
 * `app.getAppPath()` is that file; walk up to a real directory so spawn works.
 */
export function resolveSpawnCwd(root: string): string {
  const candidates = [root, path.dirname(root), os.tmpdir()]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (statSync(candidate).isDirectory()) return candidate
    } catch {
      /* try the next real directory */
    }
  }
  return os.tmpdir()
}
