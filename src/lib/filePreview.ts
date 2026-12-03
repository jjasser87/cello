/**
 * Files helper inline preview — selection state + text/binary shaping.
 *
 * Disk projects read via desktop `readTextFile`. Virtual trees synthesize each
 * kernel source mirror (`.R` / `.py` / `.jl` / `.js`) from cells of that
 * language; non-source placeholders still explain that a folder project is needed.
 */

export const FILE_PREVIEW_LIMITS = {
  /** Cap shown characters so huge logs do not freeze the helper. */
  maxChars: 80_000,
  /** Sample used when sniffing whether utf8 text is actually binary. */
  sniffChars: 8_192,
} as const

/** Toggle: click same file again closes; only one preview open at a time. */
export function toggleFilePreview(
  current: string | null,
  id: string,
): string | null {
  return current === id ? null : id
}

/** Drop selection when the node disappears from the tree. */
export function resolveFilePreviewId(
  current: string | null,
  ids: readonly string[],
): string | null {
  if (current === null) return null
  return ids.includes(current) ? current : null
}

const BINARY_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'tif',
  'tiff',
  'pdf',
  'zip',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'tar',
  'woff',
  'woff2',
  'ttf',
  'otf',
  'eot',
  'mp3',
  'mp4',
  'mov',
  'wav',
  'avi',
  'mkv',
  'webm',
  'ogg',
  'flac',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'dat',
  'parquet',
  'feather',
  'arrow',
  'pkl',
  'pickle',
  'rds',
  'rda',
  'rdata',
  'sqlite',
  'db',
  'wasm',
  'class',
  'o',
  'a',
  'pyc',
  'pyo',
  'dmg',
  'pkg',
  'deb',
  'rpm',
  'iso',
])

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'rst',
  'r',
  'rmd',
  'qmd',
  'py',
  'jl',
  'js',
  'jsx',
  'ts',
  'tsx',
  'mjs',
  'cjs',
  'json',
  'jsonc',
  'json5',
  'csv',
  'tsv',
  'xml',
  'html',
  'htm',
  'css',
  'scss',
  'less',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'env',
  'sh',
  'bash',
  'zsh',
  'ps1',
  'bat',
  'cmd',
  'sql',
  'rproj',
  'gitignore',
  'gitattributes',
  'editorconfig',
  'dockerfile',
  'makefile',
  'cmake',
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'hh',
  'java',
  'kt',
  'go',
  'rs',
  'rb',
  'php',
  'swift',
  'scala',
  'lua',
  'pl',
  'pm',
  'tex',
  'bib',
  'log',
  'lock',
  'svg',
])

export function fileExtension(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name
  if (base.startsWith('.') && !base.slice(1).includes('.')) {
    return base.slice(1).toLowerCase()
  }
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** True when the extension is a known binary / non-text format. */
export function isBinaryExtension(name: string): boolean {
  const ext = fileExtension(name)
  return Boolean(ext) && BINARY_EXTENSIONS.has(ext)
}

/** True when the extension is a common text/code format. */
export function isTextExtension(name: string): boolean {
  const base = name.split(/[/\\]/).pop() ?? name
  const lower = base.toLowerCase()
  if (
    lower === 'dockerfile' ||
    lower === 'makefile' ||
    lower === 'license' ||
    lower === 'readme' ||
    lower === 'cello.json' ||
    lower.startsWith('.')
  ) {
    return true
  }
  const ext = fileExtension(name)
  return Boolean(ext) && TEXT_EXTENSIONS.has(ext)
}

/**
 * Heuristic: treat buffers with NUL bytes or a high control-char ratio as binary.
 * Call on a utf8 decode of the file (or a sniff prefix).
 */
export function looksLikeBinaryText(text: string): boolean {
  const sample = text.slice(0, FILE_PREVIEW_LIMITS.sniffChars)
  if (!sample) return false
  if (sample.includes('\u0000')) return true
  let control = 0
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i)
    // Allow tab / LF / CR; count other C0 controls + DEL.
    if ((code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127) {
      control++
    }
  }
  return control / sample.length > 0.05
}

export function truncatePreviewText(
  text: string,
  max = FILE_PREVIEW_LIMITS.maxChars,
): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, max - 1))}…`, truncated: true }
}

export type FilePreviewLanguage =
  | 'r'
  | 'python'
  | 'julia'
  | 'javascript'
  | 'json'
  | 'markdown'
  | 'css'
  | 'html'
  | 'sql'
  | 'shell'
  | 'yaml'
  | 'text'

/** Best-effort language tag for mono preview chrome (not full highlight). */
export function guessPreviewLanguage(name: string): FilePreviewLanguage {
  const ext = fileExtension(name)
  switch (ext) {
    case 'r':
    case 'rmd':
      return 'r'
    case 'py':
      return 'python'
    case 'jl':
      return 'julia'
    case 'js':
    case 'jsx':
    case 'ts':
    case 'tsx':
    case 'mjs':
    case 'cjs':
      return 'javascript'
    case 'json':
    case 'jsonc':
    case 'json5':
      return 'json'
    case 'md':
    case 'markdown':
    case 'qmd':
      return 'markdown'
    case 'css':
    case 'scss':
    case 'less':
      return 'css'
    case 'html':
    case 'htm':
    case 'svg':
    case 'xml':
      return 'html'
    case 'sql':
      return 'sql'
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
    case 'bat':
    case 'cmd':
      return 'shell'
    case 'yaml':
    case 'yml':
      return 'yaml'
    default:
      return 'text'
  }
}

export type FilePreviewContent =
  | {
      status: 'ready'
      form: 'text'
      text: string
      truncated: boolean
      language: FilePreviewLanguage
    }
  | {
      status: 'ready'
      form: 'binary'
      label: string
    }
  | {
      status: 'ready'
      form: 'unavailable'
      message: string
    }
  | { status: 'error'; message: string }
  | { status: 'loading' }

/** Shape a successful text read into a preview payload (or binary fallback). */
export function shapeTextPreview(
  fileName: string,
  raw: string,
): Extract<FilePreviewContent, { status: 'ready' }> {
  if (isBinaryExtension(fileName) || looksLikeBinaryText(raw)) {
    return {
      status: 'ready',
      form: 'binary',
      label: binaryFallbackLabel(fileName),
    }
  }
  const { text, truncated } = truncatePreviewText(raw)
  return {
    status: 'ready',
    form: 'text',
    text,
    truncated,
    language: guessPreviewLanguage(fileName),
  }
}

export function binaryFallbackLabel(fileName: string): string {
  const ext = fileExtension(fileName)
  if (ext) return `Binary .${ext} file — preview not available`
  return 'Binary file — preview not available'
}

/** Collect every file node id in the project tree (for resolve guards). */
export function collectFileIds(
  nodes: readonly { id: string; kind: string; children?: readonly unknown[] }[],
): string[] {
  const out: string[] = []
  const walk = (list: typeof nodes) => {
    for (const node of list) {
      if (node.kind === 'file') out.push(node.id)
      if (Array.isArray(node.children) && node.children.length > 0) {
        walk(node.children as typeof nodes)
      }
    }
  }
  walk(nodes)
  return out
}
