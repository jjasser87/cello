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
  return { ok: false, error: `Unknown tool: ${call.name}` }
}
