import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_EXPLAIN_MODE,
  EXPLANATION_CODE_HASH_PREFIX,
  emptyExplanationTemplate,
  ensureExplanation,
  hashCellCode,
  isBlankExplanation,
  isExplanationStale,
  linkedExplanationCodeHash,
  renderExplanationHtml,
  EXPLANATION_SECTIONS,
} from './explanation.ts'

describe('explanation template', () => {
  it('includes every focus-audit section as a Markdown heading', () => {
    const md = emptyExplanationTemplate()
    for (const section of EXPLANATION_SECTIONS) {
      assert.match(md, new RegExp(`^## ${section}$`, 'm'))
    }
  })

  it('treats empty and template-only docs as blank', () => {
    assert.equal(isBlankExplanation(''), true)
    assert.equal(isBlankExplanation(null), true)
    assert.equal(isBlankExplanation(emptyExplanationTemplate()), true)
    assert.equal(isBlankExplanation('## Purpose\n\nLoad sales.\n'), false)
  })

  it('ensureExplanation seeds blanks and keeps filled docs', () => {
    const seeded = ensureExplanation('')
    assert.match(seeded, /## Purpose/)
    const kept = ensureExplanation('## Purpose\n\nHello\n')
    assert.equal(kept, '## Purpose\n\nHello\n')
  })
})

describe('DEFAULT_EXPLAIN_MODE', () => {
  it('opens Explain in Preview (not Edit)', () => {
    assert.equal(DEFAULT_EXPLAIN_MODE, 'preview')
  })
})

describe('explanationCodeHash / stale marker', () => {
  it('hashes code stably with a version prefix', () => {
    const a = hashCellCode('x <- 1\n')
    const b = hashCellCode('x <- 1\n')
    const c = hashCellCode('x <- 2\n')
    assert.match(a, new RegExp(`^${EXPLANATION_CODE_HASH_PREFIX}[0-9a-f]{8}$`))
    assert.equal(a, b)
    assert.notEqual(a, c)
  })

  it('links hash only for filled explanations', () => {
    assert.equal(linkedExplanationCodeHash('x <- 1', ''), undefined)
    assert.equal(linkedExplanationCodeHash('x <- 1', emptyExplanationTemplate()), undefined)
    assert.equal(
      linkedExplanationCodeHash('x <- 1', '## Purpose\n\nLoad\n'),
      hashCellCode('x <- 1'),
    )
  })

  it('marks stale when linked hash drifts from current code', () => {
    const explanation = '## Purpose\n\nLoad sales.\n'
    const linked = hashCellCode('x <- 1')
    assert.equal(
      isExplanationStale({
        code: 'x <- 1',
        explanation,
        explanationCodeHash: linked,
      }),
      false,
    )
    assert.equal(
      isExplanationStale({
        code: 'x <- 2',
        explanation,
        explanationCodeHash: linked,
      }),
      true,
    )
  })

  it('does not mark blank docs or unlinked cells as stale', () => {
    assert.equal(
      isExplanationStale({
        code: 'x <- 2',
        explanation: emptyExplanationTemplate(),
        explanationCodeHash: hashCellCode('x <- 1'),
      }),
      false,
    )
    assert.equal(
      isExplanationStale({
        code: 'x <- 2',
        explanation: '## Purpose\n\nLoad\n',
      }),
      false,
    )
  })
})

describe('renderExplanationHtml', () => {
  it('escapes HTML and renders headings', () => {
    const html = renderExplanationHtml('## Purpose\n\nUse <script>alert(1)</script>\n')
    assert.match(html, /<h3 class="explain-h">Purpose<\/h3>/)
    assert.match(html, /&lt;script&gt;/)
    assert.doesNotMatch(html, /<script>/)
  })

  it('renders headings that are immediately followed by body text', () => {
    const html = renderExplanationHtml('## Purpose\nLoad sales.\n\n## Inputs\n- a\n- b\n')
    assert.match(html, /<h3 class="explain-h">Purpose<\/h3>/)
    assert.match(html, /<p class="explain-p">Load sales\.<\/p>/)
    assert.match(html, /<h3 class="explain-h">Inputs<\/h3>/)
    assert.match(html, /<ul class="explain-ul">/)
    assert.doesNotMatch(html, /## Purpose/)
  })

  it('renders unordered lists and bold', () => {
    const html = renderExplanationHtml('- **a**\n- b\n')
    assert.match(html, /<ul class="explain-ul">/)
    assert.match(html, /<strong>a<\/strong>/)
  })

  it('renders sample Markdown with fences, links, and emphasis', () => {
    const sample = [
      '# Title',
      '',
      'See [docs](https://example.com) and `mean` plus *italic* and **bold**.',
      '',
      '```r',
      'mean(x)',
      '```',
      '',
      '- one',
      '- two',
    ].join('\n')
    const html = renderExplanationHtml(sample)
    assert.match(html, /<h2 class="explain-h">Title<\/h2>/)
    assert.match(html, /<a class="explain-a" href="https:\/\/example\.com"/)
    assert.match(html, /<code class="explain-inline-code">mean<\/code>/)
    assert.match(html, /<em>italic<\/em>/)
    assert.match(html, /<strong>bold<\/strong>/)
    assert.match(html, /<pre class="explain-pre" data-lang="r"><code class="explain-code">mean\(x\)<\/code><\/pre>/)
    assert.match(html, /<ul class="explain-ul"><li>one<\/li><li>two<\/li><\/ul>/)
    assert.doesNotMatch(html, /```/)
    assert.doesNotMatch(html, /\[docs\]/)
  })

  it('renders GFM pipe tables with alignment and inline Markdown', () => {
    const sample = [
      '| Col | Mid | Right |',
      '| --- | :---: | ---: |',
      '| `a` | **b** | c |',
      '| d | e | f |',
    ].join('\n')
    const html = renderExplanationHtml(sample)
    assert.match(html, /<div class="explain-table-scroll">/)
    assert.match(html, /<table class="explain-table">/)
    assert.match(html, /<th>Col<\/th>/)
    assert.match(html, /<th style="text-align:center">Mid<\/th>/)
    assert.match(html, /<th style="text-align:right">Right<\/th>/)
    assert.match(html, /<td><code class="explain-inline-code">a<\/code><\/td>/)
    assert.match(html, /<td style="text-align:center"><strong>b<\/strong><\/td>/)
    assert.match(html, /<td style="text-align:right">c<\/td>/)
    assert.doesNotMatch(html, /\| Col \|/)
    assert.doesNotMatch(html, /\| ---/)
  })

  it('keeps a lone pipe line as a paragraph when no delimiter follows', () => {
    const html = renderExplanationHtml('Not a table | just text\n')
    assert.match(html, /<p class="explain-p">Not a table \| just text<\/p>/)
    assert.doesNotMatch(html, /<table/)
  })
})
