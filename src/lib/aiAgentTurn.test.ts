import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import type { AiProjectFs } from './aiProjectFiles.ts'
import type { DiskEntry } from './aiProjectFiles.ts'

function cellExplain(name: string, code: string, purpose: string): string {
  const objects = [
    ...code.matchAll(/(?:^|\n)\s*([A-Za-z.][A-Za-z0-9._]*)\s*(?:<-|=)(?!=)/g),
  ]
    .map((match) => match[1])
    .filter((item): item is string => Boolean(item))
  const named = objects.length ? objects.join(', ') : name
  return [
    '## Purpose',
    '',
    `${purpose} ${name} uses ${named}.`,
    '',
    '## Inputs',
    '',
    `${name} reads ${named}.`,
    '',
    '## Outputs',
    '',
    `${named}.`,
    '',
    '## Expected output',
    '',
    `${named} is visible after ${name} runs, with the values named in the code.`,
    '',
    '## Dependencies',
    '',
    `Run earlier cells that create ${named} before ${name}.`,
    '',
    '## Reasoning',
    '',
    `${name} keeps this one task separate so ${named} can be checked.`,
    '',
    '## Assumptions',
    '',
    `${named} exists and matches the analysis.`,
    '',
    '## Checks',
    '',
    `Run ${name} and inspect ${named}.`,
    '',
    '### Enforced in code',
    `- ${name} finishes and ${named} exists.`,
    '',
    '### For you to verify by eye',
    `- Compare the printed result with ${named}.`,
    '',
    '## Caveats',
    '',
    `${name} is not proof that ${named} answers the question.`,
    '',
  ].join('\n')
}

function installMemoryStorage() {
  const map = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem(key: string) {
        return map.has(key) ? map.get(key)! : null
      },
      setItem(key: string, value: string) {
        map.set(key, String(value))
      },
      removeItem(key: string) {
        map.delete(key)
      },
      clear() {
        map.clear()
      },
    },
    configurable: true,
  })
}

function clearDom(): void {
  for (const key of ['window', 'document'] as const) {
    try {
      delete (globalThis as Record<string, unknown>)[key]
    } catch {
      Object.defineProperty(globalThis, key, {
        value: undefined,
        configurable: true,
        writable: true,
      })
    }
  }
}

const dirs: string[] = []

