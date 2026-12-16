/**
 * Folder-as-project (structure B): lean `cello.json` + `.cello/` sidecar.
 *
 * Code primary lives in the manifest. On Save we also mirror cell sources into
 * real kernel files so the File panel / disk stay in sync. Polyglot projects
 * write one file per language that has cells (`analysis.R` / `.py` / `.jl` /
 * `.js`). Run artifacts under `.cello/runs` are opt-in. Project keeps a primary
 * `language`; cells may optionally declare their own kernel. Tabular handoff
 * uses `.cello/bridge` via `cello.export` / `cello.load`.
 */
import type { KernelLanguage, PanelId, ProjectMeta } from '../types.ts'
import {
  PROJECT_FORMAT,
  defaultProjectName,
  hydratePersistedCell,
  parseProject,
  serializeProject,
  stringifyProject,
  type CelloProjectV1,
  type PersistedCell,
} from './projectFile.ts'
import { ensureExplanation } from './explanation.ts'
import { cellsToScript, languagesWithCodeCells } from './script.ts'
import { normalizeCellHierarchy, withCellKindDefaults } from './cellGroups.ts'

function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

export function defaultScriptPath(language: KernelLanguage): string {
  if (language === 'r') return 'analysis.R'
  if (language === 'python') return 'analysis.py'
  if (language === 'julia') return 'analysis.jl'
  return 'analysis.js'
}

/** Kernel source extensions — adapters add rows here; layout stays language-agnostic. */
const SOURCE_EXTENSIONS: Record<KernelLanguage, readonly string[]> = {
  r: ['.R', '.r'],
  python: ['.py'],
  julia: ['.jl'],
  javascript: ['.js', '.mjs', '.cjs'],
}

function starterCells(language: KernelLanguage): PersistedCell[] {
  const id = createId('cell')
  const code =
    language === 'r'
      ? '# %% Untitled\nx <- 1:5\nx\n'
      : language === 'python'
        ? '# %% Untitled\nx = [1, 2, 3]\nx\n'
        : language === 'julia'
          ? '# %% Untitled\nx = [1, 2, 3]\nx\n'
          : '// %% Untitled\nconst x = [1, 2, 3]\nx\n'
  return [
    {
      id,
      name: 'Untitled',
      code,
      explanation: ensureExplanation(''),
      comments: [],
    },
  ]
}

export const MANIFEST_NAME = 'cello.json'
export const SIDECAR_DIR = '.cello'
export const ARTIFACTS_DIR = '.cello'
export const PROJECT_VERSION_FOLDER = 2 as const

/** Lean on-disk manifest (structure B). `files` is omitted — File panel lists disk. */
export type CelloProjectV2 = {
  format: typeof PROJECT_FORMAT
  version: typeof PROJECT_VERSION_FOLDER
  meta: ProjectMeta
  language: KernelLanguage
  /** Relative path hint (active script); not a virtual tree. */
  scriptPath: string
  activeCellId: string
  activePanel: PanelId
  cells: PersistedCell[]
  /** Sidecar directory for histories / runs / ui (default `.cello`). */
  artifactsDir: string
}

export type FolderUiState = {
  activeCellId?: string
  activePanel?: PanelId
  helperDock?: string
  saveOutputs?: boolean
  hideSidecar?: boolean
}

export function isSidecarName(name: string): boolean {
  return name === SIDECAR_DIR || name === '.cello'
}

