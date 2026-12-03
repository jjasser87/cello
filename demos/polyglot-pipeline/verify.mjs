#!/usr/bin/env node
/**
 * Headless R → Python → Julia bridge smoke for this demo folder.
 * Uses `/api/kernel/run-all` when all three runtimes are available, and
 * soft-skips stages via `/api/kernel/eval` when interpreters / sklearn / pandas
 * are missing.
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

async function verifyPatientsBridge() {
  const doc = parseBridgeTableDocument(
    JSON.parse(await readFile(path.join(BRIDGE, 'patients.json'), 'utf8')),
  )
  assert.equal(doc.name, 'patients')
  assert.equal(doc.rows.length, 240)
  assert.ok(doc.columns.includes('fold'), 'patients.json must include fold')
  assert.ok(doc.columns.includes('r_prob'), 'patients.json must include r_prob')
  return doc
}

async function verifyScoresBridge() {
  const doc = parseBridgeTableDocument(
    JSON.parse(await readFile(path.join(BRIDGE, 'scores.json'), 'utf8')),
  )
  assert.equal(doc.name, 'scores')
  assert.equal(doc.rows.length, 240)
  assert.ok(doc.columns.includes('r_prob'), 'scores.json must preserve r_prob')
  assert.ok(doc.columns.includes('py_prob'), 'scores.json must include py_prob')
  return doc
}

async function verifyBootstrapBridge(juliaResult) {
  const doc = parseBridgeTableDocument(
    JSON.parse(await readFile(path.join(BRIDGE, 'bootstrap_summary.json'), 'utf8')),
  )
  const metrics = new Map(doc.rows.map((row) => [String(row.metric), Number(row.value)]))
  for (const key of [
    'brier_r_glm',
    'brier_py_gbdt',
    'delta_brier',
    'delta_auc_mean',
    'prob_py_beats_r',
  ]) {
    assert.ok(Number.isFinite(metrics.get(key)), `missing numeric metric ${key}`)
  }
  assert.ok(
    (metrics.get('delta_brier') ?? 0) > 0,
    `expected positive delta_brier, got ${metrics.get('delta_brier')}`,
  )
  assert.equal(juliaResult.plot?.kind, 'bar', 'Julia stage should emit a bar cello.plot')
  assert.equal(juliaResult.plot?.values?.length, 8, 'expected 8 histogram bins')
  return { doc, metrics }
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
  const pyReady = Boolean(python && pythonHasSklearnPandas(python))
  const julia = await findJulia()
  const report = []

  const session = createKernelSession({ root: ROOT })
  try {
    await session.setProjectCwd(HERE)

    if (rscript && pyReady && julia) {
      const res = await postJson(session, '/api/kernel/run-all', {
        cells: cells.map((c) => ({
          id: c.id,
          code: c.code,
          language: c.language ?? 'r',
        })),
      })
      assert.equal(res.status, 200)
      assert.equal(res.json.stopped, false, 'run-all stopped early')
      assert.equal(res.json.results.length, cells.length)
      for (const r of res.json.results) {
        assert.equal(r.error ?? null, null, String(r.error ?? ''))
      }
      const patients = await verifyPatientsBridge()
      const scores = await verifyScoresBridge()
      const { doc: boot, metrics } = await verifyBootstrapBridge(
        res.json.results[res.json.results.length - 1],
      )
      report.push(`OK R — exported patients (${patients.rows.length} rows, 5-fold r_prob)`)
      report.push(`OK Python — exported scores (${scores.rows.length} rows, r_prob + py_prob)`)
      report.push(
        `OK Julia — exported bootstrap_summary (${boot.rows.length} metrics, ` +
          `delta_brier=${metrics.get('delta_brier')}, P(Py>R)=${metrics.get('prob_py_beats_r')})`,
      )
      report.push('OK run-all — full R → Python → Julia pipeline passed')
    } else {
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
        const patients = await verifyPatientsBridge()
        report.push(`OK R — exported patients (${patients.rows.length} rows, 5-fold r_prob)`)
      }

      if (!python) {
        report.push('SKIP Python — python3 not on PATH')
      } else if (!pyReady) {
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
        const scores = await verifyScoresBridge()
        report.push(`OK Python — exported scores (${scores.rows.length} rows, r_prob + py_prob)`)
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
        const { doc: boot, metrics } = await verifyBootstrapBridge(res.json)
        report.push(
          `OK Julia — exported bootstrap_summary (${boot.rows.length} metrics, ` +
            `delta_brier=${metrics.get('delta_brier')}, P(Py>R)=${metrics.get('prob_py_beats_r')})`,
        )
      }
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
