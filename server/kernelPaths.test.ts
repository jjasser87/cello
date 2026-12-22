import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  resolveKernelPaths,
  resolvePythonKernelPaths,
  resolveJuliaKernelPaths,
  resolveSpawnCwd,
} from './rKernelHost.ts'
import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('resolveKernelPaths', () => {
  it('defaults to repo kernel/r paths', () => {
    const paths = resolveKernelPaths()
    assert.equal(paths.root, ROOT)
    assert.equal(paths.worker, path.join(ROOT, 'kernel', 'r', 'worker.R'))
    assert.equal(paths.libDir, path.join(ROOT, 'kernel', 'r', '.lib'))
  })

  it('accepts packaged-style overrides (resources worker + userData lib)', () => {
    const root = path.join(ROOT, 'packaged-app')
    const worker = path.join(ROOT, 'resources', 'kernel', 'r', 'worker.R')
    const libDir = path.join(ROOT, 'user-data', 'r-lib')
    const paths = resolveKernelPaths({ root, workerPath: worker, libDir })
    assert.equal(paths.root, root)
    assert.equal(paths.worker, worker)
    assert.equal(paths.libDir, libDir)
  })

  it('resolveSpawnCwd walks off a packaged asar file onto a real directory', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'cello-spawn-cwd-'))
    const asar = path.join(dir, 'app.asar')
    await writeFile(asar, 'not-a-directory')
    assert.equal(resolveSpawnCwd(dir), dir)
    assert.equal(resolveSpawnCwd(asar), dir)
  })
})

describe('resolvePythonKernelPaths (via host re-export)', () => {
  it('defaults to repo kernel/python worker', () => {
    const paths = resolvePythonKernelPaths()
    assert.equal(paths.worker, path.join(ROOT, 'kernel', 'python', 'worker.py'))
  })
})

describe('resolveJuliaKernelPaths (via host re-export)', () => {
  it('defaults to repo kernel/julia worker', () => {
    const paths = resolveJuliaKernelPaths()
    assert.equal(paths.worker, path.join(ROOT, 'kernel', 'julia', 'worker.jl'))
  })
})