/** Safe single-segment folder name for New project → Create folder. */
export function sanitizeFolderName(raw: string): string {
  const trimmed = raw.trim() || 'untitled'
  // Strip path separators and Windows-illegal characters; keep the leaf name only.
  const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? 'untitled'
  const cleaned = leaf
    .replace(/[<>:"|?*]/g, '-')
    .split('')
    .map((ch) => (ch.charCodeAt(0) < 32 ? '-' : ch))
    .join('')
    .replace(/\.+$/g, '')
  return cleaned.trim() || 'untitled'
}

export function manifestPath(folderRoot: string): string {
  const sep = folderRoot.includes('\\') && !folderRoot.includes('/') ? '\\' : '/'
  return `${folderRoot.replace(/[/\\]+$/, '')}${sep}${MANIFEST_NAME}`
}

export function sidecarPath(folderRoot: string, ...parts: string[]): string {
  const sep = folderRoot.includes('\\') && !folderRoot.includes('/') ? '\\' : '/'
  const root = folderRoot.replace(/[/\\]+$/, '')
  return [root, SIDECAR_DIR, ...parts].join(sep)
}

/** Build a fresh v2 manifest for an empty / new folder project. */
export function createFolderManifest(
  name: string,
  language: KernelLanguage = 'r',
  now = Date.now(),
): CelloProjectV2 {
  const cells = starterCells(language)
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION_FOLDER,
    meta: {
      name: name.trim() || defaultProjectName(),
      createdAt: now,
      updatedAt: now,
    },
    language,
    scriptPath: defaultScriptPath(language),
    activeCellId: cells[0].id,
    activePanel: 'files',
    cells,
    artifactsDir: ARTIFACTS_DIR,
  }
}

/** Serialize live workspace to lean v2 (no fake `files` tree). */
export function serializeFolderManifest(
  state: {
    cells: {
      id: string
      name: string
      code: string
      kind?: PersistedCell['kind']
      parentId?: string | null
      collapsed?: boolean
      language?: KernelLanguage
      explanation?: string
      explanationCodeHash?: string
      comments?: PersistedCell['comments']
    }[]
    activeCellId: string
    activePanel: PanelId
    language: KernelLanguage
    scriptPath: string
    meta: ProjectMeta
  },
  now = Date.now(),
): CelloProjectV2 {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION_FOLDER,
    meta: {
      name: state.meta.name.trim() || defaultProjectName(),
      createdAt: state.meta.createdAt,
      updatedAt: now,
    },
    language: state.language,
    scriptPath: state.scriptPath,
    activeCellId: state.activeCellId,
    activePanel: state.activePanel,
    cells: persistFolderCells(state.cells),
    artifactsDir: ARTIFACTS_DIR,
  }
}

function persistFolderCells(
  cells: {
    id: string
    name: string
    code: string
    kind?: PersistedCell['kind']
    parentId?: string | null
    collapsed?: boolean
    language?: KernelLanguage
    explanation?: string
    explanationCodeHash?: string
    comments?: PersistedCell['comments']
  }[],
): PersistedCell[] {
  const live = normalizeCellHierarchy(
    cells.map((cell) => {
      const shaped = withCellKindDefaults(cell)
      return {
        id: shaped.id,
        name: shaped.name,
        code: shaped.code,
        kind: shaped.kind,
        parentId: shaped.parentId,
        collapsed: shaped.collapsed,
        ...(shaped.kind !== 'group' && cell.language ? { language: cell.language } : {}),
        status: 'idle' as const,
        explanation: ensureExplanation(cell.explanation),
        ...(cell.explanationCodeHash ? { explanationCodeHash: cell.explanationCodeHash } : {}),
        comments: Array.isArray(cell.comments) ? cell.comments : [],
      }
    }),
  )
  return live.map((cell) => {
    const out: PersistedCell = {
      id: cell.id,
      name: cell.name,
      code: cell.kind === 'group' ? '' : cell.code,
      explanation: cell.explanation ?? ensureExplanation(''),
      comments: cell.comments ?? [],
    }
    if (cell.kind === 'group') out.kind = 'group'
    if (cell.parentId) out.parentId = cell.parentId
    if (cell.kind === 'group' && cell.collapsed) out.collapsed = true
    if (cell.kind !== 'group' && cell.language) out.language = cell.language
    if (cell.explanationCodeHash) out.explanationCodeHash = cell.explanationCodeHash
    return out
  })
}

export function stringifyFolderManifest(project: CelloProjectV2): string {
  return `${JSON.stringify(project, null, 2)}\n`
}

function normalizeRelPath(relativePath: string): string {
  return relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
}

