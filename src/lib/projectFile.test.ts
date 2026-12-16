import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  PROJECT_FORMAT,
  PROJECT_VERSION,
  addFileChild,
  defaultProjectFiles,
  deleteFileNode,
  hydratePersistedCell,
  parseProject,
  pathFromRoot,
  projectFileName,
  renameFileNode,
  serializeProject,
  stringifyProject,
} from './projectFile.ts'
import { hashCellCode, isExplanationStale } from './explanation.ts'

describe('cello-project v1', () => {
  it('round-trips serialize → parse', () => {
    const files = defaultProjectFiles('demo', 'r')
    const doc = serializeProject({
      cells: [
        {
          id: 'cell_a',
          name: 'Load',
          code: 'x <- 1',
          status: 'idle',
          explanation: '## Purpose\n\nLoad\n',
          explanationCodeHash: 'c1:deadbeef',
          comments: [
            { id: 'c1', body: 'ok', createdAt: 1, author: 'user' },
          ],
        },
      ],
      activeCellId: 'cell_a',
      activePanel: 'files',
      language: 'r',
      scriptPath: 'analysis.R',
      files,
      meta: { name: 'demo', createdAt: 10, updatedAt: 10 },
    }, 99)

    assert.equal(doc.format, PROJECT_FORMAT)
    assert.equal(doc.version, PROJECT_VERSION)
    assert.equal(doc.meta.name, 'demo')
    assert.equal(doc.meta.updatedAt, 99)
    assert.equal(doc.cells[0].comments?.[0]?.body, 'ok')
    assert.equal(doc.cells[0].explanationCodeHash, 'c1:deadbeef')

    const parsed = parseProject(stringifyProject(doc))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.meta.name, 'demo')
    assert.equal(parsed.project.files[0]?.name, 'demo')
    assert.equal(parsed.project.cells[0].code, 'x <- 1')
    assert.equal(parsed.project.cells[0].explanationCodeHash, 'c1:deadbeef')
    assert.equal(parsed.project.activePanel, 'files')
  })

  it('persists optional per-cell language', () => {
    const files = defaultProjectFiles('demo', 'r')
    const doc = serializeProject({
      cells: [
        {
          id: 'cell_r',
          name: 'R',
          code: 'x <- 1',
          status: 'idle',
          explanation: '',
          comments: [],
        },
        {
          id: 'cell_py',
          name: 'Py',
          code: 'y = 2',
          language: 'python',
          status: 'idle',
          explanation: '',
          comments: [],
        },
      ],
      activeCellId: 'cell_r',
      activePanel: 'files',
      language: 'r',
      scriptPath: 'analysis.R',
      files,
      meta: { name: 'demo', createdAt: 10, updatedAt: 10 },
    }, 99)
    assert.equal(doc.cells[0].language, undefined)
    assert.equal(doc.cells[1].language, 'python')
    const parsed = parseProject(stringifyProject(doc))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.cells[1].language, 'python')
  })

  it('accepts python language and .py script path', () => {
    const files = defaultProjectFiles('demo', 'python')
    const doc = serializeProject({
      cells: [
        {
          id: 'cell_a',
          name: 'Load',
          code: 'x = 1',
          status: 'idle',
          explanation: '',
          comments: [],
        },
      ],
      activeCellId: 'cell_a',
      activePanel: 'files',
      language: 'python',
      scriptPath: 'analysis.py',
      files,
      meta: { name: 'demo', createdAt: 10, updatedAt: 10 },
    }, 99)
    assert.equal(doc.language, 'python')
    assert.equal(doc.scriptPath, 'analysis.py')
    const parsed = parseProject(stringifyProject(doc))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return

    assert.equal(parsed.project.language, 'python')
  })

  it('infers python from .py scriptPath when language is missing', () => {
    const parsed = parseProject({
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      meta: { name: 'demo', createdAt: 1, updatedAt: 1 },
      scriptPath: 'analysis.py',
      activeCellId: 'cell_1',
      activePanel: 'cells',
      cells: [{ id: 'cell_1', name: 'A', code: 'x = 1' }],
      files: defaultProjectFiles('demo', 'python'),
    })
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.language, 'python')
  })

  it('accepts julia language and .jl script path', () => {
    const files = defaultProjectFiles('demo', 'julia')
    const doc = serializeProject({
      cells: [
        {
          id: 'cell_a',
          name: 'Load',
          code: 'x = 1',
          status: 'idle',
          explanation: '',
          comments: [],
        },
      ],
      activeCellId: 'cell_a',
      activePanel: 'files',
      language: 'julia',
      scriptPath: 'analysis.jl',
      files,
      meta: { name: 'demo', createdAt: 10, updatedAt: 10 },
    }, 99)
    assert.equal(doc.language, 'julia')
    assert.equal(doc.scriptPath, 'analysis.jl')
    const parsed = parseProject(stringifyProject(doc))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.language, 'julia')
  })

  it('infers julia from .jl scriptPath when language is missing', () => {
    const parsed = parseProject({
      format: PROJECT_FORMAT,
      version: PROJECT_VERSION,
      meta: { name: 'demo', createdAt: 1, updatedAt: 1 },
      scriptPath: 'analysis.jl',
      activeCellId: 'cell_1',
      activePanel: 'cells',
      cells: [{ id: 'cell_1', name: 'A', code: 'x = 1' }],
      files: defaultProjectFiles('demo', 'julia'),
    })
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.language, 'julia')
  })

  it('migrates legacy v0 localStorage payloads', () => {
    const legacy = {
      cells: [{ id: 'cell_1', name: 'A', code: '1 + 1' }],
      activeCellId: 'cell_1',
      activePanel: 'console',
      scriptPath: 'analysis.js',
      language: 'javascript',
    }
    const parsed = parseProject(JSON.stringify(legacy))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.format, PROJECT_FORMAT)
    assert.equal(parsed.project.language, 'javascript')
    assert.equal(parsed.project.files.length > 0, true)
    assert.equal(parsed.project.meta.name, 'project')
  })

  it('maps legacy History ribbon panel to Console', () => {
    const legacy = {
      format: PROJECT_FORMAT,
      version: 1,
      meta: { name: 'demo', createdAt: 1, updatedAt: 1 },
      language: 'r',
      scriptPath: 'analysis.R',
      activeCellId: 'cell_1',
      activePanel: 'history',
      cells: [{ id: 'cell_1', name: 'A', code: '1 + 1' }],
      files: [{ id: 'f1', name: 'analysis.R', kind: 'file' }],
    }
    const parsed = parseProject(legacy)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.activePanel, 'console')
  })

  it('accepts Find as an active helper panel', () => {
    const doc = {
      format: PROJECT_FORMAT,
      version: 1,
      meta: { name: 'demo', createdAt: 1, updatedAt: 1 },
      language: 'r',
      scriptPath: 'analysis.R',
      activeCellId: 'cell_1',
      activePanel: 'find',
      cells: [{ id: 'cell_1', name: 'A', code: '1 + 1' }],
      files: [{ id: 'f1', name: 'analysis.R', kind: 'file' }],
    }
    const parsed = parseProject(doc)
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.activePanel, 'find')
  })

  it('rejects unknown format / empty cells', () => {
    assert.equal(parseProject({ format: 'other', version: 1 }).ok, false)
    assert.equal(
      parseProject({
        format: PROJECT_FORMAT,
        version: 1,
        cells: [],
        files: [],
      }).ok,
      false,
    )
  })

  it('builds a safe download filename', () => {
    assert.equal(projectFileName('My Analysis!'), 'My-Analysis.cello')
    assert.equal(projectFileName('   '), 'project.cello')
  })

  it('round-trips hierarchical stage groups', () => {
    const files = defaultProjectFiles('stages', 'r')
    const doc = serializeProject({
      cells: [
        {
          id: 'g1',
          name: 'Data Cleaning',
          code: '',
          kind: 'group',
          parentId: null,
          collapsed: true,
          status: 'idle',
          explanation: '## Purpose\n\nClean\n',
          comments: [],
        },
        {
          id: 'c1',
          name: 'Remove NAs',
          code: 'df <- na.omit(df)',
          kind: 'code',
          parentId: 'g1',
          collapsed: false,
          status: 'idle',
          explanation: '## Purpose\n\nNA\n',
          comments: [],
        },
        {
          id: 'c2',
          name: 'Fill dates',
          code: '# fill',
          kind: 'code',
          parentId: 'g1',
          collapsed: false,
          status: 'idle',
          explanation: '## Purpose\n\nDates\n',
          comments: [],
        },
      ],
      activeCellId: 'g1',
      activePanel: 'cells',
      language: 'r',
      scriptPath: 'analysis.R',
      files,
      meta: { name: 'stages', createdAt: 1, updatedAt: 1 },
    }, 2)

    assert.equal(doc.cells[0].kind, 'group')
    assert.equal(doc.cells[0].collapsed, true)
    assert.equal(doc.cells[1].parentId, 'g1')
    assert.equal(doc.cells[1].kind, undefined)

    const parsed = parseProject(stringifyProject(doc))
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.project.cells[0].kind, 'group')
    assert.equal(parsed.project.cells[1].parentId, 'g1')
    assert.equal(parsed.project.cells[2].name, 'Fill dates')
  })
})

