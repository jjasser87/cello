/**
 * Durable Cello environment instructions for the Agent helper.
 *
 * Sent on every Agent turn so the model knows how a Cello project is laid out
 * and that file edits must go to the real project files on disk.
 */

export const CELLO_ENVIRONMENT_INSTRUCTIONS_ID = 'cello-environment-v9'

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
        'For a create request, the open file list is already in this prompt. Call apply_project_structure with runnable task code in each cell. Do not list or read. If apply is refused, call apply_project_structure again with task code, not explanation text.',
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
    'Cello is a cell-based notebook. Helpers: Cells, Console, Data, Plot, Env, Find, Flow, Explain, Files, Agent.',
    'A project is an open folder with cello.json, source files (.R, .py, .jl, .js), and a .cello sidecar. Files lists that folder.',
    'Edits must go to the real project files. Use relative paths only.',
    'These instructions are your prompt source: the Cello environment instruction set plus the active cell context in this system message. File tools that can write files: write_project_file and apply_project_structure. list_project_files and read_project_file cannot write.',
    'When creating or extending an analysis, you must create multiple cells, one per task. A whole script in one combined cell is not allowed.',
    'A create request must update the open project: cello.json, the language source, Explain markdown, and Flow. Do not invent extra files such as standalone .md or extra source files.',
    'Each cell needs a short name, runnable task code, and a Markdown explanation. The cell body must contain the code. Explain markdown belongs in explanation, not in the cell body, and not only in code comments.',
    'Use apply_project_structure to write cells, Explain markdown, source files, and Flow together. Mode replace writes a new cell list; mode update changes matching cells.',
    'write_project_file may update an existing project file or create cello.json, the language source, or .cello/ui.json. It must not create extra files.',
    'Cello’s goal is focus auditing: a person reviews one AI-generated cell at a time. One idea per cell.',
    'Explain fields: Purpose, Inputs, Outputs, Dependencies, Reasoning, Assumptions, Checks, Caveats.',
    'Checks must say what to test to audit the cell: what to run, and what to inspect. Split Checks into Enforced in code and For you to verify by eye when both apply.',
    'A clear explanation is not proof the code is correct.',
    'Call apply_project_structure once the cells are ready. If a write is refused, call apply_project_structure next with runnable task code. Do not retry extra files. Do not list or read the project again after a successful write. A create must update the open project and stop. A chat explanation is not a create. Keep the chat reply to one short sentence.',
    ...session,
    'Auth: the user supplies provider API keys in Settings. Never ask for a key in chat and never write secrets into project files.',
  ].join('\n')
}