function isManifestRelPath(relativePath: string): boolean {
  const normalized = normalizeRelPath(relativePath)
  if (!normalized) return false
  if (normalized.toLowerCase() === MANIFEST_NAME.toLowerCase()) return true
  const base = normalized.split('/').pop() ?? ''
  return base.toLowerCase() === MANIFEST_NAME.toLowerCase()
}

/** True when `relativePath` looks like a kernel source file for `language`. */
export function isKernelSourcePath(
  relativePath: string,
  language: KernelLanguage,
): boolean {
  return kernelLanguageFromSourcePath(relativePath) === language
}

/**
 * Which kernel owns this relative path (by extension), if any.
 * Used by Files preview + Save mirrors so sibling `.py` / `.jl` / `.R` / `.js`
 * resolve independently of the project's primary `language`.
 */
export function kernelLanguageFromSourcePath(
  relativePath: string,
): KernelLanguage | null {
  const base = normalizeRelPath(relativePath).split('/').pop() ?? ''
  if (!base || isManifestRelPath(base)) return null
  const lower = base.toLowerCase()
  for (const language of Object.keys(SOURCE_EXTENSIONS) as KernelLanguage[]) {
    if (SOURCE_EXTENSIONS[language].some((ext) => lower.endsWith(ext.toLowerCase()))) {
      return language
    }
  }
  return null
}

/**
 * Where Save should mirror cell sources on disk.
 * Prefers the active `scriptPath` when it is a kernel source file; otherwise the
 * language default (`analysis.R` / `analysis.py` / `analysis.js`). Never targets the manifest or sidecar.
 *
 * Existing folders often have `scriptPath: "cello.json"` from clicking the manifest
 * in the File panel — that must still resolve to `analysis.R`, not skip the write.
 */
export function resolveScriptMirrorPath(
  scriptPath: string,
  language: KernelLanguage,
): string {
  const normalized = normalizeRelPath(scriptPath)
  if (
    !normalized ||
    isManifestRelPath(normalized) ||
    normalized === SIDECAR_DIR ||
    normalized.startsWith(`${SIDECAR_DIR}/`)
  ) {
    return defaultScriptPath(language)
  }
  if (isKernelSourcePath(normalized, language)) {
    return normalized
  }
  return defaultScriptPath(language)
}

/**
 * Relative path for the primary on-disk source file written alongside lean
 * `cello.json`. Polyglot Saves also mirror sibling languages via
 * `planFolderSaveWrites` (see `cellsToScript` per language).
 */
export function planScriptSourcePath(state: {
  language: KernelLanguage
  scriptPath: string
}): string {
  return resolveScriptMirrorPath(state.scriptPath, state.language)
}

/**
 * Normalize a loaded manifest's scriptPath so existing folders that pointed at
 * `cello.json` (or other non-source paths) show / save the language default.
 * Does not require a new folder — same project root keeps working.
 */
export function normalizeFolderScriptPath(
  scriptPath: string,
  language: KernelLanguage,
): string {
  return resolveScriptMirrorPath(scriptPath, language)
}

export type FolderSaveFile = { relativePath: string; contents: string }

/**
 * Plan every text file folder Save must write: lean manifest + kernel source
 * mirrors (+ caller appends sidecar). Each language with runnable cells gets its
 * default script (`analysis.R` / `analysis.py` / `analysis.jl` / `analysis.js`)
 * so Files + kernels see real sources. The primary language also dual-writes a
 * non-canonical active `scriptPath` when that path differs from the default.
 */
