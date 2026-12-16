import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ARTIFACTS_DIR,
  MANIFEST_NAME,
  PROJECT_VERSION_FOLDER,
  createFolderManifest,
  isKernelSourcePath,
  kernelLanguageFromSourcePath,
  normalizeFolderScriptPath,
  parseFolderManifest,
  planFolderSaveWrites,
  planScriptSourcePath,
  resolveScriptMirrorPath,
  sanitizeFolderName,
  serializeFolderManifest,
  stringifyFolderManifest,
  folderManifestAsV1,
} from './folderProject.ts'
import { PROJECT_FORMAT } from './projectFile.ts'
import { cellsToScript } from './script.ts'

describe('folder project (structure B)', () => {
  it('creates a lean v2 manifest without a fake files tree', () => {
    const doc = createFolderManifest('sales', 'r', 100)
    assert.equal(doc.format, PROJECT_FORMAT)
    assert.equal(doc.version, PROJECT_VERSION_FOLDER)
    assert.equal(doc.meta.name, 'sales')
    assert.equal(doc.language, 'r')
    assert.equal(doc.artifactsDir, ARTIFACTS_DIR)
    assert.equal(doc.cells.length > 0, true)
    assert.equal('files' in doc, false)
  })

  it('round-trips serialize → parse', () => {
    const doc = serializeFolderManifest({
      cells: [
        {
          id: 'cell_a',
          name: 'Load',
          code: 'x <- 1',
          explanation: '## Purpose\n\nLoad\n',
          explanationCodeHash: 'c1:abcdef01',
          comments: [],
        },
        {
          id: 'cell_b',
          name: 'Python step',
          code: 'y = 1',
          language: 'python',
          explanation: '',
          comments: [],
        },
      ],
      activeCellId: 'cell_a',
      activePanel: 'files',
      language: 'r',
      scriptPath: 'analysis.R',
      meta: { name: 'demo', createdAt: 10, updatedAt: 10 },
    }, 99)

    const text = stringifyFolderManifest(doc)
    assert.equal(text.includes('"version": 2'), true)
    assert.match(text, /"code": "x <- 1"/)
    assert.match(text, /"name": "Load"/)
    assert.match(text, /"explanation"/)
    assert.match(text, /"explanationCodeHash": "c1:abcdef01"/)
    assert.match(text, /"language": "python"/)

    const parsed = parseFolderManifest(text)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.version, PROJECT_VERSION_FOLDER)
    assert.equal(parsed.project.cells[0].code, 'x <- 1')
    assert.equal(parsed.project.cells[0].name, 'Load')
    assert.equal(parsed.project.cells[0].explanationCodeHash, 'c1:abcdef01')
    assert.equal(parsed.project.cells[1].language, 'python')
    assert.equal(parsed.project.artifactsDir, ARTIFACTS_DIR)
  })

  it('plans R script mirror path + cellsToScript contents for Save (regression)', () => {
    const cells = [
      { name: 'Load', code: 'x <- 1:3' },
      { name: 'Plot', code: 'plot(x)' },
    ]
    const relativePath = planScriptSourcePath({
      language: 'r',
      scriptPath: 'analysis.R',
    })
    const contents = cellsToScript(cells, 'r')
    assert.equal(relativePath, 'analysis.R')
    assert.match(contents, /# %% Load/)
    assert.match(contents, /x <- 1:3/)
    assert.match(contents, /# %% Plot/)
    assert.match(contents, /plot\(x\)/)
  })

  it('resolves script mirror path without overwriting non-source or sidecar paths', () => {
    assert.equal(resolveScriptMirrorPath('analysis.R', 'r'), 'analysis.R')
    assert.equal(resolveScriptMirrorPath('src/load.r', 'r'), 'src/load.r')
    assert.equal(resolveScriptMirrorPath('data/sales.csv', 'r'), 'analysis.R')
    assert.equal(resolveScriptMirrorPath(MANIFEST_NAME, 'r'), 'analysis.R')
    assert.equal(resolveScriptMirrorPath('Cello.json', 'r'), 'analysis.R')
    assert.equal(resolveScriptMirrorPath('.cello/ui.json', 'r'), 'analysis.R')
    assert.equal(isKernelSourcePath('analysis.R', 'r'), true)
    assert.equal(isKernelSourcePath('notes.txt', 'r'), false)
    assert.equal(kernelLanguageFromSourcePath('analysis.R'), 'r')
    assert.equal(kernelLanguageFromSourcePath('analysis.py'), 'python')
    assert.equal(kernelLanguageFromSourcePath('analysis.jl'), 'julia')
    assert.equal(kernelLanguageFromSourcePath('lib/util.js'), 'javascript')
    assert.equal(kernelLanguageFromSourcePath('README.md'), null)
    assert.equal(kernelLanguageFromSourcePath(MANIFEST_NAME), null)
    // Sibling language paths are not "current language" sources when primary is R.
    assert.equal(isKernelSourcePath('analysis.py', 'r'), false)
    assert.equal(isKernelSourcePath('analysis.jl', 'r'), false)
    assert.equal(isKernelSourcePath('analysis.py', 'python'), true)
  })

  it('synthesizes sibling language mirrors from cells (Files virtual preview)', () => {
    const cells = [
      { id: 'r1', name: 'R', code: 'x <- 1', kind: 'code' as const },
      {
        id: 'py1',
        name: 'Py',
        code: 'y = 2',
        kind: 'code' as const,
        language: 'python' as const,
      },
      {
        id: 'jl1',
        name: 'Jl',
        code: 'z = 3',
        kind: 'code' as const,
        language: 'julia' as const,
      },
    ]
    const projectLanguage = 'r' as const
    const rText = cellsToScript(cells, 'r', projectLanguage)
    const pyText = cellsToScript(cells, 'python', projectLanguage)
    const jlText = cellsToScript(cells, 'julia', projectLanguage)
    assert.equal(kernelLanguageFromSourcePath('analysis.R'), 'r')
    assert.equal(kernelLanguageFromSourcePath('analysis.py'), 'python')
    assert.equal(kernelLanguageFromSourcePath('analysis.jl'), 'julia')
    assert.match(rText, /x <- 1/)
    assert.match(pyText, /y = 2/)
    assert.match(jlText, /z = 3/)
    // Each mirror stays single-language (no mixed dump).
    assert.equal(rText.includes('y = 2'), false)
    assert.equal(rText.includes('z = 3'), false)
    assert.equal(pyText.includes('x <- 1'), false)
    assert.equal(jlText.includes('y = 2'), false)
  })

  it('plans one source file per language for polyglot cells', () => {
    const planned = planFolderSaveWrites({
      cells: [
        {
          id: 'cell_r',
          name: 'R step',
          code: 'x <- 1',
          explanation: '',
          comments: [],
        },
        {
          id: 'cell_py',
          name: 'Python step',
          code: 'y = 1',
          language: 'python',
          explanation: '',
          comments: [],
        },
        {
          id: 'cell_jl',
          name: 'Julia step',
          code: 'z = 1',
          language: 'julia',
          explanation: '',
          comments: [],
        },
        {
          id: 'grp',
          name: 'Stage',
          code: '',
          kind: 'group',
          explanation: '',
          comments: [],
        },
      ],
      activeCellId: 'cell_r',
      activePanel: 'files',
      language: 'r',
      scriptPath: 'analysis.R',
      meta: { name: 'poly', createdAt: 1, updatedAt: 1 },
    })

    const paths = planned.files.map((file) => file.relativePath)
    assert.ok(paths.includes(MANIFEST_NAME))
    assert.ok(paths.includes('analysis.R'))
    assert.ok(paths.includes('analysis.py'))
    assert.ok(paths.includes('analysis.jl'))
    assert.equal(paths.filter((path) => path.startsWith('analysis.')).length, 3)

    const r = planned.files.find((file) => file.relativePath === 'analysis.R')
    const py = planned.files.find((file) => file.relativePath === 'analysis.py')
    const jl = planned.files.find((file) => file.relativePath === 'analysis.jl')
    assert.ok(r && py && jl)
    assert.match(r.contents, /x <- 1/)
    assert.doesNotMatch(r.contents, /y = 1/)
    assert.doesNotMatch(r.contents, /z = 1/)
    assert.match(py.contents, /y = 1/)
    assert.doesNotMatch(py.contents, /x <- 1/)
    assert.match(jl.contents, /z = 1/)
    assert.doesNotMatch(jl.contents, /x <- 1/)
  })

  it('plans Save writes for an existing folder with scriptPath cello.json and no analysis.R', () => {
    // Mirrors real test folders opened before the R-mirror fix: lean cello.json only,
    // Active script accidentally set to the manifest, no analysis.R on disk yet.
    const existing = {
      cells: [
        {
          id: 'cell_load',
          name: 'Load Libraries',
          code: 'library(ggplot2)',
          explanation: '',
          comments: [],
        },
        {
          id: 'cell_data',
          name: 'Create random data',
          code: 'salaries <- rnorm(10)',
          explanation: '',
          comments: [],
        },
      ],
      activeCellId: 'cell_load',
      activePanel: 'files' as const,
      language: 'r' as const,
      scriptPath: 'cello.json',
      meta: { name: 'cello test', createdAt: 1, updatedAt: 1 },
    }

    assert.equal(normalizeFolderScriptPath(existing.scriptPath, 'r'), 'analysis.R')

    const planned = planFolderSaveWrites(existing)
    assert.equal(planned.scriptPath, 'analysis.R')
    const paths = planned.files.map((file) => file.relativePath)
    assert.ok(paths.includes(MANIFEST_NAME))
    assert.ok(paths.includes('analysis.R'))

    const script = planned.files.find((file) => file.relativePath === 'analysis.R')
    assert.ok(script)
    assert.match(script.contents, /library\(ggplot2\)/)
    assert.match(script.contents, /salaries <- rnorm\(10\)/)

    const manifestFile = planned.files.find((file) => file.relativePath === MANIFEST_NAME)
    assert.ok(manifestFile)
    const parsed = parseFolderManifest(manifestFile.contents)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.scriptPath, 'analysis.R')
    assert.equal(parsed.project.cells[0].code, 'library(ggplot2)')
  })

  it('migrates v1 .cello documents into v2 folder shape', () => {
    const v1 = {
      format: PROJECT_FORMAT,
      version: 1,
      meta: { name: 'legacy', createdAt: 1, updatedAt: 1 },
      language: 'r',
      scriptPath: 'analysis.R',
      activeCellId: 'cell_1',
      activePanel: 'cells',
      cells: [{ id: 'cell_1', name: 'A', code: '1 + 1' }],
      files: [
        {
          id: 'folder_1',
          name: 'legacy',
          kind: 'folder',
          children: [{ id: 'file_1', name: 'analysis.R', kind: 'file' }],
        },
      ],
    }
    const parsed = parseFolderManifest(JSON.stringify(v1))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.version, PROJECT_VERSION_FOLDER)
    assert.equal(parsed.project.meta.name, 'legacy')
    const asV1 = folderManifestAsV1(parsed.project)
    assert.equal(asV1.files.length, 0)
  })

  it('sanitizes folder names for Create folder', () => {
    assert.equal(sanitizeFolderName(''), 'untitled')
    assert.equal(sanitizeFolderName('  sales-q1  '), 'sales-q1')
    assert.equal(sanitizeFolderName('parent/child'), 'child')
    assert.equal(sanitizeFolderName('bad:name*here'), 'bad-name-here')
    assert.equal(sanitizeFolderName('trailing.'), 'trailing')
  })
})
