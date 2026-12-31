/**
 * Focus-auditing Explain markdown for Agent-generated cells.
 *
 * Cello’s goal is that a person reviews one AI-generated cell at a time,
 * using that cell’s Markdown explanation. Checks tell the user what to
 * run or inspect. A clear explanation is not proof the code is correct.
 *
 * Cello does not fill missing Explain sections. A create must get
 * cell-specific Explain from the model, including the objects the cell
 * creates and expected output the user can check.
 */

import { EXPLANATION_SECTIONS } from './explanation.ts'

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

const TEMPLATE_DEFAULT_EXPLAIN = [
  'See earlier cells and the data this step reads.',
  'The objects, table, plot, or printed result this cell produces.',
  'Earlier cells, packages, and files this step needs.',
  'The inputs exist and have the shape this step expects.',
  'Inspect the result; the explanation is not proof the code is correct.',
  'This cell is the ',
  ' cell reads the objects and files named in its code.',
  'produces the objects, table, plot, or printed result named in its code.',
  'That output should be specific enough to prove wrong.',
  'uses the approach written in this cell rather than combining later steps here.',
  'assumes those inputs exist and have the shape this code expects.',
  'is that a finished run is not proof the result is correct.',
]

/** True when Explain still uses generic template sentences. */
export function explanationUsesTemplateDefaults(
  explanation: string | undefined | null,
): boolean {
  const text = explanation ?? ''
  return TEMPLATE_DEFAULT_EXPLAIN.some((phrase) => text.includes(phrase))
}

const ASSIGNED_OBJECT =
  /(?:^|\n)\s*([A-Za-z.][A-Za-z0-9._]*)\s*(?:<-|=)(?!=)/g

/** Objects a cell assigns, used to check that Explain names the real results. */
export function assignedObjectsInCode(code: string): string[] {
  const names = new Set<string>()
  const source = code.replace(/\r\n/g, '\n')
  for (const match of source.matchAll(ASSIGNED_OBJECT)) {
    const name = match[1]?.trim()
    if (!name || name === 'T' || name === 'F') continue
    names.add(name)
  }
  return [...names]
}

function expectedOutputText(explanation: string): string {
  const dedicated = sectionBody(explanation, 'Expected output')
  if (dedicated) return dedicated
  const outputs = sectionBody(explanation, 'Outputs')
  const labeled = outputs.match(/Expected output:\s*([\s\S]+)/i)
  return (labeled?.[1] ?? outputs).trim()
}

/**
 * True when Explain is specific to this cell: required sections, named
 * objects, and expected output a person can check.
 */
export function explanationIsCellSpecific(
  name: string,
  code: string,
  explanation: string | undefined | null,
): boolean {
  const text = explanation?.trim() ?? ''
  if (!text || explanationUsesTemplateDefaults(text)) return false
  if (!EXPLANATION_SECTIONS.every((section) => hasHeading(text, section))) return false
  if (!hasHeading(text, 'Expected output') && !/Expected output:/i.test(text)) return false
  if (!hasAuditChecks(text)) return false
  const expected = expectedOutputText(text)
  if (expected.length < 12) return false
  if (/named in its code/i.test(expected)) return false
  for (const objectName of assignedObjectsInCode(code)) {
    if (!text.includes(objectName)) return false
  }
  if (!text.toLowerCase().includes(name.trim().toLowerCase()) && assignedObjectsInCode(code).length === 0) {
    const tokens = code.match(/[A-Za-z.][A-Za-z0-9._]*/g) ?? []
    if (tokens.length && !tokens.some((token) => text.includes(token))) return false
  }
  return true
}

export const CELL_SPECIFIC_EXPLAIN_ERROR =
  'Each generated cell needs cell-specific Explain markdown, including the objects it creates and expected output that can be proved wrong. Do not use template defaults.'

/**
 * Keep the model's Explain markdown. Do not fill missing sections with
 * template sentences.
 */
export function completeAuditExplanation(
  _name: string,
  explanation?: string | null,
): string {
  const existing = explanation?.trim() ?? ''
  if (!existing) return ''
  return existing.endsWith('\n') ? existing : `${existing}\n`
}
