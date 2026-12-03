import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  binaryFallbackLabel,
  collectFileIds,
  fileExtension,
  guessPreviewLanguage,
  isBinaryExtension,
  isTextExtension,
  looksLikeBinaryText,
  resolveFilePreviewId,
  shapeTextPreview,
  toggleFilePreview,
  truncatePreviewText,
} from './filePreview.ts'

describe('toggleFilePreview', () => {
  it('opens a closed preview', () => {
    assert.equal(toggleFilePreview(null, 'disk:a.R'), 'disk:a.R')
  })

  it('switches to another file', () => {
    assert.equal(toggleFilePreview('disk:a.R', 'disk:b.py'), 'disk:b.py')
  })

  it('closes when clicking the open file again', () => {
    assert.equal(toggleFilePreview('disk:a.R', 'disk:a.R'), null)
  })
})

describe('resolveFilePreviewId', () => {
  it('keeps an id that still exists', () => {
    assert.equal(resolveFilePreviewId('disk:a.R', ['disk:a.R', 'disk:b.py']), 'disk:a.R')
  })

  it('clears when the node is gone', () => {
    assert.equal(resolveFilePreviewId('disk:gone', ['disk:a.R']), null)
  })

  it('keeps null', () => {
    assert.equal(resolveFilePreviewId(null, ['disk:a.R']), null)
  })
})

describe('extensions + binary sniff', () => {
  it('classifies common extensions', () => {
    assert.equal(fileExtension('analysis.R'), 'r')
    assert.equal(fileExtension('.gitignore'), 'gitignore')
    assert.equal(isBinaryExtension('plot.png'), true)
    assert.equal(isBinaryExtension('notes.txt'), false)
    assert.equal(isTextExtension('sales.csv'), true)
    assert.equal(isTextExtension('Dockerfile'), true)
  })

  it('sniffs NUL / control-heavy text as binary', () => {
    assert.equal(looksLikeBinaryText('hello\nworld'), false)
    assert.equal(looksLikeBinaryText('abc\u0000def'), true)
    assert.equal(looksLikeBinaryText('\u0001'.repeat(100)), true)
  })
})

describe('shapeTextPreview', () => {
  it('returns truncated text for long files', () => {
    const shaped = shapeTextPreview('notes.txt', 'x'.repeat(90_000))
    assert.equal(shaped.form, 'text')
    if (shaped.form === 'text') {
      assert.equal(shaped.truncated, true)
      assert.ok(shaped.text.length < 90_000)
      assert.equal(shaped.language, 'text')
    }
  })

  it('falls back for binary extensions without reading body', () => {
    const shaped = shapeTextPreview('shot.png', 'not really png')
    assert.equal(shaped.form, 'binary')
    if (shaped.form === 'binary') {
      assert.match(shaped.label, /Binary \.png/)
    }
  })

  it('guesses languages for code files', () => {
    assert.equal(guessPreviewLanguage('analysis.R'), 'r')
    assert.equal(guessPreviewLanguage('main.py'), 'python')
    assert.equal(guessPreviewLanguage('App.tsx'), 'javascript')
    assert.equal(shapeTextPreview('app.js', 'const x = 1').form, 'text')
  })
})

describe('truncatePreviewText + labels', () => {
  it('leaves short text alone', () => {
    assert.deepEqual(truncatePreviewText('hi', 10), { text: 'hi', truncated: false })
  })

  it('labels unknown binary', () => {
    assert.match(binaryFallbackLabel('blob'), /Binary file/)
  })
})

describe('collectFileIds', () => {
  it('walks nested trees', () => {
    const ids = collectFileIds([
      {
        id: 'root',
        kind: 'folder',
        children: [
          { id: 'f1', kind: 'file' },
          {
            id: 'd',
            kind: 'folder',
            children: [{ id: 'f2', kind: 'file' }],
          },
        ],
      },
    ])
    assert.deepEqual(ids, ['f1', 'f2'])
  })
})