export function planFolderSaveWrites(state: {
  cells: {
    id: string
    name: string
    code: string
    kind?: PersistedCell['kind']
    parentId?: string | null
    collapsed?: boolean
    language?: KernelLanguage
    explanation?: string
    comments?: PersistedCell['comments']
  }[]
  activeCellId: string
  activePanel: PanelId
  language: KernelLanguage
  scriptPath: string
  meta: ProjectMeta
}): { scriptPath: string; files: FolderSaveFile[] } {
  const scriptPath = planScriptSourcePath(state)
  const languages = languagesWithCodeCells(state.cells, state.language)
  // Existing single-language folders always had a primary mirror; keep that
  // guarantee even if every cell somehow lacked runnable source.
  const mirrorLanguages =
    languages.length > 0 ? languages : ([state.language] as KernelLanguage[])

  const scriptFiles = new Map<string, string>()
  for (const language of mirrorLanguages) {
    const contents = cellsToScript(state.cells, language, state.language)
    const canonical = defaultScriptPath(language)
    scriptFiles.set(canonical, contents)
    if (language === state.language && scriptPath !== canonical) {
      scriptFiles.set(scriptPath, contents)
    }
  }

  const manifest = serializeFolderManifest({ ...state, scriptPath })
  const files: FolderSaveFile[] = [
    { relativePath: MANIFEST_NAME, contents: stringifyFolderManifest(manifest) },
    ...[...scriptFiles.entries()].map(([relativePath, contents]) => ({
      relativePath,
      contents,
    })),
  ]
  return { scriptPath, files }
}

/**
 * Parse `cello.json` (v2) or a legacy `.cello` / v1 document into a v2 folder manifest.
 * Virtual `files` from v1 are dropped — disk listing replaces them.
 * Cell `code` / names / explanations / comments are required durable authoring state.
 */
export function parseFolderManifest(
  input: string | unknown,
): { ok: true; project: CelloProjectV2 } | { ok: false; error: string } {
  let data: unknown = input
  if (typeof input === 'string') {
    try {
      data = JSON.parse(input) as unknown
    } catch {
      return { ok: false, error: 'Invalid JSON' }
    }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, error: 'Project root must be an object' }
  }
  const record = data as Record<string, unknown>

  // Prefer dedicated v2 path when version is 2.
  // Coerce to v1 for the shared cell/meta parser; never invent a fake files tree
  // into the returned v2 (File panel lists disk).
  if (record.format === PROJECT_FORMAT && record.version === PROJECT_VERSION_FOLDER) {
    const parsed = parseProject({
      ...record,
      version: 1,
      // Empty files → parseProject would invent a demo tree; pass a minimal root
      // so cells/code round-trip without polluting the folder project.
      files: [
        {
          id: 'folder_root',
          name:
            typeof record.meta === 'object' &&
            record.meta !== null &&
            'name' in record.meta &&
            typeof (record.meta as { name: unknown }).name === 'string'
              ? (record.meta as { name: string }).name
              : 'project',
          kind: 'folder',
          children: [],
        },
      ],
    })
    if (!parsed.ok) return parsed
    if (parsed.project.cells.some((cell) => typeof cell.code !== 'string')) {
      return { ok: false, error: 'Folder project cells must include code strings' }
    }
    return { ok: true, project: v1ToV2(parsed.project, record) }
  }

  const parsed = parseProject(data)
  if (!parsed.ok) return parsed
  return { ok: true, project: v1ToV2(parsed.project, record) }
}

function v1ToV2(project: CelloProjectV1, raw: Record<string, unknown>): CelloProjectV2 {
  const artifactsDir =
    typeof raw.artifactsDir === 'string' && raw.artifactsDir.trim()
      ? raw.artifactsDir.trim()
      : ARTIFACTS_DIR
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION_FOLDER,
    meta: project.meta,
    language: project.language,
    scriptPath: project.scriptPath,
    activeCellId: project.activeCellId,
    activePanel: project.activePanel,
    cells: project.cells,
    artifactsDir,
  }
}

/** Convert v2 → v1 shape for workspace hydrate helpers that still expect files[]. */
export function folderManifestAsV1(project: CelloProjectV2): CelloProjectV1 {
  return {
    format: PROJECT_FORMAT,
    version: 1,
    meta: project.meta,
    language: project.language,
    scriptPath: project.scriptPath,
    activeCellId: project.activeCellId,
    activePanel: project.activePanel,
    cells: project.cells,
    files: [],
  }
}

export function hydrateFolderCells(project: CelloProjectV2) {
  return project.cells.map((cell) => hydratePersistedCell(cell))
}

/** Re-export serialize helpers used when saving a downloadable .cello from memory mode. */
export { serializeProject, stringifyProject }
