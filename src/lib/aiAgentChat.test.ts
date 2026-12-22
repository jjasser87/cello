import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import type { AiProjectFs, DiskEntry } from './aiProjectFiles.ts'
import {
  agentChatTurns,
  agentGreetingMessage,
  createAgentChatMessage,
  laterAgentChatTurnCount,
  loadAgentChatThread,
  parseAgentChatThread,
  recallAgentChatSession,
  rememberAgentChatSession,
  returnAgentChatToTurn,
  saveAgentChatThread,
  stringifyAgentChat,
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

describe('Agent chat history', () => {
  it('lists prior turns and returns to an earlier turn', () => {
    const greeting = agentGreetingMessage(true, 1)
    const firstUser = { ...createAgentChatMessage('user', 'Create a T-test project', 2), id: 'u1' }
    const firstAgent = { ...createAgentChatMessage('agent', 'Updated the project.', 3), id: 'a1' }
    const secondUser = { ...createAgentChatMessage('user', 'How do you get instructions?', 4), id: 'u2' }
    const secondAgent = { ...createAgentChatMessage('agent', 'From the system prompt.', 5), id: 'a2' }
    const thread = [greeting, firstUser, firstAgent, secondUser, secondAgent]

    const turns = agentChatTurns(thread)
    assert.equal(turns.length, 2)
    assert.equal(turns[0]?.id, 'u1')
    assert.equal(turns[1]?.preview.includes('instructions'), true)
    assert.equal(laterAgentChatTurnCount(thread, 'u1'), 1)

    const returned = returnAgentChatToTurn(thread, 'u1')
    assert.deepEqual(
      returned.map((message) => message.id),
      ['chat_greeting', 'u1', 'a1'],
    )
    assert.equal(laterAgentChatTurnCount(returned, 'u1'), 0)
  })

  it('persists the thread with the open project folder', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'cello-ai-chat-'))
    dirs.push(root)
    await mkdir(path.join(root, '.cello'), { recursive: true })
    const thread = [
      agentGreetingMessage(true, 1),
      { ...createAgentChatMessage('user', 'Create cells', 2), id: 'u1' },
      { ...createAgentChatMessage('agent', 'Updated the project.', 3), id: 'a1' },
    ]
    const saved = await saveAgentChatThread(root, thread, nodeFs())
    assert.equal(saved.ok, true)
    const onDisk = await readFile(path.join(root, '.cello', 'agent.json'), 'utf8')
    assert.match(onDisk, /Create cells/)
    const loaded = await loadAgentChatThread(root, nodeFs())
    assert.deepEqual(
      loaded.map((message) => message.text),
      thread.map((message) => message.text),
    )
    assert.deepEqual(parseAgentChatThread(JSON.parse(stringifyAgentChat(thread))), thread)
  })

  it('keeps the in-session thread when the Agent panel remounts', () => {
    const thread = [
      agentGreetingMessage(false, 1),
      { ...createAgentChatMessage('user', 'How do you get instructions?', 2), id: 'u1' },
      { ...createAgentChatMessage('agent', 'From the system prompt.', 3), id: 'a1' },
    ]
    rememberAgentChatSession(null, thread)
    assert.deepEqual(
      recallAgentChatSession(null)?.map((message) => message.text),
      thread.map((message) => message.text),
    )
  })
})
