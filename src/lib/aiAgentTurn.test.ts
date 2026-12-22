import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import type { AiProjectFs } from './aiProjectFiles.ts'
import type { DiskEntry } from './aiProjectFiles.ts'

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
      const toolMsg = body.messages?.find((m) => m.role === 'tool')
      assert.match(String(toolMsg?.content ?? ''), /Wrote analysis\.R/)
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Updated analysis.R on disk.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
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
        assert.equal(result.text, 'Updated analysis.R on disk.')
        assert.deepEqual(result.writes, ['analysis.R'])
      }
      assert.equal(await readFile(path.join(root, 'analysis.R'), 'utf8'), 'x <- 42\n')
      assert.equal(calls, 2)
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
      assert.deepEqual(phases, [
        'sent',
        'thinking',
        'tools:write_project_file',
        'thinking',
      ])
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

  it('allows more than eight tool rounds so a multi-cell write can finish', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn, AI_AGENT_MAX_TOOL_ROUNDS } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')
    assert.ok(AI_AGENT_MAX_TOOL_ROUNDS > 8)

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-rounds-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')
    await mkdir(path.join(root, '.cello'), { recursive: true })
    await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls <= 9) {
        const name = calls === 9 ? 'apply_project_structure' : 'list_project_files'
        const args =
          calls === 9
            ? {
                mode: 'replace',
                language: 'r',
                cells: [
                  {
                    name: 'Libraries',
                    code: 'library(stats)',
                    explanation: '## Purpose\n\nLoad stats.\n\n## Checks\n\nRun this cell.\n',
                  },
                  {
                    name: 'Data',
                    code: 'x <- rnorm(8)',
                    explanation: '## Purpose\n\nMake data.\n\n## Checks\n\nRun this cell.\n',
                  },
                  {
                    name: 'Test',
                    code: 't.test(x)',
                    explanation: '## Purpose\n\nRun the test.\n\n## Checks\n\nRun this cell.\n',
                  },
                ],
              }
            : {}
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
                      function: { name, arguments: JSON.stringify(args) },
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
          choices: [{ message: { content: 'Created three cells.' } }],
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
      if (result.ok) assert.equal(result.text, 'Created three cells.')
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

  it('stops with a clear error after the raised tool-round limit', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn, AI_AGENT_MAX_TOOL_ROUNDS } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')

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
        assert.match(result.error, new RegExp(`${AI_AGENT_MAX_TOOL_ROUNDS} file-tool rounds`))
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('does not count a successful apply_project_structure round against the limit', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn, AI_AGENT_MAX_TOOL_ROUNDS } = await import('./aiClient.ts')
    const { emptyManifestText } = await import('./aiProjectStructure.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-structure-rounds-'))
    dirs.push(root)
    await writeFile(path.join(root, 'cello.json'), emptyManifestText('r'), 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls < AI_AGENT_MAX_TOOL_ROUNDS) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: `call_list_${calls}`,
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
      if (calls === AI_AGENT_MAX_TOOL_ROUNDS) {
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
                              explanation: '## Purpose\n\nLoad stats.\n\n## Checks\n\nRun this cell.\n',
                            },
                            {
                              name: 'Test',
                              code: 't.test(rnorm(8))',
                              explanation: '## Purpose\n\nRun the test.\n\n## Checks\n\nRun this cell.\n',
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
      if (calls === AI_AGENT_MAX_TOOL_ROUNDS + 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_list_after_apply',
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
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: 'Wrote two cells.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Create a two-step project' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) assert.equal(result.text, 'Wrote two cells.')
      const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
        cells: { name: string; code: string; explanation?: string }[]
      }
      assert.deepEqual(
        manifest.cells.map((cell) => cell.name),
        ['Libraries', 'Test'],
      )
      for (const cell of manifest.cells) {
        assert.match(cell.code, /library|t\.test/)
        assert.equal(cell.code.includes('## Purpose'), false)
        assert.match(cell.explanation ?? '', /## Checks/)
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('finishes in text after the last allowed tool round writes the project', async () => {
    const { setAiKey } = await import('./aiSecrets.ts')
    const { completeAiAgentTurn, AI_AGENT_MAX_TOOL_ROUNDS } = await import('./aiClient.ts')
    setAiKey('openai', 'sk-web')

    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-last-write-'))
    dirs.push(root)
    await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')

    const originalFetch = globalThis.fetch
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls <= AI_AGENT_MAX_TOOL_ROUNDS) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: `call_write_${calls}`,
                      type: 'function',
                      function: {
                        name: 'write_project_file',
                        arguments: JSON.stringify({
                          path: 'analysis.R',
                          contents: `x <- ${calls}\n`,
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
          choices: [{ message: { content: 'Updated analysis.R.' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as typeof fetch

    try {
      const result = await completeAiAgentTurn({
        messages: [
          { role: 'system', content: 'Cello environment instructions' },
          { role: 'user', content: 'Update analysis.R' },
        ],
        project: { projectRoot: root, filesSource: 'disk' },
        fs: nodeFs(),
      })
      assert.equal(result.ok, true)
      if (result.ok) {
        assert.equal(result.text, 'Updated analysis.R.')
        assert.ok(result.writes.includes('analysis.R'))
      }
      assert.equal(
        await readFile(path.join(root, 'analysis.R'), 'utf8'),
        `x <- ${AI_AGENT_MAX_TOOL_ROUNDS}\n`,
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
