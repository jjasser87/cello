import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { ensureJsonlite, isJsonliteInstalled } from './ensureJsonlite.ts'
import { findRscript } from './findRscript.ts'

async function writeInstalledJsonlite(libDir: string): Promise<void> {
  const pkg = path.join(libDir, 'jsonlite')
  await mkdir(path.join(pkg, 'Meta'), { recursive: true })
  await writeFile(path.join(pkg, 'NAMESPACE'), 'export(fromJSON)\n')
  await writeFile(path.join(pkg, 'Meta', 'package.rds'), 'ok')
}

describe('isJsonliteInstalled', () => {
  it('rejects a jsonlite directory created before the package is loadable', async () => {
    const libDir = await mkdtemp(path.join(os.tmpdir(), 'cello-jsonlite-partial-'))
    await mkdir(path.join(libDir, 'jsonlite'), { recursive: true })
    assert.equal(await isJsonliteInstalled(libDir), false)
  })

  it('rejects a finished-looking tree while R still holds 00LOCK-jsonlite', async () => {
    const libDir = await mkdtemp(path.join(os.tmpdir(), 'cello-jsonlite-lock-'))
    await writeInstalledJsonlite(libDir)
    await mkdir(path.join(libDir, '00LOCK-jsonlite'))
    assert.equal(await isJsonliteInstalled(libDir), false)
  })

  it('accepts NAMESPACE plus Meta/package.rds with no install lock', async () => {
    const libDir = await mkdtemp(path.join(os.tmpdir(), 'cello-jsonlite-ready-'))
    await writeInstalledJsonlite(libDir)
    assert.equal(await isJsonliteInstalled(libDir), true)
  })
})

describe('ensureJsonlite', () => {
  it('returns without spawning Rscript when jsonlite is already complete', async () => {
    const libDir = await mkdtemp(path.join(os.tmpdir(), 'cello-jsonlite-skip-'))
    await writeInstalledJsonlite(libDir)
    await ensureJsonlite('/nonexistent/Rscript-must-not-run', libDir)
    assert.equal(await isJsonliteInstalled(libDir), true)
  })

  it('reinstalls when libDir only has a stub jsonlite DESCRIPTION', async (t) => {
    const rscript = await findRscript()
    if (!rscript) {
      t.skip('Rscript not available')
      return
    }
    const libDir = await mkdtemp(path.join(os.tmpdir(), 'cello-jsonlite-stub-'))
    await mkdir(path.join(libDir, 'jsonlite'), { recursive: true })
    await writeFile(
      path.join(libDir, 'jsonlite', 'DESCRIPTION'),
      'Package: jsonlite\nVersion: 0.0.0\n',
    )
    assert.equal(await isJsonliteInstalled(libDir), false)
    await ensureJsonlite(rscript, libDir)
    assert.equal(await isJsonliteInstalled(libDir), true)
  })
})
