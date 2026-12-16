#!/usr/bin/env node
/**
 * Headless smoke test for the R → Python → Julia → R demo.
 *
 * Every number the explanations cite is already checked inside the cells
 * (stopifnot / assert / @assert), so a clean run is the main test. This
 * script adds checks on the three bridge files, native R plot PNGs (2.3 / 5.1),
 * and the Julia plot.
 *
 * All runtimes present: one `/api/kernel/run-all`, like Run all in Cello.
 * Otherwise: cells run one by one via `/api/kernel/eval` and the pipeline
 * stops at the first cell whose language is missing (later stages need its
 * bridge file).
 *
 * Usage (repo root):
 *   node --experimental-strip-types demos/polyglot-pipeline/verify.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer, request } from 'node:http'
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
  return doc.cells.filter((c) => c.kind !== 'group')
}

function pythonHasPackages(python) {
  const probe = spawnSync(python, ['-c', 'import pandas, sklearn'], {
    encoding: 'utf8',
  })
  return probe.status === 0
}

function postJson(session, url, body) {
  return new Promise((resolve, reject) => {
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
      const token = session.authToken
      const client = request(
        {
          hostname: '127.0.0.1',
          port: address.port,
          path: url,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            ...(token ? { 'X-Cello-Token': token } : {}),
          },
        },
        (res) => {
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
        },
      )
      client.on('error', (err) => {
        server.close()
        reject(err)
      })
      client.write(payload)
      client.end()
    })
  })
}

async function readBridge(name) {
  const raw = await readFile(path.join(BRIDGE, `${name}.json`), 'utf8')
  return parseBridgeTableDocument(JSON.parse(raw))
}

const BRIDGE_CHECKS = {
  async baseline() {
    const doc = await readBridge('baseline')
    assert.equal(doc.rows.length, 240)
    for (const col of ['fold', 'event', 'r_prob']) {
      assert.ok(doc.columns.includes(col), `baseline.json lacks ${col}`)
    }
    assert.ok(!doc.columns.includes('true_risk'), 'true_risk leaked to Python')
    return 'baseline.json: 240 rows, r_prob, no true_risk'
  },
  async scores() {
    const doc = await readBridge('scores')
    assert.equal(doc.rows.length, 240)
    assert.ok(doc.columns.includes('r_prob') && doc.columns.includes('py_prob'))
    return 'scores.json: 240 rows, r_prob + py_prob'
  },
  async bootstrap_summary() {
    const doc = await readBridge('bootstrap_summary')
    const rows = new Map(doc.rows.map((r) => [String(r.metric), r]))
    for (const metric of ['delta_brier', 'delta_auc']) {
      const row = rows.get(metric)
      assert.ok(row, `missing ${metric}`)
      assert.ok(Number(row.lo) > 0, `${metric} interval includes 0`)
    }
    const b = rows.get('delta_brier')
    return `bootstrap_summary.json: ΔBrier ${b.observed} [${b.lo}, ${b.hi}]`
  },
}

// Which bridge file each exporting cell writes.
const EXPORTS = {
  cell_r_export: 'baseline',
  cell_py_export: 'scores',
  cell_jl_summary: 'bootstrap_summary',
}

function checkJuliaPlot(result) {
  assert.equal(result.plot?.kind, 'bar', 'Julia plot should be a bar chart')
  const labels = result.plot.labels ?? []
  assert.ok(labels.some((l) => l.endsWith(' to 0.0')), 'no bin ends at 0')
  const total = result.plot.values.reduce((a, b) => a + b, 0)
  assert.equal(total, 5000, 'histogram should count 5,000 resamples')
}

function checkNativeRPlot(result, label) {
  assert.equal(result.plot?.kind, 'image', `${label}: expected native image plot`)
  assert.ok(
    typeof result.plot?.imageData === 'string' &&
      result.plot.imageData.startsWith('data:image/png;base64,'),
    `${label}: missing PNG data URL`,
  )
  assert.ok(
    result.plot.imageData.length > 1000,
    `${label}: PNG payload looks empty`,
  )
}

async function main() {
  const cells = await loadCodeCells()
  await rm(BRIDGE, { recursive: true, force: true })

  const rscript = await findRscript()
  const python = await findPython()
  const julia = await findJulia()
  const available = {
    r: Boolean(rscript),
    python: Boolean(python && pythonHasPackages(python)),
    julia: Boolean(julia),
  }
  const why = {
    r: 'Rscript not found',
    python: python ? 'need pandas + scikit-learn' : 'python3 not found',
    julia: 'julia not found',
  }

  const report = []
  const session = createKernelSession({ root: ROOT })
  try {
    await session.setProjectCwd(HERE)
    const allReady = Object.values(available).every(Boolean)
    let results = []

    if (allReady) {
      const res = await postJson(session, '/api/kernel/run-all', {
        cells: cells.map((c) => ({ id: c.id, code: c.code, language: c.language })),
      })
      assert.equal(res.status, 200)
      results = res.json.results
      const failed = results.findIndex((r) => r.error)
      if (failed >= 0) {
        throw new Error(`${cells[failed].name}: ${results[failed].error}`)
      }
      assert.equal(results.length, cells.length, 'run-all stopped early')
    } else {
      for (const cell of cells) {
        if (!available[cell.language]) {
          report.push(`SKIP from "${cell.name}" on — ${why[cell.language]}`)
          break
        }
        const res = await postJson(session, '/api/kernel/eval', {
          code: cell.code,
          cellId: cell.id,
          language: cell.language,
        })
        assert.equal(res.status, 200)
        if (res.json.error) throw new Error(`${cell.name}: ${res.json.error}`)
        results.push(res.json)
      }
    }

    report.unshift(`OK ${results.length}/${cells.length} cells ran without error`)
    for (const [i, cell] of cells.slice(0, results.length).entries()) {
      const name = EXPORTS[cell.id]
      if (name) report.push(`OK ${await BRIDGE_CHECKS[name]()}`)
      if (cell.id === 'cell_jl_plot') {
        checkJuliaPlot(results[i])
        report.push('OK Julia histogram: 5,000 resamples, 0 on a bin edge')
      }
      if (cell.id === 'cell_r_glm_calib' || cell.id === 'cell_r_calib_both') {
        checkNativeRPlot(results[i], cell.name)
        report.push(`OK ${cell.name}: native R plot PNG captured`)
      }
    }
  } finally {
    session.stop()
  }

  console.log(report.join('\n'))
}

main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})
