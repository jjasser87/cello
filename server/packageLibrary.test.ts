import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  getLibrarySnapshot,
  installLibraryPackage,
  isValidPackageSpec,
} from './packageLibrary.ts'

describe('isValidPackageSpec', () => {
  it('accepts CRAN-style R names and rejects injection', () => {
    assert.equal(isValidPackageSpec('r', 'ggplot2'), true)
    assert.equal(isValidPackageSpec('r', 'data.table'), true)
    assert.equal(isValidPackageSpec('r', 'ggplot2; rm -rf /'), false)
    assert.equal(isValidPackageSpec('r', '../evil'), false)
    assert.equal(isValidPackageSpec('r', ''), false)
  })

  it('accepts simple pip specs and version pins', () => {
    assert.equal(isValidPackageSpec('python', 'pandas'), true)
    assert.equal(isValidPackageSpec('python', 'scikit-learn'), true)
    assert.equal(isValidPackageSpec('python', 'requests==2.32.0'), true)
    assert.equal(isValidPackageSpec('python', 'pkg[extra]'), true)
    assert.equal(isValidPackageSpec('python', 'pandas && os.system'), false)
    assert.equal(isValidPackageSpec('python', 'x|y'), false)
  })

  it('accepts Julia identifiers', () => {
    assert.equal(isValidPackageSpec('julia', 'DataFrames'), true)
    assert.equal(isValidPackageSpec('julia', 'CSV'), true)
    assert.equal(isValidPackageSpec('julia', 'DataFrames.jl'), false)
    assert.equal(isValidPackageSpec('julia', 'Foo Bar'), false)
  })
})

describe('getLibrarySnapshot', () => {
  it('lists Python packages via the live interpreter', async () => {
    const snap = await getLibrarySnapshot({ language: 'python' })
    assert.equal(snap.language, 'python')
    assert.equal(snap.available, true)
    assert.ok(snap.context.executablePath)
    assert.ok(snap.packages.some((p) => p.name.toLowerCase() === 'pip' || p.version))
    assert.ok(snap.context.summary.length > 0)
    assert.ok(snap.context.registry?.includes('pypi'))
  })

  it('uses injected runCommand for R when a fake Rscript path exists', async () => {
    const { chmod, mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const dir = await mkdtemp(`${tmpdir()}/cello-rscript-`)
    const fake = `${dir}/Rscript`
    await writeFile(fake, '#!/bin/sh\nexit 0\n')
    await chmod(fake, 0o755)

    const snap = await getLibrarySnapshot({
      language: 'r',
      rLibDir: `${dir}/lib`,
      override: fake,
      runCommand: async () => ({
        code: 0,
        stdout: JSON.stringify({
          packages: [
            { name: 'jsonlite', version: '1.8.0', path: `${dir}/lib` },
            { name: 'base', version: '4.3.0', path: '/usr/lib/R/library' },
          ],
          libPaths: [`${dir}/lib`, '/usr/lib/R/library'],
          repos: ['https://cloud.r-project.org'],
          version: '4.3.0',
        }),
        stderr: '',
      }),
    })
    assert.equal(snap.available, true)
    assert.equal(snap.packages[0]?.name, 'base')
    assert.equal(snap.context.installTarget, `${dir}/lib`)
    assert.equal(snap.context.registry, 'https://cloud.r-project.org')
  })

  it('surfaces Julia missing-interpreter messaging', async () => {
    const snap = await getLibrarySnapshot({
      language: 'julia',
      override: '/definitely/missing/julia',
    })
    assert.equal(snap.available, false)
    assert.match(snap.message ?? '', /not found|Julia/i)
  })
})

describe('installLibraryPackage', () => {
  it('rejects invalid package names before spawning', async () => {
    const result = await installLibraryPackage({
      language: 'python',
      name: 'bad;name',
    })
    assert.equal(result.ok, false)
    assert.match(result.message, /Invalid/)
  })

  it('installs via injected pip runner', async () => {
    let sawPip = false
    const result = await installLibraryPackage({
      language: 'python',
      name: 'six',
      runCommand: async (cmd, args) => {
        if (args.includes('pip') && args.includes('install')) {
          sawPip = true
          assert.ok(args.includes('six'))
          return { code: 0, stdout: 'Successfully installed six', stderr: '' }
        }
        // follow-up list
        return {
          code: 0,
          stdout: JSON.stringify({
            packages: [{ name: 'six', version: '1.16.0' }],
            executable: cmd,
            prefix: '/usr',
            version: '3.12',
            venv: null,
            sitePackages: ['/usr/lib/python3/dist-packages'],
            userSite: null,
          }),
          stderr: '',
        }
      },
    })
    assert.equal(sawPip, true)
    assert.equal(result.ok, true)
    assert.ok(result.packages?.some((p) => p.name === 'six'))
  })
})
