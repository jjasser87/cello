/**
 * Focus-auditing Explain markdown for Agent-generated cells.
 *
 * Cello’s goal is that a person reviews one AI-generated cell at a time,
 * using that cell’s Markdown explanation. Checks tell the user what to
 * run or inspect. A clear explanation is not proof the code is correct.
 */

import { EXPLANATION_SECTIONS } from './explanation.ts'

const CHECKS_BODY = [
  'A clear explanation is not proof the code is correct. Claims should be checkable.',
  '',
  '### Enforced in code',
  '- Run this cell and confirm it finishes without error.',
  '- If the cell asserts a result in code, that assertion must still pass.',
  '',
  '### For you to verify by eye',
  '- Run the cell and compare Console, Data, or Plot output with Outputs.',
  '- Confirm Inputs and Dependencies match earlier cells and the data you expect.',
].join('\n')

function sectionBody(markdown: string, heading: string): string {
  const pattern = new RegExp(
    `##\\s+${heading}\\s*\\n+([\\s\\S]*?)(?=\\n##\\s+|$)`,
    'i',
  )
  const match = markdown.match(pattern)
  return match?.[1]?.trim() ?? ''
}

function hasHeading(markdown: string, heading: string): boolean {
  return new RegExp(`^##\\s+${heading}\\s*$`, 'im').test(markdown)
}

/** True when Explain markdown already tells the user what to check. */
export function hasAuditChecks(explanation: string | undefined | null): boolean {
  if (!explanation?.trim()) return false
  const checks = sectionBody(explanation, 'Checks')
  return Boolean(checks) && /run|inspect|compare|verify|assert|output/i.test(checks)
}

function defaultSection(heading: string, name: string, existing: string): string {
  const prior = sectionBody(existing, heading)
  if (heading === 'Checks') {
    if (prior && hasAuditChecks(`## Checks\n\n${prior}`)) return prior
    if (prior) return `${prior}\n\n${CHECKS_BODY}`
    return CHECKS_BODY
  }
  if (prior) return prior
  if (heading === 'Purpose') return `This cell is the ${name} step.`

  if (heading === 'Inputs') return `The ${name} cell reads the objects and files named in its code.`
  if (heading === 'Outputs') {
    return `Expected output: the ${name} cell produces the objects, table, plot, or printed result named in its code. That output should be specific enough to prove wrong.`
  }
  if (heading === 'Dependencies') return `Run the earlier cells that create the objects ${name} uses.`
  if (heading === 'Reasoning') return `${name} uses the approach written in this cell rather than combining later steps here.`
  if (heading === 'Assumptions') return `${name} assumes those inputs exist and have the shape this code expects.`
  if (heading === 'Caveats') {
    return `The weakest point in ${name} is that a finished run is not proof the result is correct. Check assumptions that affect the conclusion.`
  }
  return name
}

const TEMPLATE_DEFAULT_EXPLAIN = [
  'See earlier cells and the data this step reads.',
  'The objects, table, plot, or printed result this cell produces.',
  'Earlier cells, packages, and files this step needs.',
  'The inputs exist and have the shape this step expects.',
  'Inspect the result; the explanation is not proof the code is correct.',
]

/** True when Explain still uses the old generic template sentences. */
export function explanationUsesTemplateDefaults(
  explanation: string | undefined | null,
): boolean {
  const text = explanation ?? ''
  return TEMPLATE_DEFAULT_EXPLAIN.some((phrase) => text.includes(phrase))
}

/**
 * Keep Agent prose, and ensure every generated cell has the Explain
 * template, including Checks the user can run or inspect.
 */
export function completeAuditExplanation(
  name: string,
  explanation?: string | null,
): string {
  const existing = explanation?.trim() ?? ''
  if (
    existing &&
    hasAuditChecks(existing) &&
    EXPLANATION_SECTIONS.every((section) => hasHeading(existing, section))
  ) {
    return existing.endsWith('\n') ? existing : `${existing}\n`
  }

  const preamble =
    existing && !EXPLANATION_SECTIONS.some((section) => hasHeading(existing, section))
      ? `${existing}\n\n`
      : existing && !hasHeading(existing, 'Purpose')
        ? `${existing}\n\n`
        : ''

  const sections = EXPLANATION_SECTIONS.map((section) => {
    const body = defaultSection(section, name, existing)
    return `## ${section}\n\n${body}\n`
  })
  return `${preamble}${sections.join('\n')}`.trimEnd() + '\n'
}
