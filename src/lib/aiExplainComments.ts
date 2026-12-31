/**
 * Explain-helper comments the Agent can address.
 *
 * Comments live on each cell. The Agent button gathers every comment in
 * the open project. With none, the Agent answers that there are no
 * comments and does not change the project.
 */

export const ADDRESS_COMMENTS_PROMPT =
  'Address every comment left in the Explain helper.'

export const NO_EXPLAIN_COMMENTS_REPLY = 'There are no comments.'

export type ExplainCommentSource = {
  id: string
  name: string
  kind?: string
  comments?: { body?: string; author?: string }[]
}

export type ExplainCommentRef = {
  cellId: string
  cellName: string
  body: string
  author: string
}

export function collectExplainComments(
  cells: readonly ExplainCommentSource[],
): ExplainCommentRef[] {
  const found: ExplainCommentRef[] = []
  for (const cell of cells) {
    if (cell.kind === 'group') continue
    for (const comment of cell.comments ?? []) {
      const body = comment.body?.trim() ?? ''
      if (!body) continue
      found.push({
        cellId: cell.id,
        cellName: cell.name,
        body,
        author: comment.author?.trim() || 'user',
      })
    }
  }
  return found
}

export function isAddressCommentsRequest(text: string): boolean {
  return text.trim().toLowerCase().startsWith(ADDRESS_COMMENTS_PROMPT.toLowerCase())
}

export function buildAddressCommentsPrompt(
  comments: readonly ExplainCommentRef[],
): string {
  if (!comments.length) return ADDRESS_COMMENTS_PROMPT
  const lines = comments.map(
    (comment, index) =>
      `${index + 1}. Cell "${comment.cellName}": ${comment.body}`,
  )
  return [
    ADDRESS_COMMENTS_PROMPT,
    'Treat each comment as a requirement. Update the open project to address every comment.',
    'Then say what you changed for each comment, or why a comment was not applied.',
    '',
    'Comments:',
    ...lines,
  ].join('\n')
}
