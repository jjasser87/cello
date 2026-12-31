import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import type { DiskEntry } from './aiProjectFiles.ts'
import {
  listAgentProjectFiles,
  NO_PROJECT_FILES_MESSAGE,
  readAgentProjectFile,
  resolveProjectRelativePath,
  writeAgentProjectFile,
  type AiProjectFs,
} from './aiProjectFiles.ts'
import { executeAiFileTool } from './aiFileTools.ts'

const dirs: string[] = []

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

async function makeProject(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-files-'))
  dirs.push(root)
  await writeFile(
    path.join(root, 'cello.json'),
    `${JSON.stringify({ format: 'cello-project', version: 2, cells: [] }, null, 2)}\n`,
    'utf8',
  )
  await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
  await mkdir(path.join(root, '.cello'), { recursive: true })
  await writeFile(path.join(root, '.cello', 'ui.json'), '{}\n', 'utf8')
  return root
}

function nodeFs(): AiProjectFs {
  return {
    async list(root) {
      const entries = await listDisk(root, '')
      return { ok: true, entries }
    },
    async read(absolutePath) {
      try {
        const text = await readFile(absolutePath, 'utf8')
        return { ok: true, text }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    async write(absolutePath, contents) {
      try {
        await mkdir(path.dirname(absolutePath), { recursive: true })
        await writeFile(absolutePath, contents, 'utf8')
        return { ok: true }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
  }
}

async function listDisk(absRoot: string, rel: string): Promise<DiskEntry[]> {
  const { readdir, stat } = await import('node:fs/promises')
  const abs = rel ? path.join(absRoot, rel) : absRoot
  const names = await readdir(abs)
  const out: DiskEntry[] = []
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    const childRel = rel ? `${rel}/${name}` : name
    const info = await stat(path.join(absRoot, childRel))
    if (info.isDirectory()) {
      out.push({
        name,
        kind: 'folder',
        path: childRel,
        children: await listDisk(absRoot, childRel),
      })
    } else if (info.isFile()) {
      out.push({ name, kind: 'file', path: childRel })
    }
  }
  return out
}

describe('Agent project file access', () => {
  it('rejects parent-directory and absolute paths', () => {
    assert.equal(resolveProjectRelativePath('../secret.txt'), null)
    assert.equal(resolveProjectRelativePath('/etc/passwd'), null)
    assert.equal(resolveProjectRelativePath('C:\\\\Windows\\\\notepad.exe'), null)
    assert.equal(resolveProjectRelativePath('analysis.R'), 'analysis.R')
    assert.equal(resolveProjectRelativePath('.cello/ui.json'), '.cello/ui.json')
  })

  it('refuses list/read/write when no folder is open', async () => {
    const ctx = { projectRoot: null, filesSource: 'virtual' as const }
    const fs = nodeFs()
    const listed = await listAgentProjectFiles(ctx, fs)
    const read = await readAgentProjectFile(ctx, 'cello.json', fs)
    const wrote = await writeAgentProjectFile(ctx, 'analysis.R', 'x <- 2\n', fs)
    assert.equal(listed.ok, false)
    assert.equal(read.ok, false)
    assert.equal(wrote.ok, false)
    if (!listed.ok) assert.equal(listed.error, NO_PROJECT_FILES_MESSAGE)
    if (!wrote.ok) assert.equal(wrote.error, NO_PROJECT_FILES_MESSAGE)
  })

  it('does not invent files outside a project when a write tool is called', async () => {
    const root = await makeProject()
    const outside = path.join(path.dirname(root), 'cello-ai-outside.txt')
    const result = await executeAiFileTool(
      {
        id: 'call_1',
        name: 'write_project_file',
        arguments: JSON.stringify({ path: '../cello-ai-outside.txt', contents: 'nope' }),
      },
      { projectRoot: root, filesSource: 'disk' },
      nodeFs(),
    )
    assert.equal(result.ok, false)
    await assert.rejects(() => readFile(outside, 'utf8'))
  })

  it('reads and writes real files inside an open project folder', async () => {
    const root = await makeProject()
    const ctx = { projectRoot: root, filesSource: 'disk' as const }
    const fs = nodeFs()

    const listed = await listAgentProjectFiles(ctx, fs)
    assert.equal(listed.ok, true)
    if (listed.ok) {
      assert.match(listed.output, /cello\.json/)
      assert.match(listed.output, /analysis\.R/)
      assert.match(listed.output, /\.cello/)
    }

    const read = await readAgentProjectFile(ctx, 'analysis.R', fs)
    assert.equal(read.ok, true)
    if (read.ok) assert.equal(read.output, 'x <- 1\n')

    const wrote = await writeAgentProjectFile(ctx, 'analysis.R', 'x <- 99\n', fs)
    assert.equal(wrote.ok, true)
    if (wrote.ok) assert.equal(wrote.wrote, 'analysis.R')
    assert.equal(await readFile(path.join(root, 'analysis.R'), 'utf8'), 'x <- 99\n')
  })

  it('refuses invented extra files and keeps the open project unchanged', async () => {
    const root = await makeProject()
    const ctx = { projectRoot: root, filesSource: 'disk' as const }
    const fs = nodeFs()
    const beforeManifest = await readFile(path.join(root, 'cello.json'), 'utf8')
    const explanation = await writeAgentProjectFile(
      ctx,
      't_test_explanation.md',
      '# T-test Explanation\n\nA T-test compares two groups.\n',
      fs,
    )
    const source = await writeAgentProjectFile(
      ctx,
      't_test_explanation.R',
      '# T-test Explanation\n\n## Purpose\nThis script explains the T-test.\n',
      fs,
    )
    assert.equal(explanation.ok, false)
    assert.equal(source.ok, false)
    if (!explanation.ok) assert.match(explanation.error, /invent extra files/)
    if (!source.ok) assert.match(source.error, /invent extra files|task code/)
    await assert.rejects(() => readFile(path.join(root, 't_test_explanation.md'), 'utf8'))
    await assert.rejects(() => readFile(path.join(root, 't_test_explanation.R'), 'utf8'))
    assert.equal(await readFile(path.join(root, 'cello.json'), 'utf8'), beforeManifest)
  })
})
