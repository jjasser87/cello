import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import type { DiskEntry } from './aiProjectFiles.ts'
import type { AiProjectFs } from './aiProjectFiles.ts'
import { applyProjectStructure, emptyManifestText } from './aiProjectStructure.ts'
import { parseFolderManifest } from './folderProject.ts'
import { executeAiFileTool } from './aiFileTools.ts'

const dirs: string[] = []

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

function nodeFs(): AiProjectFs {
  return {
    async list() {
      return { ok: true, entries: [] as DiskEntry[] }
    },
    async read(absolutePath) {
      try {
        return { ok: true, text: await readFile(absolutePath, 'utf8') }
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

async function makeProject(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-structure-'))
  dirs.push(root)
  await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
  await mkdir(path.join(root, '.cello'), { recursive: true })
  await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')
  return root
}

function cellExplain(name: string, objects: string, expected: string): string {
  return [
    '## Purpose',
    '',
    `${name} prepares ${objects}.`,
    '',
    '## Inputs',
    '',
    `${name} reads ${objects}.`,
    '',
    '## Outputs',
    '',
    `${objects}.`,
    '',
    '## Expected output',
    '',
    expected,
    '',
    '## Dependencies',
    '',
    `Run the cells that create ${objects} before ${name}.`,
    '',
    '## Reasoning',
    '',
    `${name} does this one task so the result can be checked.`,
    '',
    '## Assumptions',
    '',
    `${objects} exist and match the analysis.`,
    '',
    '## Checks',
    '',
    `Run ${name} and inspect ${objects}.`,
    '',
    '### Enforced in code',
    `- ${name} finishes and ${objects} exist.`,
    '',
    '### For you to verify by eye',
    `- Compare Console or Plot output with the expected result for ${objects}.`,
    '',
    '## Caveats',
    '',
    `${name} can still be wrong if ${objects} are not the intended data.`,
    '',
  ].join('\n')
}

const GENERIC_CELLS = [
  {
    name: 'Libraries',
    code: 'library(stats)',
    explanation: cellExplain('Libraries', 'stats', 'The stats package is attached for later tests.'),
  },
  {
    name: 'Create data',
    code: 'set.seed(1)\ncontrol <- rnorm(20)\ntreatment <- rnorm(20, mean = 0.4)',
    explanation: cellExplain(
      'Create data',
      'control and treatment',
      'control and treatment each have 20 values, and treatment is shifted by about 0.4.',
    ),
  },
  {
    name: 'Plot',
    code: 'boxplot(control, treatment)',
    explanation: cellExplain(
      'Plot',
      'control and treatment',
      'A boxplot shows control beside treatment.',
    ),
  },
  {
    name: 'Compare groups',
    code: 't.test(control, treatment)',
    explanation: cellExplain(
      'Compare groups',
      'control and treatment',
      'The T-test prints a p-value comparing control and treatment.',
    ),
  },
]

describe('apply_project_structure', () => {
  it('refuses to write structure when no folder is open', async () => {
    const result = await applyProjectStructure(
      { projectRoot: null, filesSource: 'virtual' },
      { cells: GENERIC_CELLS },
      nodeFs(),
    )
    assert.equal(result.ok, false)
  })

  it('creates generic multi-cell structure, markdown, sources, and flow', async () => {
    const root = await makeProject()
    const result = await applyProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      { mode: 'replace', language: 'r', cells: GENERIC_CELLS },
      nodeFs(),
    )
    assert.equal(result.ok, true)
    if (result.ok) {
      assert.ok(result.wroteFiles?.includes('cello.json'))
      assert.ok(result.wroteFiles?.includes('analysis.R'))
      assert.ok(result.wroteFiles?.includes('.cello/ui.json'))
    }

    const manifest = parseFolderManifest(await readFile(path.join(root, 'cello.json'), 'utf8'))
    assert.equal(manifest.ok, true)
    if (!manifest.ok) return
    const names = manifest.project.cells.filter((cell) => cell.kind !== 'group').map((cell) => cell.name)
    assert.deepEqual(names, ['Libraries', 'Create data', 'Plot', 'Compare groups'])
    for (const cell of manifest.project.cells) {
      if (cell.kind === 'group') continue
      assert.match(cell.explanation ?? '', /## Purpose/)
      assert.match(cell.explanation ?? '', /## Checks/)
      assert.match(cell.explanation ?? '', /## Caveats/)
      assert.match(cell.explanation ?? '', /Run |verify by eye/)
      assert.equal(
        (cell.explanation ?? '').includes('See earlier cells and the data this step reads.'),
        false,
      )
      assert.match(cell.explanation ?? '', /Expected output/)
    }

    const script = await readFile(path.join(root, 'analysis.R'), 'utf8')
    assert.match(script, /# %% Libraries/)
    assert.match(script, /# %% Create data/)
    assert.match(script, /# %% Plot/)
    assert.match(script, /# %% Compare groups/)
    assert.match(script, /boxplot/)

    const ui = JSON.parse(await readFile(path.join(root, '.cello', 'ui.json'), 'utf8')) as {
      flowMermaid?: string
    }
    assert.equal(typeof ui.flowMermaid, 'string')
    assert.match(ui.flowMermaid ?? '', /Libraries/)
    assert.match(ui.flowMermaid ?? '', /Compare groups/)
  })

  it('updates an existing cell by name without dropping the others', async () => {
    const root = await makeProject()
    const fs = nodeFs()
    const ctx = { projectRoot: root, filesSource: 'disk' as const }
    await applyProjectStructure(ctx, { mode: 'replace', cells: GENERIC_CELLS }, fs)
    const updated = await applyProjectStructure(
      ctx,
      {
        mode: 'update',
        cells: [
          {
            name: 'Plot',
            code: 'hist(control)',
            explanation: cellExplain(
              'Plot',
              'control',
              'A histogram of control shows about 20 values.',
            ),
          },
        ],
      },
      fs,
    )
    assert.equal(updated.ok, true)
    const manifest = parseFolderManifest(await readFile(path.join(root, 'cello.json'), 'utf8'))
    assert.equal(manifest.ok, true)
    if (!manifest.ok) return
    const names = manifest.project.cells.filter((cell) => cell.kind !== 'group').map((cell) => cell.name)
    assert.ok(names.includes('Libraries'))
    assert.ok(names.includes('Plot'))
    const plot = manifest.project.cells.find((cell) => cell.name === 'Plot')
    assert.equal(plot?.code, 'hist(control)')
    const script = await readFile(path.join(root, 'analysis.R'), 'utf8')
    assert.match(script, /hist\(control\)/)
  })

  it('refuses apply when Explain is only Purpose and Checks', async () => {
    const root = await makeProject()
    const result = await applyProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      {
        mode: 'replace',
        language: 'r',
        cells: [
          {
            name: 'Setup',
            code: 'group1 <- rnorm(30)',
            explanation: '## Purpose\n\nMake group1.\n\n## Checks\n\nRun this cell.\n',
          },
        ],
      },
      nodeFs(),
    )
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error ?? '', /cell-specific Explain markdown/)
  })

  it('refuses apply when Explain still uses template defaults', async () => {
    const root = await makeProject()
    const result = await applyProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      {
        mode: 'replace',
        language: 'r',
        cells: [
          {
            name: 'Statistical test',
            code: 't.test(control, treatment)',
            explanation: [
              '## Purpose',
              '',
              'Run the T-test.',
              '',
              '## Inputs',
              '',
              'See earlier cells and the data this step reads.',
              '',
              '## Outputs',
              '',
              'The objects, table, plot, or printed result this cell produces.',
              '',
              '## Dependencies',
              '',
              'Earlier cells, packages, and files this step needs.',
              '',
              '## Reasoning',
              '',
              'This step answers the current question.',
              '',
              '## Assumptions',
              '',
              'The inputs exist and have the shape this step expects.',
              '',
              '## Checks',
              '',
              'Run this cell and compare the output.',
              '',
              '### Enforced in code',
              '- Run this cell and confirm it finishes without error.',
              '',
              '### For you to verify by eye',
              '- Compare the printed result with Outputs.',
              '',
              '## Caveats',
              '',
              'Inspect the result; the explanation is not proof the code is correct.',
              '',
            ].join('\n'),
          },
        ],
      },
      nodeFs(),
    )
    assert.equal(result.ok, false)
    if (!result.ok) {
      assert.match(result.error ?? '', /cell-specific Explain markdown/)
    }
  })

  it('structure tool is refused through executeAiFileTool with no folder', async () => {
    const result = await executeAiFileTool(
      {
        id: 'call_struct',
        name: 'apply_project_structure',
        arguments: JSON.stringify({ cells: GENERIC_CELLS }),
      },
      { projectRoot: null, filesSource: 'virtual' },
      nodeFs(),
    )
    assert.equal(result.ok, false)
  })
})
