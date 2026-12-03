import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  emptyEnvByLanguage,
  envForLanguage,
  resolveEnvDisplayLanguage,
  withLanguageEnv,
  withLanguageEnvBatch,
} from './envByLanguage.ts'
import type { EnvBinding } from '../types.ts'

const rEnv: EnvBinding[] = [{ name: 'truth', kind: 'object', preview: '<df>' }]
const pyEnv: EnvBinding[] = [{ name: 'baseline', kind: 'object', preview: '<df>' }]

describe('envByLanguage', () => {
  it('starts empty per language', () => {
    assert.deepEqual(emptyEnvByLanguage(), {})
    assert.deepEqual(envForLanguage(undefined, 'r'), [])
  })

  it('keeps R bindings when Python overwrites the displayed env', () => {
    const afterR = withLanguageEnv(undefined, 'r', rEnv)
    assert.deepEqual(afterR.env, rEnv)
    assert.deepEqual(afterR.envByLanguage.r, rEnv)

    // Polyglot handoff: Python runs next — UI followed the last language…
    const afterPy = withLanguageEnv(afterR.envByLanguage, 'python', pyEnv)
    assert.deepEqual(afterPy.env, pyEnv)
    // …but R's cache must survive so selecting an R cell restores it.
    assert.deepEqual(afterPy.envByLanguage.r, rEnv)
    assert.deepEqual(afterPy.envByLanguage.python, pyEnv)
  })

  it('redisplays R env when selecting an R cell after Python ran', () => {
    const afterPy = withLanguageEnv(
      withLanguageEnv(undefined, 'r', rEnv).envByLanguage,
      'python',
      pyEnv,
    )
    const selectedR = withLanguageEnv(
      afterPy.envByLanguage,
      'r',
      envForLanguage(afterPy.envByLanguage, 'r'),
      'r',
    )
    assert.deepEqual(selectedR.env, rEnv)
    assert.deepEqual(selectedR.envByLanguage.python, pyEnv)
  })

  it('batches Run-all snapshots without dropping earlier languages', () => {
    const batch = withLanguageEnvBatch(
      undefined,
      [
        { language: 'r', env: rEnv },
        { language: 'python', env: pyEnv },
        { language: 'julia', env: [{ name: 'boot', kind: 'object', preview: '<list>' }] },
        { language: 'r', env: [...rEnv, { name: 'scores', kind: 'object', preview: '<df>' }] },
      ],
      'r',
    )
    assert.equal(batch.env.some((b) => b.name === 'scores'), true)
    assert.deepEqual(batch.envByLanguage.python, pyEnv)
    assert.equal(batch.envByLanguage.julia?.[0]?.name, 'boot')
  })

  it('resolves Env language for a unanimous Python stage group', () => {
    const cells = [
      { id: 'grp_py', kind: 'group' as const, language: undefined, parentId: null },
      { id: 'c1', kind: 'code' as const, language: 'python' as const, parentId: 'grp_py' },
      { id: 'c2', kind: 'code' as const, language: 'python' as const, parentId: 'grp_py' },
    ]
    assert.equal(resolveEnvDisplayLanguage(cells[0], cells, 'r'), 'python')
  })
})
