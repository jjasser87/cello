import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findPython } from './findPython.ts'
import { PythonKernelProcess, resolvePythonKernelPaths } from './pythonKernelProcess.ts'
import { createKernelSession } from './rKernelHost.ts'

const python = await findPython({ override: null })

describe('kernel process shutdown', () => {
  it(
    'shutdown kills the worker; next eval starts a fresh process',
    {
      skip: !python,
    },
    async () => {
      const kernel = new PythonKernelProcess(resolvePythonKernelPaths())
      try {
        await kernel.eval('x = 1', 'boot')
        assert.equal(kernel.status().available, true)

        await kernel.shutdown({ graceMs: 500 })
        // Second shutdown is a no-op.
        await kernel.shutdown()

        // New worker — prior in-memory state is gone.
        const lost = await kernel.eval('x', 'after-shutdown')
        assert.match(String(lost.error ?? ''), /name ['"]x['"] is not defined|NameError/)
        const ok = await kernel.eval('2 + 2', 'fresh')
        assert.equal(ok.error, undefined, ok.error)
      } finally {
        await kernel.shutdown({ graceMs: 500 })
      }
    },
  )

  it('session.shutdown stops every process kernel', async () => {
    const session = createKernelSession({ authToken: null })
    try {
      if (python) {
        await session.setLanguage('python')
        assert.equal(session.status().language, 'python')
      }
      await session.shutdown({ graceMs: 500 })
      // Idle session shutdown must not throw.
      await session.shutdown()
    } finally {
      session.stop()
    }
  })
})
