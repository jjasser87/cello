#!/usr/bin/env node
/**
 * Build macOS desktop artifacts via electron-builder (dmg + zip).
 *
 * electron-builder rewrites package.json while packaging (extraMetadata).
 * Snapshot + restore package.json so a failed/partial run cannot leave a
 * dirty main field behind (same pattern as dist-win.mjs).
 *
 * Must run on macOS for native signing/notarization paths; the opaque
 * full-tile icon.icns is embedded into the .app from build/icon.icns
 * (electron-builder.yml mac.icon). Regenerate that asset with
 * `python3 scripts/make-mac-icon.py` after changing build/icon.png.
 *
 * Usage: node scripts/dist-mac.mjs [extra electron-builder args…]
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkgPath = path.join(root, 'package.json')
const snapshot = fs.readFileSync(pkgPath)

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY ?? 'false',
    },
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

let status = 1
try {
  status = run('npm', ['run', 'desktop:dist:prepare'])
  if (status !== 0) process.exit(status)

  const extra = process.argv.slice(2)
  const builderArgs = ['electron-builder', '--mac', ...extra]
  status = run('npx', builderArgs)
} finally {
  fs.writeFileSync(pkgPath, snapshot)
  if (fs.readFileSync(pkgPath).equals(snapshot) === false) {
    console.error('[dist-mac] failed to restore package.json')
    process.exit(1)
  }
}

process.exit(status)
