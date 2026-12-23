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
    description: 'List files in the open project folder. Fails if no folder is open.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'read_project_file',
    description: 'Read a project file by relative path. Fails if no folder is open.',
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
      'Update an existing project file, or create cello.json / the language source / .cello/ui.json. Do not invent extra files. Prefer apply_project_structure for cells, Explain markdown, and Flow.',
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
      'Write a multi-cell project. Each cell needs name, code, and Explain markdown with Checks. Writes cello.json, sources, and Flow.',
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
                description: 'Explain markdown with Purpose through Caveats, including Checks.',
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

const MAX_TOOL_RESULT_CHARS = 4_000

export function formatFileToolResult(result: AiFileToolResult): string {
  const text = result.ok ? result.output : `Error: ${result.error}`
  if (text.length <= MAX_TOOL_RESULT_CHARS) return text
  return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n…(truncated)`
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
