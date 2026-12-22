/**
 * Regression: the 4:28 PM Mac Agent run wrote the whole T-test explanation
 * into one cell. That one-cell project must not survive normalization.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import type { AiProjectFs, DiskEntry } from './aiProjectFiles.ts'
import { writeAgentProjectFile } from './aiProjectFiles.ts'
import { applyProjectStructure } from './aiProjectStructure.ts'
import { parseFolderManifest } from './folderProject.ts'
import {
  normalizeOpenProjectStructure,
  sourceCellMarkerCount,
} from './aiNormalizeProjectCells.ts'

const ONE_CELL_CODE = `# T-Test Explanation

## Purpose
# The purpose of this script is to explain the T-Test, a statistical method used to determine if there is a significant difference between the means of two groups.

## Inputs
# - Two sets of data (numeric vectors) representing the groups to be compared.

## Outputs
# - A summary of the T-Test results, including the T statistic, degrees of freedom, and p-value.

## Dependencies
# - \`stats\` package in R (included by default).

## Reasoning
# The T-Test is commonly used in hypothesis testing to compare the means of two groups and assess whether any observed differences are statistically significant.

## Assumptions
# - The data is normally distributed.
# - The two groups have similar variances (homogeneity of variance).

## Checks
# - Check for normality using Shapiro-Wilk test.
# - Check for equal variances using Levene's test.

## Caveats
# - The T-Test is sensitive to outliers, which can affect the results. It is important to check for outliers before performing the test.

# Example of performing a T-Test in R:
set.seed(123)

# Generate sample data
group1 <- rnorm(30, mean = 5, sd = 1)
group2 <- rnorm(30, mean = 6, sd = 1)

# Perform T-Test
result <- t.test(group1, group2)

# Print results
print(result)`

const ONE_CELL_MANIFEST = `{
  "format": "cello-project",
  "version": 2,
  "meta": { "name": "AITest", "createdAt": 1, "updatedAt": 2 },
  "language": "r",
  "scriptPath": "analysis.R",
  "activeCellId": "cell_drrz8jb",
  "activePanel": "explain",
  "cells": [
    {
      "id": "cell_drrz8jb",
      "name": "t_test_explanation",
      "code": ${JSON.stringify(ONE_CELL_CODE)},
      "explanation": "This cell explains the T-Test, its purpose, inputs, outputs, dependencies, reasoning, assumptions, checks, and caveats. It also provides an example of how to perform a T-Test in R.",
      "comments": [],
      "explanationCodeHash": "c1:9e2d5161"
    }
  ],
  "artifactsDir": ".cello"
}
`

const ONE_CELL_SCRIPT = `# %% t_test_explanation
${ONE_CELL_CODE}
`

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

async function writeDumpProject(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-onecell-'))
  dirs.push(root)
  await writeFile(path.join(root, 'cello.json'), ONE_CELL_MANIFEST, 'utf8')
  await writeFile(path.join(root, 'analysis.R'), ONE_CELL_SCRIPT, 'utf8')
  await mkdir(path.join(root, '.cello'), { recursive: true })
  await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')
  return root
}

async function assertMultiCellProject(root: string): Promise<void> {
  const manifest = parseFolderManifest(await readFile(path.join(root, 'cello.json'), 'utf8'))
  assert.equal(manifest.ok, true)
  if (!manifest.ok) return
  const cells = manifest.project.cells.filter((cell) => cell.kind !== 'group')
  assert.ok(
    cells.length >= 3,
    `expected multiple task cells, got ${cells.length}: ${cells.map((cell) => cell.name).join(', ')}`,
  )
  assert.equal(
    cells.some((cell) => cell.name === 't_test_explanation' && cell.code.includes('## Purpose')),
    false,
    'the one-cell t_test_explanation dump must not survive',
  )
  for (const cell of cells) {
    const explanation = cell.explanation ?? ''
    assert.match(explanation, /## Purpose/)
    assert.match(explanation, /## Checks/)
    assert.match(explanation, /Enforced in code|verify by eye|Run the cell|Run this cell/)
    assert.equal(cell.code.includes('## Purpose'), false)
    assert.equal(cell.code.includes('## Checks'), false)
  }
  const script = await readFile(path.join(root, 'analysis.R'), 'utf8')
  assert.ok(sourceCellMarkerCount(script) >= 3, 'analysis.R must have one # %% marker per task cell')
  assert.match(script, /rnorm/)
  assert.match(script, /t\.test/)
  const ui = JSON.parse(await readFile(path.join(root, '.cello', 'ui.json'), 'utf8')) as {
    flowMermaid?: string
  }
  assert.equal(typeof ui.flowMermaid, 'string')
  assert.ok((ui.flowMermaid ?? '').length > 20)
}

const GENERIC_DUMP = `## Sales analysis

# Libraries
library(ggplot2)

# Data
sales <- read.csv("sales.csv")

# Plot
ggplot(sales, aes(month, revenue)) + geom_point()

# Model
fit <- lm(revenue ~ month, data = sales)
print(summary(fit))
`

describe('one-cell Agent dump cannot survive', () => {
  it('the 4:28 PM Mac one-cell cello.json / analysis.R result is rejected until split', async () => {
    const root = await writeDumpProject()
    const before = parseFolderManifest(await readFile(path.join(root, 'cello.json'), 'utf8'))
    assert.equal(before.ok, true)
    if (before.ok) {
      assert.equal(before.project.cells.length, 1)
      assert.equal(before.project.cells[0]?.name, 't_test_explanation')
    }
    assert.equal(sourceCellMarkerCount(await readFile(path.join(root, 'analysis.R'), 'utf8')), 1)

    const wrote = await normalizeOpenProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      nodeFs(),
    )
    assert.ok(wrote.includes('cello.json'))
    await assertMultiCellProject(root)
  })

  it('write_project_file of the one-cell dump is rewritten into task cells', async () => {
    const root = await writeDumpProject()
    const result = await writeAgentProjectFile(
      { projectRoot: root, filesSource: 'disk' },
      'cello.json',
      ONE_CELL_MANIFEST,
      nodeFs(),
    )
    assert.equal(result.ok, true)
    await writeAgentProjectFile(
      { projectRoot: root, filesSource: 'disk' },
      'analysis.R',
      ONE_CELL_SCRIPT,
      nodeFs(),
    )
    await assertMultiCellProject(root)
  })

  it('apply_project_structure with one overloaded cell still writes multiple cells', async () => {
    const root = await writeDumpProject()
    const result = await applyProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      {
        mode: 'replace',
        language: 'r',
        cells: [
          {
            name: 't_test_explanation',
            code: ONE_CELL_CODE,
            explanation: 'This cell explains the T-Test.',
          },
        ],
      },
      nodeFs(),
    )
    assert.equal(result.ok, true)
    await assertMultiCellProject(root)
  })

  it('a generic one-cell analysis dump is split into libraries, data, plot, and model cells', async () => {
    const root = await writeDumpProject()
    const result = await applyProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      {
        mode: 'replace',
        language: 'r',
        cells: [{ name: 'analysis', code: GENERIC_DUMP, explanation: 'Sales analysis.' }],
      },
      nodeFs(),
    )
    assert.equal(result.ok, true)
    const manifest = parseFolderManifest(await readFile(path.join(root, 'cello.json'), 'utf8'))
    assert.equal(manifest.ok, true)
    if (!manifest.ok) return
    const names = manifest.project.cells.filter((cell) => cell.kind !== 'group').map((cell) => cell.name)
    assert.ok(names.length >= 3, `expected task cells, got ${names.join(', ')}`)
    assert.equal(names.includes('analysis'), false)
    for (const cell of manifest.project.cells) {
      if (cell.kind === 'group') continue
      assert.match(cell.explanation ?? '', /## Checks/)
      assert.match(cell.explanation ?? '', /Run this cell|Run the cell/)
    }
    const script = await readFile(path.join(root, 'analysis.R'), 'utf8')
    assert.ok(sourceCellMarkerCount(script) >= 3)
    assert.match(script, /library\(ggplot2\)/)
    assert.match(script, /read\.csv/)
    assert.match(script, /ggplot/)
  })

  it('live apply_project_structure refuses a markdown-only cell with no task code', async () => {
    const root = await writeDumpProject()
    const before = await readFile(path.join(root, 'cello.json'), 'utf8')
    const result = await applyProjectStructure(
      { projectRoot: root, filesSource: 'disk' },
      {
        mode: 'replace',
        language: 'r',
        cells: [
          {
            name: 't_test_explanation',
            code: '## Purpose\n\nExplain the T-test.\n\n## Checks\n\nLook at the p-value.\n',
            explanation: 'Markdown only.',
          },
        ],
      },
      nodeFs(),
    )
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, /task code/)
    assert.equal(await readFile(path.join(root, 'cello.json'), 'utf8'), before)
  })

  it('live write_project_file moves markdown out of the cell body and keeps the task code', async () => {
    const root = await writeDumpProject()
    const mixed = {
      format: 'cello-project',
      version: 2,
      meta: { name: 'AITest', createdAt: 1, updatedAt: 2 },
      language: 'r',
      scriptPath: 'analysis.R',
      activeCellId: 'cell_md',
      activePanel: 'explain',
      cells: [
        {
          id: 'cell_md',
          name: 't_test_explanation',
          code: '## Purpose\n\nExplain the T-test for two groups.\n\n## Inputs\n\nTwo numeric vectors.\n\nset.seed(123)\n\n# Generate sample data\ngroup1 <- rnorm(30, mean = 5, sd = 1)\ngroup2 <- rnorm(30, mean = 6, sd = 1)\n\n# Perform T-Test\nresult <- t.test(group1, group2)\n\n# Print results\nprint(result)\n',
          explanation: '',
          comments: [],
        },
      ],
      artifactsDir: '.cello',
    }
    const result = await writeAgentProjectFile(
      { projectRoot: root, filesSource: 'disk' },
      'cello.json',
      `${JSON.stringify(mixed, null, 2)}\n`,
      nodeFs(),
    )
    assert.equal(result.ok, true)
    await assertMultiCellProject(root)
    const manifest = parseFolderManifest(await readFile(path.join(root, 'cello.json'), 'utf8'))
    assert.equal(manifest.ok, true)
    if (!manifest.ok) return
    for (const cell of manifest.project.cells) {
      if (cell.kind === 'group') continue
      assert.equal(cell.code.includes('Explain the T-test'), false)
      assert.match(cell.code, /<-|t\.test|print\(|set\.seed/)
    }
  })

  it('live write_project_file refuses cello.json whose only cell is markdown', async () => {
    const root = await writeDumpProject()
    const before = await readFile(path.join(root, 'cello.json'), 'utf8')
    const markdownOnly = `{
  "format": "cello-project",
  "version": 2,
  "meta": { "name": "AITest", "createdAt": 1, "updatedAt": 2 },
  "language": "r",
  "scriptPath": "analysis.R",
  "activeCellId": "cell_md",
  "activePanel": "explain",
  "cells": [
    {
      "id": "cell_md",
      "name": "t_test_explanation",
      "code": "## Purpose\\n\\nExplain the T-test.\\n\\n## Checks\\n\\nInspect the result.\\n",
      "explanation": "Markdown only.",
      "comments": []
    }
  ],
  "artifactsDir": ".cello"
}
`
    const result = await writeAgentProjectFile(
      { projectRoot: root, filesSource: 'disk' },
      'cello.json',
      markdownOnly,
      nodeFs(),
    )
    assert.equal(result.ok, false)
    assert.equal(await readFile(path.join(root, 'cello.json'), 'utf8'), before)
  })
})
