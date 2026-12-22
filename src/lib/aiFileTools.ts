/**
 * Agent file tools: list / read / write the open Cello project folder.
 */

import type { CelloEnvironmentContext } from './aiEnvironmentInstructions.ts'
import {
  listAgentProjectFiles,
  readAgentProjectFile,
  writeAgentProjectFile,
  type AiFileToolResult,
  type AiProjectFs,
  defaultAiProjectFs,
} from './aiProjectFiles.ts'
import { applyProjectStructure } from './aiProjectStructure.ts'
import type { AiToolCall, AiToolDefinition } from './aiChatHttp.ts'

export const AI_FILE_TOOLS: readonly AiToolDefinition[] = [
  {
    name: 'list_project_files',
    description:
      'List files in the open Cello project folder. Paths are relative to the project root. Fails if no folder is open.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'read_project_file',
    description:
      'Read a text file from the open Cello project. Use a relative path such as cello.json or analysis.R. Fails if no folder is open or the path leaves the project.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path relative to the open project folder',
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_project_file',
    description:
      'Write text to a file in the open Cello project, creating parent folders as needed. Edits must go to the real project files. Fails if no folder is open or the path leaves the project.',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Path relative to the open project folder',
        },
        contents: {
          type: 'string',
          description: 'Full new file contents',
        },
      },
      required: ['path', 'contents'],
      additionalProperties: false,
    },
  },
  {
    name: 'apply_project_structure',
    description:
      'Create or update the open Cello project as multiple cells. Each cell needs a name, code, and Explain markdown with Purpose, Inputs, Outputs, Dependencies, Reasoning, Assumptions, Checks, and Caveats. Checks must say what the user should run or inspect. Writes cello.json, language source files, and Flow. Use mode replace to create a new cell list, or update to change cells by id or name. Fails if no folder is open.',
    parameters: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['replace', 'update'],
          description: 'replace writes a new cell list; update merges by id or name',
        },
        language: {
          type: 'string',
          enum: ['r', 'python', 'julia', 'javascript'],
        },
        cells: {
          type: 'array',
          description: 'One cell per task',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              name: { type: 'string' },
              code: { type: 'string' },
              explanation: {
                type: 'string',
                description:
                  'Explain markdown for this cell: Purpose, Inputs, Outputs, Dependencies, Reasoning, Assumptions, Checks, Caveats. Checks tell the user what to run or inspect.',
              },
              language: { type: 'string' },
              stage: { type: 'string', description: 'Optional group/stage name' },
            },
            required: ['name', 'code'],
          },
        },
        flowMermaid: {
          type: 'string',
          description: 'Optional custom Flow Mermaid. Omit to auto-generate from the cells.',
        },
      },
      required: ['cells'],
      additionalProperties: false,
    },
  },
]

function parseToolArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    /* fall through */
  }
  return {}
}

export function formatFileToolResult(result: AiFileToolResult): string {
  if (result.ok) return result.output
  return `Error: ${result.error}`
}

export async function executeAiFileTool(
  call: AiToolCall,
  ctx: CelloEnvironmentContext,
  fs: AiProjectFs = defaultAiProjectFs(),
): Promise<AiFileToolResult> {
  const args = parseToolArgs(call.arguments)
  if (call.name === 'list_project_files') {
    return listAgentProjectFiles(ctx, fs)
  }
  if (call.name === 'read_project_file') {
    return readAgentProjectFile(ctx, args.path, fs)
  }
  if (call.name === 'write_project_file') {
    return writeAgentProjectFile(ctx, args.path, args.contents, fs)
  }
  if (call.name === 'apply_project_structure') {
    return applyProjectStructure(ctx, args, fs)
  }
  return { ok: false, error: `Unknown tool: ${call.name}` }
}
