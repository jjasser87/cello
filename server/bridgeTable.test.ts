import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BRIDGE_FORMAT,
  BRIDGE_VERSION,
  bridgeRelativePath,
  buildBridgeTableDocument,
  parseBridgeTableDocument,
  sanitizeBridgeName,
} from './bridgeTable.ts'

describe('bridgeTable contract', () => {
  it('sanitizes names and rejects empty / traversal-ish input', () => {
    assert.equal(sanitizeBridgeName('sales'), 'sales')
    assert.equal(sanitizeBridgeName(' Sales Data '), 'Sales_Data')
    assert.equal(sanitizeBridgeName('../etc/passwd'), '_etc_passwd')
    assert.throws(() => sanitizeBridgeName(''), /non-empty/)
    assert.throws(() => sanitizeBridgeName('...'), /Invalid bridge name/)
  })

  it('builds a stable relative bridge path', () => {
    assert.equal(bridgeRelativePath('sales'), '.cello/bridge/sales.json')
    assert.equal(bridgeRelativePath('a/b'), '.cello/bridge/a_b.json')
  })

  it('round-trips document parse/build', () => {
    const doc = buildBridgeTableDocument({
      name: 'sales',
      columns: ['month', 'revenue'],
      rows: [
        { month: 'Jan', revenue: 42 },
        { month: 'Feb', revenue: 51 },
      ],
      sourceLanguage: 'python',
      exportedAt: 1,
    })
    assert.equal(doc.format, BRIDGE_FORMAT)
    assert.equal(doc.version, BRIDGE_VERSION)
    const parsed = parseBridgeTableDocument(doc)
    assert.equal(parsed.name, 'sales')
    assert.deepEqual(parsed.columns, ['month', 'revenue'])
    assert.equal(parsed.rows.length, 2)
    assert.equal(parsed.sourceLanguage, 'python')
  })

  it('rejects non-bridge JSON', () => {
    assert.throws(
      () => parseBridgeTableDocument({ format: 'nope', version: 1, name: 'x', columns: [], rows: [] }),
      /Not a cello-bridge/,
    )
  })
})
