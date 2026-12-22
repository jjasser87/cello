import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  bootFlowMermaid,
  normalizeLastProjectFolder,
  resolveStartupMode,
} from './startup.ts'
import { emptyScript, starterScript } from './script.ts'
import { emptyProjectFiles, defaultProjectFiles } from './projectFile.ts'

describe('startup policy', () => {
  it('starts empty when no last folder is remembered', () => {
    assert.equal(resolveStartupMode({ lastProjectFolder: null }), 'empty')
    assert.equal(resolveStartupMode({ lastProjectFolder: '' }), 'empty')
    assert.equal(resolveStartupMode({ lastProjectFolder: '   ' }), 'empty')
  })

  it('reopens folder when lastProjectFolder is set', () => {
    assert.equal(
      resolveStartupMode({ lastProjectFolder: '/Users/me/analysis' }),
      'folder',
    )
  })

  it('normalizes lastProjectFolder paths', () => {
    assert.equal(normalizeLastProjectFolder('/tmp/p'), '/tmp/p')
    assert.equal(normalizeLastProjectFolder('  /tmp/p  '), '/tmp/p')
    assert.equal(normalizeLastProjectFolder(''), null)
    assert.equal(normalizeLastProjectFolder(null), null)
    assert.equal(normalizeLastProjectFolder(42), null)
  })

  it('empty script is blank Untitled — not the sales sample', () => {
    const empty = emptyScript('r')
    const sample = starterScript('r')
    assert.match(empty, /Untitled/)
    assert.doesNotMatch(empty, /Load sample data/)
    assert.doesNotMatch(empty, /sales/)
    assert.match(sample, /Load sample data/)
    assert.match(sample, /sales/)
  })

  it('empty project files omit the sales.csv mockup tree', () => {
    const empty = emptyProjectFiles('welcome', 'r')
    const sample = defaultProjectFiles('demo', 'r')
    const emptyNames = JSON.stringify(empty)
    const sampleNames = JSON.stringify(sample)
    assert.equal(empty[0]?.name, 'welcome')
    assert.doesNotMatch(emptyNames, /sales\.csv/)
    assert.match(sampleNames, /sales\.csv/)
    assert.ok(
      empty[0]?.children?.some((child) => child.name === 'analysis.R'),
      'empty tree keeps the primary script',
    )
  })

  it('keeps Flow empty on first start and when the last folder is missing', () => {
    const leftoverPolyglot =
      'flowchart TD\n  subgraph g_grp_cohort["1. R: build the cohort"]\n  end'
    assert.equal(
      bootFlowMermaid({
        folderRestored: false,
        folderFlowMermaid: leftoverPolyglot,
      }),
      null,
    )
    assert.equal(bootFlowMermaid({ folderRestored: false }), null)
  })

  it('uses only the open folder sidecar for Flow', () => {
    const folderDiagram = 'flowchart TD\n  n_cell_a["cell"]'
    assert.equal(
      bootFlowMermaid({ folderRestored: true, folderFlowMermaid: folderDiagram }),
      folderDiagram,
    )
    assert.equal(
      bootFlowMermaid({ folderRestored: true, folderFlowMermaid: null }),
      null,
    )
    assert.equal(bootFlowMermaid({ folderRestored: true }), null)
  })
})
