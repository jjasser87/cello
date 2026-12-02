#!/usr/bin/env node
/**
 * Headless R → Python → Julia bridge smoke for this demo folder.
 * Soft-skips stages when interpreters / sklearn / pandas are missing.
 *
 * Usage (repo root):
 *   node --experimental-strip-types demos/polyglot-pipeline/verify.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseBridgeTableDocument } from '../../server/bridgeTable.ts'
import { findJulia } from '../../server/findJulia.ts'
import { findPython } from '../../server/findPython.ts'
import { findRscript } from '../../server/findRscript.ts'
import { createKernelSession } from '../../server/rKernelHost.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const BRIDGE = path.join(HERE, '.cello', 'bridge')

async function loadCodeCells() {
  const doc = JSON.parse(await readFile(path.join(HERE, 'cello.json'), 'utf8'))
  return doc.cells.filter((c) => c.kind !== 'group' && typeof c.code === 'string')
}

function pythonHasSklearnPandas(python) {
  const probe = spawnSync(python, ['-c', 'import pandas, sklearn; print("ok")'], {
    encoding: 'utf8',
  })
  return probe.status === 0
}

async function fileExists(filePath) {
  try {
    await readFile(filePath)
    return true
  } catch {
    return false
  }
}

async function postJson(session, url, body) {
  return await new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void session.handleApi(req, res).then((handled) => {
        if (!handled) {
          res.statusCode = 404
          res.end('no')
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        reject(new Error('no address'))
        return
      }
      const payload = JSON.stringify(body)
      const req = {
        hostname: '127.0.0.1',
        port: address.port,
        path: url,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      }
      import('node:http').then(({ request }) => {
        const client = request(req, (res) => {
          let raw = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            raw += chunk
          })
          res.on('end', () => {
            server.close()
            try {
              resolve({ status: res.statusCode ?? 0, json: JSON.parse(raw) })
            } catch (err) {
              reject(err)
            }
          })
        })
        client.on('error', (err) => {
          server.close()
          reject(err)
        })
        client.write(payload)
        client.end()
      }, reject)
    })
  })
}

async function main() {
  const cells = await loadCodeCells()
  const cell = (id) => {
    const found = cells.find((c) => c.id === id)
    assert.ok(found, `missing cell ${id}`)
    return found
  }

  await rm(BRIDGE, { recursive: true, force: true })

  const rscript = await findRscript()
  const python = await findPython()
  const julia = await findJulia()
  const report = []

  const session = createKernelSession({ root: ROOT })
  try {
    await session.setProjectCwd(HERE)

    if (!rscript) {
      report.push('SKIP R — Rscript not on PATH')
    } else {
      for (const id of ['cell_r_simulate', 'cell_r_glm']) {
        const c = cell(id)
        const res = await postJson(session, '/api/kernel/eval', {
          code: c.code,
          cellId: id,
          language: 'r',
        })
        assert.equal(res.status, 200)
        assert.equal(res.json.error ?? null, null, String(res.json.error ?? ''))
      }
      const doc = parseBridgeTableDocument(
        JSON.parse(await readFile(path.join(BRIDGE, 'patients.json'), 'utf8')),
      )
      assert.equal(doc.name, 'patients')
      assert.ok(doc.rows.length >= 50)
      report.push(`OK R — exported patients (${doc.rows.length} rows)`)
    }

    if (!python) {
      report.push('SKIP Python — python3 not on PATH')
    } else if (!pythonHasSklearnPandas(python)) {
      report.push('SKIP Python — need pandas + scikit-learn')
    } else if (!(await fileExists(path.join(BRIDGE, 'patients.json')))) {
      report.push('SKIP Python — needs R bridge patients.json first')
    } else {
      const c = cell('cell_py_score')
      const res = await postJson(session, '/api/kernel/eval', {
        code: c.code,
        cellId: c.id,
        language: 'python',
      })
      assert.equal(res.status, 200)
      assert.equal(res.json.error ?? null, null, String(res.json.error ?? ''))
      const doc = parseBridgeTableDocument(
        JSON.parse(await readFile(path.join(BRIDGE, 'scores.json'), 'utf8')),
      )
      assert.ok(doc.columns.includes('score'))
      report.push(`OK Python — exported scores (${doc.rows.length} rows)`)
    }

    if (!julia) {
      report.push('SKIP Julia — julia not on PATH')
    } else if (!(await fileExists(path.join(BRIDGE, 'scores.json')))) {
      report.push('SKIP Julia — needs scores.json from Python first')
    } else {
      const c = cell('cell_jl_boot')
      const res = await postJson(session, '/api/kernel/eval', {
        code: c.code,
        cellId: c.id,
        language: 'julia',
      })
      assert.equal(res.status, 200)
      assert.equal(res.json.error ?? null, null, String(res.json.error ?? ''))
      const doc = parseBridgeTableDocument(
        JSON.parse(await readFile(path.join(BRIDGE, 'bootstrap_summary.json'), 'utf8')),
      )
      assert.ok(doc.rows.length >= 4)
      report.push(`OK Julia — exported bootstrap_summary (${doc.rows.length} metrics)`)
    }
  } finally {
    session.stop()
  }

  console.log(report.join('\n'))
  if (!report.some((line) => line.startsWith('OK '))) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
