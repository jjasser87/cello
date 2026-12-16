import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildJuliaActivateSharedEnv,
  buildJuliaInstallScript,
  buildJuliaListScript,
  buildRJsonEscapeHelper,
  buildRListScript,
  getLibrarySnapshot,
  installLibraryPackage,
  isValidPackageSpec,
  runRscriptFile,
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

describe('R library script escaping', () => {
  it('does not emit fragile gsub("\\\\" / gsub("\\" esc forms', () => {
    const helper = buildRJsonEscapeHelper()
    const script = buildRListScript('https://cloud.r-project.org')
    assert.match(helper, /encodeString/)
    assert.match(helper, /rawToChar\(as\.raw\(34L\)\)/)
    assert.equal(/gsub\("\\/.test(helper), false)
    assert.equal(/gsub\("\\/.test(script), false)
    // No Rscript -e backslash-quote landmines in the JSON emitter either.
    assert.equal(/\\n"\s*,\s*esc\(/.test(script), false)
  })

  it('lists packages via live Rscript using the encodeString helper', async (t) => {
    const { findRscript } = await import('./findRscript.ts')
    const rscript = await findRscript()
    if (!rscript) {
      t.skip('Rscript not available')
      return
    }

    const { mkdtemp } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const libDir = await mkdtemp(`${tmpdir()}/cello-r-lib-live-`)

    const snap = await getLibrarySnapshot({
      language: 'r',
      rLibDir: libDir,
      override: rscript,
    })
    assert.equal(snap.available, true, snap.message ?? '')
    assert.ok(snap.packages.some((p) => p.name === 'base'))
    assert.ok(snap.context.paths.length > 0)
  })

  it('runRscriptFile writes a .R path instead of -e', async () => {
    let captured: string[] = []
    await runRscriptFile('/usr/bin/Rscript', 'cat("ok\\n")\n', {
      runCommand: async (_cmd, args) => {
        captured = args
        return { code: 0, stdout: 'ok\n', stderr: '' }
      },
    })
    assert.deepEqual(captured[0], '--vanilla')
    assert.match(captured[1] ?? '', /\.R$/)
    assert.equal(captured.includes('-e'), false)
  })
})

describe('Julia library shared-env activation', () => {
  it('activates Base.load_path_expand("@") before Pkg.dependencies/add', () => {
    const activate = buildJuliaActivateSharedEnv()
    assert.match(activate, /Base\.load_path_expand\("@"\)/)
    assert.match(activate, /Pkg\.activate\(/)
    assert.match(buildJuliaListScript(), /Pkg\.dependencies\(\)/)
    assert.match(buildJuliaListScript(), /Base\.load_path_expand\("@"\)/)
    assert.match(buildJuliaInstallScript('Example'), /Pkg\.add\("Example"\)/)
    assert.match(buildJuliaInstallScript('Example'), /Pkg\.activate\(/)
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
      runCommand: async (_cmd, args) => {
        // New path: temp .R file, never -e.
        assert.equal(args.includes('-e'), false)
        assert.ok(args.some((a) => a.endsWith('.R')))
        return {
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
        }
      },
    })
    assert.equal(snap.available, true)
    assert.equal(snap.packages[0]?.name, 'base')
    assert.equal(snap.context.installTarget, `${dir}/lib`)
    assert.equal(snap.context.registry, 'https://cloud.r-project.org')
    assert.ok(snap.context.summary.some((line) => /private lib/i.test(line)))
    assert.ok(snap.context.summary.some((line) => /user\/site/i.test(line)))
    assert.match(snap.context.environment ?? '', /private lib/i)
    assert.match(snap.context.environment ?? '', /user\/site|user library/i)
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
    assert.match(result.message, /pip install six succeeded/i)
  })

  it('annotates R install failures with private-lib messaging', async () => {
    const { chmod, mkdtemp, writeFile } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const dir = await mkdtemp(`${tmpdir()}/cello-r-install-fail-`)
    const fake = `${dir}/Rscript`
    await writeFile(fake, '#!/bin/sh\nexit 0\n')
    await chmod(fake, 0o755)

    const result = await installLibraryPackage({
      language: 'r',
      name: 'notARealPkg',
      rLibDir: `${dir}/lib`,
      override: fake,
      runCommand: async () => ({
        code: 1,
        stdout: '',
        stderr: "installation of package 'notARealPkg' had non-zero exit status",
      }),
    })
    assert.equal(result.ok, false)
    assert.match(result.message, /non-zero exit/)
    assert.match(result.message, /Cello packages:/)
    assert.match(result.message, /private lib/)
  })
})
