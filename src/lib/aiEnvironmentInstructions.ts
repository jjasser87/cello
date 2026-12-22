/**
 * Durable Cello environment instructions for the Agent helper.
 *
 * Sent on every Agent turn so the model knows how a Cello project is laid out
 * and that file edits must go to the real project files on disk.
 */

export const CELLO_ENVIRONMENT_INSTRUCTIONS_ID = 'cello-environment-v1'

export type CelloEnvironmentContext = {
  /** Absolute folder path when a disk project is open; otherwise null. */
  projectRoot: string | null
  filesSource: 'disk' | 'virtual'
}

/** True when the Agent may list, read, and write real project files. */
export function celloProjectFilesOpen(ctx: CelloEnvironmentContext): boolean {
  return Boolean(ctx.projectRoot?.trim()) && ctx.filesSource === 'disk'
}

/**
 * Instruction set the Agent receives every turn.
 * Keep this stable: tests pin the project layout and edit rules.
 */
export function buildCelloEnvironmentInstructions(
  ctx: CelloEnvironmentContext,
): string {
  const open = celloProjectFilesOpen(ctx)
  const root = ctx.projectRoot?.trim() || ''

  const session = open
    ? [
        `A project folder is open at: ${root}`,
        'You have full access to this project’s files: list them, read them, and write edits directly to disk.',
        'File tools operate only inside this folder. Paths are relative to the project root.',
      ]
    : [
        'No project folder is open.',
        'Do not invent, create, or edit files.',
        'File tools will refuse every read and write until the user opens a folder project (cello.json + real source files).',
        'You may still discuss the active cell from the context below, but you must not claim that you changed files.',
      ]

  return [
    `Cello environment instructions (${CELLO_ENVIRONMENT_INSTRUCTIONS_ID})`,
    '',
    'Cello is a cell-based notebook IDE. The main window shows one active cell. Helper panels live on a thin ribbon: Cells, Console, Data, Plot, Env, Find, Flow, Explain, Files, Agent.',
    '',
    'Project layout',
    '- A project is an opened folder that contains cello.json and real source files on disk.',
    '- cello.json is the lean project manifest: cell names, cell source, explanations, language, and related state.',
    '- Each language cell also materializes a real source file in the folder (.R, .py, .jl, .js) so Files and kernels see ordinary scripts.',
    '- .cello/ is the sidecar for histories, UI state, and optional run artifacts. Do not treat sidecar blobs as the user’s source of truth unless the user asks.',
    '- The Files panel lists the real folder. Saving writes cello.json, language source files, and the sidecar.',
    '',
    'How to edit',
    '- When a folder is open, apply edits with the file tools so they land in the real project files, not only in chat text.',
    '- To change a cell, update cello.json (and the matching language source file when that file exists or Save would write it).',
    '- Use relative paths such as cello.json, analysis.R, or analysis.py. Never use paths outside the open folder.',
    '- After writing, say which files you changed.',
    '',
    'Session',
    ...session,
    '',
    'Auth: the user supplies provider API keys in Settings. Never ask for a key in chat and never write secrets into project files.',
  ].join('\n')
}
