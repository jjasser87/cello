import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import type { AiProjectFs, DiskEntry } from './aiProjectFiles.ts'
import {
  appendAgentHistoryEntry,
  captureAgentProjectFiles,
  keepAgentHistoryEntries,
  keepAgentHistoryOnOpen,
  withoutOpenProjectHistorySeed,
  laterAgentHistoryCount,
  loadAgentHistory,
  parseAgentHistory,
  projectFilesAreBlankUntitled,
  projectFilesHaveRunnableCode,
  recallAgentChatSession,
  recallAgentUiSession,
  rememberAgentChatSession,
  rememberAgentUiSession,
  restoreAgentProjectFiles,
  revertAgentHistory,
  startNewAgentChat,
  saveAgentHistory,
  stringifyAgentHistory,
  visibleAgentTurn,
} from './aiAgentChat.ts'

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
  const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-history-'))
  dirs.push(root)
  await mkdir(path.join(root, '.cello'), { recursive: true })
  await writeFile(
    path.join(root, 'cello.json'),
    `${JSON.stringify({ format: 'cello-project', version: 2, language: 'r', scriptPath: 'analysis.R', cells: [] }, null, 2)}\n`,
    'utf8',
  )
  await writeFile(path.join(root, 'analysis.R'), 'x <- 1\n', 'utf8')
  await writeFile(path.join(root, '.cello', 'ui.json'), '{ "version": 1 }\n', 'utf8')
  return root
}