afterEach(async () => {
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

function nodeFs(): AiProjectFs {
  return {
    async list(root) {
      const { readdir, stat } = await import('node:fs/promises')
      async function walk(rel: string): Promise<DiskEntry[]> {
        const abs = rel ? path.join(root, rel) : root
        const names = await readdir(abs)
        const out: DiskEntry[] = []
        for (const name of names) {
          const childRel = rel ? `${rel}/${name}` : name
          const info = await stat(path.join(root, childRel))
          if (info.isDirectory()) {
            out.push({ name, kind: 'folder', path: childRel, children: await walk(childRel) })
          } else if (info.isFile()) {
            out.push({ name, kind: 'file', path: childRel })
          }
        }
        return out
      }
      return { ok: true, entries: await walk('') }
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

describe('completeAiAgentTurn file tools', () => {
  beforeEach(() => {
    installMemoryStorage()
    clearDom()
  })

  afterEach(() => {
    // @ts-expect-error cleanup stub
    delete globalThis.localStorage
    clearDom()
  })

  it('writes tool edits to the real project file, not only chat text', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-turn-'))
    dirs.push(root)
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: unknown[]
        messages?: { role?: string; content?: string }[]
      }
      assert.ok(Array.isArray(body.tools) && body.tools.length >= 4)
      const system = body.messages?.find((m) => m.role === 'system')?.content ?? ''
      assert.match(system, /Cello environment instructions/)
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_write',
                      type: 'function',
                      function: {
                        name: 'write_project_file',
                        arguments: JSON.stringify({
                          path: 'analysis.R',
                          contents: 'x <- 42\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      throw new Error('Agent should stop after the write without another model turn')
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          {
            role: 'system',
            content:
              'Cello environment instructions\nA project folder is open.\nEdit real project files.',
          },
          { role: 'user', content: 'Set analysis.R to x <- 42' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'Updated the project.')
        assert.deepEqual(result.writes, ['analysis.R'])
      }
      assert.equal(await readFile(path.join(root, 'analysis.R'), 'utf8'), 'x <- 42\n')
      assert.equal(calls, 1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('reports sent, thinking, and tools progress during a turn', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-progress-'))
    dirs.push(root)
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_write',
                      type: 'function',
                      function: {
                        name: 'write_project_file',
                        arguments: JSON.stringify({
                          path: 'analysis.R',
                          contents: 'x <- 7\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Wrote the file.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    const phases: string[] = []
    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Set analysis.R to x <- 7' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
        onProgress: (progress) => {
          phases.push(
            progress.phase === 'tools'
              ? `tools:${(progress.toolNames ?? []).join(',')}`
              : progress.phase,
          )
        },
      })
      assert.equal(result.ok, true)
      assert.deepEqual(phases, ['sent', 'thinking', 'tools:write_project_file'])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('refuses file writes from tools when no project folder is open', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-closed-'))
    dirs.push(root)
    await writeFile(path.join(root, 'analysis.R'), 'keep\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role?: string; content?: string }[]
      }
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_write',
                      type: 'function',
                      function: {
                        name: 'write_project_file',
                        arguments: JSON.stringify({
                          path: 'analysis.R',
                          contents: 'mutated\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const toolMsg = body.messages?.find((m) => m.role === 'tool')
      assert.match(String(toolMsg?.content ?? ''), /No project folder is open/)
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'I cannot edit files without an open folder.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'No project folder is open.' },
          { role: 'user', content: 'Write analysis.R' },
        ],
        project: { projectRoot: root, filesSource: 'virtual' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) assert.deepEqual(result.writes, [])
      assert.equal(await readFile(path.join(root, 'analysis.R'), 'utf8'), 'keep\n')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('creates a multi-cell T-test project and stops after the write', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-ttest-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: { function?: { name?: string }; name?: string }[]
      }
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name)
      assert.deepEqual(toolNames, ['apply_project_structure'])
      assert.deepEqual(
        (body as { tool_choice?: { function?: { name?: string } } }).tool_choice,
        { type: 'function', function: { name: 'apply_project_structure' } },
      )
      if (calls > 1) throw new Error('T-test create should not take another model turn after apply')
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'Libraries',
                            code: 'library(stats)',
                            explanation: cellExplain('Libraries', 'library(stats)', 'Load stats.'),
                          },
                          {
                            name: 'Data',
                            code: 'x <- rnorm(8)',
                            explanation: cellExplain('Data', 'x <- rnorm(8)', 'Make data.'),
                          },
                          {
                            name: 'Test',
                            code: 't.test(x)',
                            explanation: cellExplain('Test', 't.test(x)', 'Run the test.'),
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Create a T-test project' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'Updated the project.')
        assert.ok(result.writes.includes('cello.json'))
      }
      assert.equal(calls, 1)
      const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
        cells: { name: string; code: string; explanation?: string }[]
      }
      assert.deepEqual(
        manifest.cells.map((cell) => cell.name),
        ['Libraries', 'Data', 'Test'],
      )
      for (const cell of manifest.cells) {
        assert.match(cell.code, /library|rnorm|t\.test/)
        assert.equal(cell.code.includes('## Purpose'), false)
        assert.match(cell.explanation ?? '', /## Checks/)
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('refuses extra explanation files, then updates the open project', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-extra-files-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role?: string; content?: string }[]
      }
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_md',
                      type: 'function',
                      function: {
                        name: 'write_project_file',
                        arguments: JSON.stringify({
                          path: 't_test_explanation.md',
                          contents: '# T-test Explanation\n\nA T-test compares two groups.\n',
                        }),
                      },
                    },
                    {
                      id: 'call_r',
                      type: 'function',
                      function: {
                        name: 'write_project_file',
                        arguments: JSON.stringify({
                          path: 't_test_explanation.R',
                          contents:
                            '# T-test Explanation\n\n## Purpose\nThis script explains the T-test.\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const toolText = (body.messages ?? [])
        .filter((message) => message.role === 'tool')
        .map((message) => message.content ?? '')
        .join('\n')
      assert.match(toolText, /apply_project_structure only|invent extra files|task code/)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'Libraries',
                            code: 'library(stats)',
                            explanation: cellExplain('Libraries', 'library(stats)', 'Load stats.'),
                          },
                          {
                            name: 'Data',
                            code: 'x <- rnorm(8)',
                            explanation: cellExplain('Data', 'x <- rnorm(8)', 'Make data.'),
                          },
                          {
                            name: 'Test',
                            code: 't.test(x)',
                            explanation: cellExplain('Test', 't.test(x)', 'Run the test.'),
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Create a T-test project' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'Updated the project.')
        assert.ok(result.writes.includes('cello.json'))
        assert.ok(result.writes.includes('analysis.R'))
        assert.ok(result.writes.includes('.cello/ui.json'))
      }
      assert.equal(calls, 2)
      await assert.rejects(() => readFile(path.join(root, 't_test_explanation.md'), 'utf8'))
      await assert.rejects(() => readFile(path.join(root, 't_test_explanation.R'), 'utf8'))
      const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
        cells: { name: string; code: string; explanation?: string }[]
      }
      assert.deepEqual(
        manifest.cells.map((cell) => cell.name),
        ['Libraries', 'Data', 'Test'],
      )
      const ui = JSON.parse(await readFile(path.join(root, '.cello', 'ui.json'), 'utf8')) as {
        flowMermaid?: string
      }
      assert.equal(typeof ui.flowMermaid, 'string')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('lets a create apply structure without listing, reading, or retrying refused writes', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-create-rounds-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const applyStep = {
      name: 'apply_project_structure',
      arguments: JSON.stringify({
        mode: 'replace',
        language: 'r',
        cells: [
          {
            name: 'Libraries',
            code: 'library(stats)',
            explanation: cellExplain('Libraries', 'library(stats)', 'Load stats.'),
          },
          {
            name: 'Data',
            code: 'x <- rnorm(8)',
            explanation: cellExplain('Data', 'x <- rnorm(8)', 'Make data.'),
          },
          {
            name: 'Test',
            code: 't.test(x)',
            explanation: cellExplain('Test', 't.test(x)', 'Run the test.'),
          },
        ],
      }),
    }

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: { function?: { name?: string } }[]
        messages?: { role?: string; content?: string }[]
      }
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name)
      assert.deepEqual(toolNames, ['apply_project_structure'])
      if (calls === 0) {
        const system = body.messages?.find((message) => message.role === 'system')?.content ?? ''
        assert.match(system, /Open project files:/)
        assert.match(system, /cello\.json/)
      }
      calls += 1
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_list',
                      type: 'function',
                      function: { name: 'list_project_files', arguments: '{}' },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (calls > 2) throw new Error('Create should stop after apply_project_structure')
      const toolText = (body.messages ?? [])
        .filter((message) => message.role === 'tool')
        .map((message) => message.content ?? '')
        .join('\n')
      assert.match(toolText, /apply_project_structure only/)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: applyStep,
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Create a T-test project' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'Updated the project.')
        assert.ok(result.writes.includes('cello.json'))
        assert.ok(result.writes.includes('analysis.R'))
        assert.ok(result.writes.includes('.cello/ui.json'))
      }
      assert.equal(calls, 2)
      await assert.rejects(() => readFile(path.join(root, 't_test_explanation.md'), 'utf8'))
      const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
        cells: { name: string }[]
      }
      assert.deepEqual(
        manifest.cells.map((cell) => cell.name),
        ['Libraries', 'Data', 'Test'],
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('finishes a delayed create before the turn timeout', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-create-timeout-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 40))
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: { function?: { name?: string } }[]
      }
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name)
      const inspecting = toolNames.includes('list_project_files')
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: `call_${calls}`,
                    type: 'function',
                    function: inspecting
                      ? { name: 'list_project_files', arguments: '{}' }
                      : {
                          name: 'apply_project_structure',
                          arguments: JSON.stringify({
                            mode: 'replace',
                            language: 'r',
                            cells: [
                              {
                                name: 'Libraries',
                                code: 'library(stats)',
                                explanation: cellExplain('Libraries', 'library(stats)', 'Load stats.'),
                              },
                              {
                                name: 'Data',
                                code: 'x <- rnorm(8)',
                                explanation: cellExplain('Data', 'x <- rnorm(8)', 'Make data.'),
                              },
                              {
                                name: 'Test',
                                code: 't.test(x)',
                                explanation: cellExplain('Test', 't.test(x)', 'Run the test.'),
                              },
                            ],
                          }),
                        },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const started = Date.now()
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Create a T-test project' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
        timeoutMs: 120,
      })
      assert.equal(result.ok, true, result.ok ? '' : result.error)
      if (result.ok) {
        assert.equal(result.text, 'Updated the project.')
        assert.ok(result.writes.includes('cello.json'))
      }
      assert.equal(calls, 1)
      assert.ok(Date.now() - started < 120)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('stops with a clear error after the file-tool round limit', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn, AI_AGENT_MAX_TOOL_ROUNDS, AI_AGENT_MAX_TOTAL_ROUNDS } =
      await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')
    assert.equal(AI_AGENT_MAX_TOOL_ROUNDS, 8)
    assert.equal(AI_AGENT_MAX_TOTAL_ROUNDS, 16)

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-round-limit-'))
    dirs.push(root)
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')

    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_list',
                    type: 'function',
                    function: { name: 'list_project_files', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Keep listing files' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, false)
      if (!result.ok) {
        assert.match(result.error, new RegExp(`${AI_AGENT_MAX_TOTAL_ROUNDS} file-tool rounds`))
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('stops a hung turn with a timeout message', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn, AI_AGENT_TIMEOUT_MESSAGE } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-timeout-'))
    dirs.push(root)
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')

    const originalFetch = globalThis.fetch
    globalThis.fetch = (() => new Promise(() => undefined)) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Create a T-test project' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
        timeoutMs: 40,
      })
      assert.equal(result.ok, false)
      if (!result.ok) assert.match(result.error, new RegExp(AI_AGENT_TIMEOUT_MESSAGE))
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('finishes the Mac explain-script create after chat text instead of stopping', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-mac-create-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: { function?: { name?: string } }[]
        tool_choice?: { function?: { name?: string } }
        messages?: { role?: string; content?: string }[]
      }
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name)
      assert.deepEqual(toolNames, ['apply_project_structure'])
      assert.equal(body.tool_choice?.function?.name, 'apply_project_structure')
      if (calls === 1) {
        const system = body.messages?.find((message) => message.role === 'system')?.content ?? ''
        assert.match(system, /Open project files:/)
        assert.match(system, /cello\.json/)
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'A T-test compares two group means.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'Libraries',
                            code: 'library(stats)',
                            explanation: cellExplain('Libraries', 'library(stats)', 'Load stats.'),
                          },
                          {
                            name: 'Data',
                            code: 'x <- rnorm(8)',
                            explanation: cellExplain('Data', 'x <- rnorm(8)', 'Make data.'),
                          },
                          {
                            name: 'Test',
                            code: 't.test(x)',
                            explanation: cellExplain('Test', 't.test(x)', 'Run the test.'),
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'create a script that explains the T-test for me' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true, result.ok ? '' : result.error)
      if (result.ok) {
        assert.equal(result.text, 'Updated the project.')
        assert.ok(result.writes.includes('cello.json'))
        assert.ok(result.writes.includes('analysis.R'))
        assert.ok(result.writes.includes('.cello/ui.json'))
      }
      assert.equal(calls, 2)
      const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
        cells: { name: string; code: string }[]
      }
      assert.deepEqual(
        manifest.cells.map((cell) => cell.name),
        ['Libraries', 'Data', 'Test'],
      )
      assert.match(await readFile(path.join(root, 'analysis.R'), 'utf8'), /t\.test/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('treats try again after a create as a create and does not list for 16 rounds', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-try-again-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        tools?: { function?: { name?: string } }[]
        tool_choice?: { function?: { name?: string } }
      }
      const toolNames = (body.tools ?? []).map((tool) => tool.function?.name)
      assert.deepEqual(toolNames, ['apply_project_structure'])
      assert.equal(body.tool_choice?.function?.name, 'apply_project_structure')
      if (calls > 1) throw new Error('try again should apply once and stop')
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'Data',
                            code: 'class1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)',
                            explanation: cellExplain('Data', 'class1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)', 'Make data.'),
                          },
                          {
                            name: 'Statistical test',
                            code: 't.test(class1_scores, class2_scores)',
                            explanation: cellExplain('Statistical test', 't.test(class1_scores, class2_scores)', 'Run the test.'),
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          {
            role: 'user',
            content: 'create a script that explains the T-test for me',
          },
          {
            role: 'assistant',
            content: 'Agent stopped: the create did not update the project.',
          },
          { role: 'user', content: 'try again' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        priorPrompt: 'create a script that explains the T-test for me',
        fs: nodeFs(),
      })
      assert.equal(result.ok, true, result.ok ? '' : result.error)
      if (result.ok) assert.equal(result.text, 'Updated the project.')
      assert.equal(calls, 1)
      assert.match(await readFile(path.join(root, 'analysis.R'), 'utf8'), /t\.test/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('retries apply_project_structure after a refused explanation-only create', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-explain-apply-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role?: string; content?: string }[]
      }
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_explain',
                      type: 'function',
                      function: {
                        name: 'apply_project_structure',
                        arguments: JSON.stringify({
                          mode: 'replace',
                          language: 'r',
                          cells: [
                            {
                              name: 'T-test explanation',
                              code: '# T-test Explanation\n\n## Purpose\nThis script explains the T-test.\n',
                              explanation: '## Purpose\n\nExplain the T-test.\n',
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const toolText = (body.messages ?? [])
        .filter((message) => message.role === 'tool')
        .map((message) => message.content ?? '')
        .join('\n')
      assert.match(toolText, /task code/)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'Libraries',
                            code: 'library(stats)',
                            explanation: cellExplain('Libraries', 'library(stats)', 'Load stats.'),
                          },
                          {
                            name: 'Test',
                            code: 't.test(c(1, 2, 3), c(4, 5, 6))',
                            explanation: cellExplain('Test', 't.test(c(1, 2, 3), c(4, 5, 6))', 'Run the test.'),
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'create a script that explains the T-test for me' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true, result.ok ? '' : result.error)
      assert.equal(calls, 2)
      assert.match(await readFile(path.join(root, 'analysis.R'), 'utf8'), /t\.test/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('retries the Mac T-test create after markdown-only cells and writes task code', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-ttest-markdown-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await writeFile(path.join(root, 'analysis.R'), '# %% Untitled\n\n', 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role?: string; content?: string }[]
        tools?: { function?: { name?: string } }[]
        tool_choice?: { function?: { name?: string } }
      }
      assert.deepEqual(
        (body.tools ?? []).map((tool) => tool.function?.name),
        ['apply_project_structure'],
      )
      assert.equal(body.tool_choice?.function?.name, 'apply_project_structure')
      if (calls === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_markdown',
                      type: 'function',
                      function: {
                        name: 'apply_project_structure',
                        arguments: JSON.stringify({
                          mode: 'replace',
                          language: 'r',
                          cells: [
                            {
                              name: 'T-test explanation',
                              code: '## Purpose\n\nThis script explains the T-test.\n\n## Checks\n\nRead the explanation.\n',
                              explanation: '## Purpose\n\nExplain the T-test.\n',
                            },
                          ],
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const toolText = (body.messages ?? [])
        .filter((message) => message.role === 'tool')
        .map((message) => message.content ?? '')
        .join('\n')
      assert.match(toolText, /Each generated cell must contain the task code/)
      assert.match(toolText, /Put Explain markdown in explanation, not in the cell body/)
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'call_apply',
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'Data',
                            code: 'class1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)',
                            explanation: cellExplain('Data', 'class1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)', 'Make two score vectors.'),
                          },
                          {
                            name: 'Statistical test',
                            code: 't.test(class1_scores, class2_scores)',
                            explanation: cellExplain('Statistical test', 't.test(class1_scores, class2_scores)', 'Run the T-test.'),
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'create a script that explains the T-test for me.' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true, result.ok ? '' : result.error)
      if (result.ok) assert.equal(result.text, 'Updated the project.')
      assert.equal(calls, 2)
      const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
        cells: { name: string; code: string; explanation?: string }[]
      }
      assert.equal(manifest.cells.length, 2)
      assert.match(manifest.cells[0]?.code ?? '', /class1_scores/)
      assert.match(manifest.cells[1]?.code ?? '', /t\.test/)
      assert.match(manifest.cells[1]?.explanation ?? '', /Purpose/)
      assert.equal((manifest.cells[1]?.code ?? '').includes('## Purpose'), false)
      assert.match(await readFile(path.join(root, 'analysis.R'), 'utf8'), /t\.test/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('does not write a canned T-test when markdown-only apply keeps being refused', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-ttest-no-canned-'))
    dirs.push(root)
    const beforeManifest = emptyManifestText('r')
    const beforeScript = '# %% Untitled\n\n'
    await writeFile(path.join(root, 'cello.json'), beforeManifest, 'utf8')
    await writeFile(path.join(root, 'analysis.R'), beforeScript, 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: `call_markdown_${calls}`,
                    type: 'function',
                    function: {
                      name: 'apply_project_structure',
                      arguments: JSON.stringify({
                        mode: 'replace',
                        language: 'r',
                        cells: [
                          {
                            name: 'T-test explanation',
                            code: '## Purpose\n\nThis script explains the T-test.\n',
                            explanation: 'Markdown only.',
                          },
                        ],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'create a script that explains the T-test for me.' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, false)
      if (!result.ok) {
        assert.match(result.error, /the create did not update the project/)
        assert.match(result.error, /Each generated cell must contain the task code/)
        assert.match(result.error, /Put Explain markdown in explanation, not in the cell body/)
      }
      assert.ok(calls >= 2)
      assert.equal(await readFile(path.join(root, 'cello.json'), 'utf8'), beforeManifest)
      assert.equal(await readFile(path.join(root, 'analysis.R'), 'utf8'), beforeScript)
      assert.equal((await readFile(path.join(root, 'analysis.R'), 'utf8')).includes('t.test'), false)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
