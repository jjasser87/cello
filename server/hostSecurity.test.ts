import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  isPathInsideDir,
  isRealPathInsideDir,
  isSafeExternalUrl,
  resolveDistPath,
} from './hostSecurity.ts'

describe('hostSecurity', () => {
  it('allows only http/https in isSafeExternalUrl', () => {
    assert.equal(isSafeExternalUrl('https://github.com/jjasser87/cello'), true)
    assert.equal(isSafeExternalUrl('http://example.com/docs'), true)

    assert.equal(isSafeExternalUrl('file:///etc/passwd'), false)
    assert.equal(isSafeExternalUrl('smb://evil/share/run.exe'), false)
    assert.equal(isSafeExternalUrl('ms-msdt:/id PCWDiagnostic'), false)
    assert.equal(isSafeExternalUrl('javascript:alert(1)'), false)
    assert.equal(isSafeExternalUrl(''), false)
    assert.equal(isSafeExternalUrl(null), false)
  })

  it('prevents sibling-prefix bypass and handles Windows casing in isPathInsideDir', () => {
    assert.equal(isPathInsideDir('/app/dist', '/app/dist/index.html', 'linux'), true)
    assert.equal(isPathInsideDir('/app/dist', '/app/dist', 'linux'), true)
    assert.equal(isPathInsideDir('/app/dist', '/app/dist-secret/env.json', 'linux'), false)
    assert.equal(isPathInsideDir('/app/dist', '/app/secret.txt', 'linux'), false)

    assert.equal(
      isPathInsideDir('C:\\Users\\Alice\\Proj', 'c:\\users\\alice\\proj\\cello.json', 'win32'),
      true,
    )
    assert.equal(
      isPathInsideDir('C:\\Users\\Alice\\Proj', 'C:\\Users\\Alice\\Proj2\\cello.json', 'win32'),
      false,
    )
  })

  it('blocks symlink escapes on read and not-yet-created write targets', async (t) => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'cello-hostsec-'))
    const project = path.join(base, 'project')
    const outside = path.join(base, 'outside')
    await mkdir(project, { recursive: true })
    await mkdir(outside, { recursive: true })
    await writeFile(path.join(outside, 'secret.txt'), 'top-secret', 'utf8')
    await writeFile(path.join(project, 'cello.json'), '{}', 'utf8')

    try {
      try {
        await symlink(outside, path.join(project, 'escape-dir'), 'dir')
      } catch {
        t.skip('symlinks unavailable in this environment')
        return
      }

      assert.equal(
        await isRealPathInsideDir(project, path.join(project, 'cello.json')),
        true,
      )
      assert.equal(
        await isRealPathInsideDir(project, path.join(project, '.cello', 'history.json')),
        true,
      )
      assert.equal(
        await isRealPathInsideDir(project, path.join(project, 'escape-dir', 'secret.txt')),
        false,
      )
      assert.equal(
        await isRealPathInsideDir(project, path.join(project, 'escape-dir', 'new-file.txt')),
        false,
      )
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('safely resolves dist URLs and blocks traversal or bad percent-encoding', () => {
    const dist = path.resolve('/tmp/cello-dist-test')
    const root = resolveDistPath(dist, '/')
    assert.equal(root.ok, true)
    if (root.ok) assert.equal(root.filePath, path.join(dist, 'index.html'))

    const asset = resolveDistPath(dist, '/assets/app.js?v=1')
    assert.equal(asset.ok, true)
    if (asset.ok) assert.equal(asset.filePath, path.join(dist, 'assets', 'app.js'))

    const traversal = resolveDistPath(dist, '/../cello-dist-test-secret/leak.txt')
    assert.deepEqual(traversal, { ok: false, status: 403 })

    const badUri = resolveDistPath(dist, '/%E0%A4%A')
    assert.deepEqual(badUri, { ok: false, status: 400 })
  })
})