describe('Agent project History', () => {
  it('keeps prior AI-created files so Revert can restore them', () => {
    const first = {
      id: 'h1',
      timestamp: 2,
      prompt: 'Create a T-test project',
      reply: 'Updated the project.',
      files: { 'cello.json': '{"cells":["t"]}', 'analysis.R': 't.test(x)\n' },
    }
    const second = {
      id: 'h2',
      timestamp: 4,
      prompt: 'Add a plot cell',
      reply: 'Updated the project.',
      files: { 'cello.json': '{"cells":["t","plot"]}', 'analysis.R': 't.test(x)\nplot(x)\n' },
    }
    const entries = appendAgentHistoryEntry(appendAgentHistoryEntry([], first), second)
    assert.equal(entries.length, 2)
    assert.equal(laterAgentHistoryCount(entries, 'h1'), 1)

    const reverted = revertAgentHistory(entries, 'h1')
    assert.deepEqual(
      reverted.map((entry) => entry.id),
      ['h1'],
    )
    assert.equal(reverted[0]?.files['analysis.R'], 't.test(x)\n')
    assert.equal(laterAgentHistoryCount(reverted, 'h1'), 0)
  })

  it('keeps prior History when a failed turn would save an empty list', () => {
    const prior = [
      {
        id: 'h1',
        timestamp: 2,
        prompt: 'Create a T-test project',
        reply: 'Updated the project.',
        files: { 'analysis.R': 't.test(x)\n' },
      },
    ]
    assert.deepEqual(keepAgentHistoryEntries([], prior), prior)
    assert.equal(keepAgentHistoryEntries(prior, []).length, 1)
  })

  it('does not seed History when a folder opens with no Agent History', () => {
    const files = { 'cello.json': '{"cells":["t"]}', 'analysis.R': 't.test(x)\n' }
    assert.deepEqual(keepAgentHistoryOnOpen([], [], files, 3), [])
    const seeded = [
      {
        id: 'h-open',
        timestamp: 1,
        prompt: 'Open project',
        reply: 'Project files on disk.',
        files,
      },
    ]
    assert.deepEqual(withoutOpenProjectHistorySeed(seeded), [])
    assert.deepEqual(keepAgentHistoryOnOpen(seeded, [], files, 4), [])
  })

  it('does not append History when the AI-created files are unchanged', () => {
    const files = { 'cello.json': '{}', 'analysis.R': 'x <- 1\n' }
    const first = appendAgentHistoryEntry([], {
      timestamp: 1,
      prompt: 'Create cells',
      reply: 'Updated the project.',
      files,
    })
    const again = appendAgentHistoryEntry(first, {
      timestamp: 2,
      prompt: 'Explain the project',
      reply: 'It has one cell.',
      files,
    })
    assert.equal(again.length, 1)
  })

  it('persists project snapshots, not a chat transcript', async () => {
    const root = await makeProject()
    const files = await captureAgentProjectFiles(root, nodeFs())
    const session = {
      lastTurn: {
        prompt: 'Create cells',
        reply: 'Updated the project.',
        timestamp: 2,
      },
      entries: appendAgentHistoryEntry([], {
        timestamp: 2,
        prompt: 'Create cells',
        reply: 'Updated the project.',
        files,
      }),
    }
    const saved = await saveAgentHistory(root, session, nodeFs())
    assert.equal(saved.ok, true)
    const onDisk = await readFile(path.join(root, '.cello', 'agent.json'), 'utf8')
    assert.match(onDisk, /"version": 2/)
    assert.match(onDisk, /Create cells/)
    assert.match(onDisk, /analysis\.R/)
    assert.equal(onDisk.includes('"thread"'), false)
    const loaded = await loadAgentHistory(root, nodeFs())
    assert.equal(loaded.lastTurn?.prompt, 'Create cells')
    assert.equal(loaded.entries.length, 1)
    assert.equal(loaded.entries[0]?.files['analysis.R'], 'x <- 1\n')
    assert.deepEqual(parseAgentHistory(JSON.parse(stringifyAgentHistory(session))).lastTurn, session.lastTurn)
  })

  it('restores an earlier AI-created project state', async () => {
    const root = await makeProject()
    const firstFiles = await captureAgentProjectFiles(root, nodeFs())
    await writeFile(path.join(root, 'analysis.R'), 'x <- 99\n', 'utf8')
    await writeFile(
      path.join(root, 'cello.json'),
      `${JSON.stringify({ format: 'cello-project', version: 2, language: 'r', scriptPath: 'analysis.R', cells: [{ name: 'Later' }] }, null, 2)}\n`,
      'utf8',
    )
    const restored = await restoreAgentProjectFiles(root, firstFiles, nodeFs())
    assert.equal(restored.ok, true)
    assert.equal(await readFile(path.join(root, 'analysis.R'), 'utf8'), 'x <- 1\n')
    const manifest = JSON.parse(await readFile(path.join(root, 'cello.json'), 'utf8')) as {
      cells: unknown[]
    }
    assert.deepEqual(manifest.cells, [])
  })

  it('migrates a legacy chat transcript to the last turn only', () => {
    const parsed = parseAgentHistory({
      version: 1,
      thread: [
        { id: 'g', role: 'agent', text: 'Ask about this project.', timestamp: 1 },
        { id: 'u1', role: 'user', text: 'Create a T-test project', timestamp: 2 },
        { id: 'a1', role: 'agent', text: 'Updated the project.', timestamp: 3 },
        { id: 'u2', role: 'user', text: 'How do you get instructions?', timestamp: 4 },
        { id: 'a2', role: 'agent', text: 'From the system prompt.', timestamp: 5 },
      ],
    })
    assert.equal(parsed.lastTurn?.prompt, 'How do you get instructions?')
    assert.equal(parsed.lastTurn?.reply, 'From the system prompt.')
    assert.equal(parsed.entries.length, 0)
  })

  it('shows the browsed History turn, otherwise the last prompt and reply', () => {
    const entries = [
      {
        id: 'h1',
        timestamp: 2,
        prompt: 'Create cells',
        reply: 'Updated the project.',
        files: { 'analysis.R': 'x <- 1\n' },
      },
      {
        id: 'h2',
        timestamp: 4,
        prompt: 'Add a plot',
        reply: 'Updated the project.',
        files: { 'analysis.R': 'plot(x)\n' },
      },
    ]
    const lastTurn = { prompt: 'What did you change?', reply: 'The plot cell.', timestamp: 6 }
    assert.deepEqual(visibleAgentTurn(lastTurn, entries, 'h2'), lastTurn)
    assert.equal(visibleAgentTurn(lastTurn, entries, 'h1')?.prompt, 'Create cells')
    assert.equal(visibleAgentTurn(lastTurn, entries, null)?.reply, 'The plot cell.')
  })

  it('keeps Agent working status and the latest turn across a helper switch', () => {
    const session = {
      lastTurn: {
        prompt: 'try again',
        reply: 'Agent stopped after 16 file-tool rounds.',
        timestamp: 2,
      },
      entries: [
        {
          id: 'h1',
          timestamp: 1,
          prompt: 'Open project',
          reply: 'Project files on disk.',
          files: { 'analysis.R': 't.test(x)\n' },
        },
      ],
    }
    rememberAgentChatSession('/tmp/AITest', session)
    rememberAgentUiSession('/tmp/AITest', {
      pendingPrompt: 'try again',
      busy: true,
      working: { phase: 'thinking' },
    })
    assert.equal(recallAgentChatSession('/tmp/AITest')?.lastTurn?.prompt, 'try again')
    assert.equal(recallAgentUiSession('/tmp/AITest')?.working?.phase, 'thinking')
    assert.equal(recallAgentUiSession('/tmp/AITest')?.busy, true)
    rememberAgentUiSession('/tmp/AITest', {
      pendingPrompt: null,
      busy: false,
      working: null,
    })
    assert.equal(recallAgentChatSession('/tmp/AITest')?.lastTurn?.reply, 'Agent stopped after 16 file-tool rounds.')
  })

  it('does not replace a T-test History snapshot with a blank Untitled snapshot when the folder opens', () => {
    const tTestFiles = {
      'cello.json': JSON.stringify({
        format: 'cello-project',
        version: 2,
        language: 'r',
        scriptPath: 'analysis.R',
        cells: [
          { name: 'Data', code: 'class1_scores <- c(85, 90, 78, 92, 88)' },
          { name: 'Statistical test', code: 't.test(class1_scores, class2_scores)' },
        ],
      }),
      'analysis.R':
        '# %% Data\nclass1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)\n\n# %% Statistical test\nt.test(class1_scores, class2_scores)\n',
    }
    const untitledFiles = {
      'cello.json': JSON.stringify({
        format: 'cello-project',
        version: 2,
        language: 'r',
        scriptPath: 'analysis.R',
        cells: [{ name: 'Untitled', code: '' }],
      }),
      'analysis.R': '# %% Untitled\n\n',
    }
    const tTestHistory = [
      {
        id: 'h-ttest',
        timestamp: 1,
        prompt: 'Create a T-test project',
        reply: 'Updated the project.',
        files: tTestFiles,
      },
    ]
    const untitledHistory = [
      {
        id: 'h-untitled',
        timestamp: 2,
        prompt: 'Create a T-test project',
        reply: 'Updated the project.',
        files: untitledFiles,
      },
    ]
    const keptDisk = keepAgentHistoryOnOpen(tTestHistory, untitledHistory, untitledFiles, 3)
    assert.equal(keptDisk[0]?.files['analysis.R']?.includes('t.test'), true)
    const keptSession = keepAgentHistoryOnOpen(untitledHistory, tTestHistory, untitledFiles, 4)
    assert.equal(keptSession[0]?.files['analysis.R']?.includes('t.test'), true)
    const keptSessionOnly = keepAgentHistoryOnOpen([], tTestHistory, untitledFiles, 5)
    assert.equal(keptSessionOnly[0]?.id, 'h-ttest')
  })

  it('treats the uploaded T-test History snapshot as restorable project code', async () => {
    const snapshot = {
      'cello.json': JSON.stringify({
        format: 'cello-project',
        version: 2,
        language: 'r',
        scriptPath: 'analysis.R',
        cells: [
          { name: 'Data', code: 'class1_scores <- c(85, 90, 78, 92, 88)' },
          { name: 'Statistical test', code: 't.test(class1_scores, class2_scores)' },
        ],
      }),
      'analysis.R':
        '# %% Data\nclass1_scores <- c(85, 90, 78, 92, 88)\nclass2_scores <- c(80, 85, 84, 90, 82)\n\n# %% Statistical test\nt.test(class1_scores, class2_scores)\n',
    }
    assert.equal(projectFilesHaveRunnableCode(snapshot), true)
    assert.equal(
      projectFilesAreBlankUntitled({
        'cello.json': JSON.stringify({
          format: 'cello-project',
          version: 2,
          language: 'r',
          scriptPath: 'analysis.R',
          cells: [{ name: 'Untitled', code: '' }],
        }),
        'analysis.R': '# %% Untitled\n',
      }),
      true,
    )
    const root = await makeProject()
    const restored = await restoreAgentProjectFiles(root, snapshot, nodeFs())
    assert.equal(restored.ok, true)
    assert.match(await readFile(path.join(root, 'analysis.R'), 'utf8'), /t\.test/)
  })

  it('starts a new Agent chat with a History snapshot and keeps older entries', () => {
    const files = { 'analysis.R': 't.test(x)\n', 'cello.json': '{"cells":["t"]}' }
    const prior = [
      {
        id: 'h1',
        timestamp: 1,
        prompt: 'Open project',
        reply: 'Project files on disk.',
        files,
      },
    ]
    const skipped = appendAgentHistoryEntry(prior, {
      timestamp: 8,
      prompt: 'same files',
      reply: 'No change.',
      files,
    })
    assert.equal(skipped.length, 1)
    const next = startNewAgentChat(prior, files, 9)
    assert.equal(next.lastTurn, null)
    assert.equal(next.entries.length, 2)
    assert.equal(next.entries[0]?.id, 'h1')
    assert.equal(next.entries[1]?.prompt, 'New chat')
    assert.equal(next.entries[1]?.files['analysis.R'], 't.test(x)\n')
    assert.equal(visibleAgentTurn(next.lastTurn, next.entries, next.entries[1]?.id ?? null), null)
  })

  it('keeps the in-session History when the Agent panel remounts', () => {
    const session = {
      lastTurn: { prompt: 'Create cells', reply: 'Updated the project.', timestamp: 2 },
      entries: [
        {
          id: 'h1',
          timestamp: 2,
          prompt: 'Create cells',
          reply: 'Updated the project.',
          files: { 'analysis.R': 'x <- 1\n' },
        },
      ],
    }
    rememberAgentChatSession(null, session)
    assert.equal(recallAgentChatSession(null)?.lastTurn?.prompt, 'Create cells')
    assert.equal(recallAgentChatSession(null)?.entries[0]?.files['analysis.R'], 'x <- 1\n')
  })
})