describe('explanationCodeHash hydrate', () => {
  it('seeds missing hash from current code for filled explanations', () => {
    const live = hydratePersistedCell({
      id: 'cell_a',
      name: 'Load',
      code: 'x <- 1',
      explanation: '## Purpose\n\nLoad\n',
      comments: [],
    })
    assert.equal(live.explanationCodeHash, hashCellCode('x <- 1'))
    assert.equal(isExplanationStale(live), false)
    assert.equal(
      isExplanationStale({ ...live, code: 'x <- 2' }),
      true,
    )
  })

  it('preserves an explicit linked hash (including stale ones)', () => {
    const linked = hashCellCode('x <- 1')
    const live = hydratePersistedCell({
      id: 'cell_a',
      name: 'Load',
      code: 'x <- 2',
      explanation: '## Purpose\n\nLoad\n',
      explanationCodeHash: linked,
      comments: [],
    })
    assert.equal(live.explanationCodeHash, linked)
    assert.equal(isExplanationStale(live), true)
  })
})

describe('file tree helpers', () => {
  it('renames, adds, deletes, and resolves paths', () => {
    let files = defaultProjectFiles('root', 'r')
    const rootId = files[0].id
    const firstFile = files[0].children?.[0]
    assert.ok(firstFile)

    files = renameFileNode(files, rootId, 'cello-app')
    assert.equal(files[0].name, 'cello-app')

    files = addFileChild(files, rootId, 'file', 'extra.R')
    assert.ok(files[0].children?.some((n) => n.name === 'extra.R'))

    const extra = files[0].children?.find((n) => n.name === 'extra.R')
    assert.ok(extra)
    assert.equal(pathFromRoot(files, extra.id), 'extra.R')
    assert.equal(pathFromRoot(files, rootId), '')

    const dataFolder = files[0].children?.find((n) => n.name === 'data')
    assert.ok(dataFolder)
    const sales = dataFolder.children?.find((n) => n.name === 'sales.csv')
    assert.ok(sales)
    assert.equal(pathFromRoot(files, sales.id), 'data/sales.csv')

    files = deleteFileNode(files, extra.id)
    assert.equal(
      files[0].children?.some((n) => n.name === 'extra.R'),
      false,
    )
  })
})
