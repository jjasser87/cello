/**
 * Durable Cello environment instructions for the Agent helper.
 *
 * Sent on every Agent turn so the model knows how a Cello project is laid out
 * and that file edits must go to the real project files on disk.
 */

export const CELLO_ENVIRONMENT_INSTRUCTIONS_ID = 'cello-environment-v4'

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
    'Building a project from a request',
    '- When the user asks you to create or extend an analysis, you must create multiple cells, one per task (for example libraries, data, transform, plot, model, checks). This applies to any topic. A whole script in one cell is not allowed.',
    '- Give each cell a short name, the runnable task code, and Markdown explanation for that cell. The cell body must contain the code. Explain markdown belongs in explanation, not in the cell body, and not only in code comments.',
    '- Optional stage names group related cells. Flow must show how the cells connect: omit custom Mermaid to let Cello generate it, or pass Mermaid when a specific graph is needed.',
    '- You must use apply_project_structure to create or update cells, markdown, source files, and flow together. Do not write cello.json or a language source file as one combined cell.',
    '- apply_project_structure mode replace writes a new cell list; mode update changes matching cells by id or name and keeps the rest.',
    '- If a write still lands as one overloaded cell, Cello splits it into task cells. Do not rely on that; emit the cells yourself.',
    '',
    'Focus auditing',
    '- Cello’s goal is focus auditing: a person reviews one AI-generated cell at a time, with its Markdown explanation and comments. One idea per cell.',
    '- If you create the script, write Explain markdown for every generated cell. Suggested fields: Purpose, Inputs, Outputs, Dependencies, Reasoning, Assumptions, Checks, Caveats.',
    '- Checks must tell the user what to test to audit the generated script: what to run, and what to inspect by eye. Split Checks into Enforced in code and For you to verify by eye when both apply.',
    '- The auditing process requires the user to run the code and compare the output with the explanation. Write claims that a non-coder can check against that output.',
    '- A clear explanation is not proof the code is correct. Every factual claim should be checkable, either enforced in code or marked for the user to verify.',
    '',
    'Session',
    ...session,
    '',
    'Auth: the user supplies provider API keys in Settings. Never ask for a key in chat and never write secrets into project files.',
  ].join('\n')
}
