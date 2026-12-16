import type { Cell, KernelLanguage } from '../types.ts'
import { emptyExplanationTemplate } from './explanation.ts'
import { codeCellsInOrder, isCodeCell } from './cellGroups.ts'

/** Accept both `// %%` (valid JS) and `# %%` (R / Python-style) markers. */
const CELL_RE = /^(?:\/\/|#)\s*%%\s*(.*)$/

export function cellMarker(language: KernelLanguage, name = ''): string {
  const label = name.trim()
  if (language === 'r' || language === 'python' || language === 'julia') {
    return label ? `# %% ${label}` : '# %%'
  }
  return label ? `// %% ${label}` : '// %%'
}

function scriptCellLabel(cell: {
  name: string
  kind?: string
  parentId?: string | null
}, cells: { id?: string; name: string; kind?: string; parentId?: string | null }[]): string {
  const name = cell.name.trim()
  if (!cell.parentId) return name
  const parent = cells.find((item) => item.id === cell.parentId)
  const groupName = parent?.name?.trim()
  if (!groupName) return name
  return name ? `${groupName} / ${name}` : groupName
}

/**
 * Mirror runnable cells into a kernel source file.
 * Only cells whose effective language matches `language` are included
 * (per-cell override, else `projectLanguage`). Polyglot projects therefore
 * materialize one file per language (analysis.R / .py / .jl / .js).
 */
export function cellsToScript(
  cells: {
    id?: string
    name: string
    code: string
    kind?: string
    parentId?: string | null
    language?: KernelLanguage
  }[],
  language: KernelLanguage = 'javascript',
  projectLanguage: KernelLanguage = language,
): string {
  const runnable = cells.filter(
    (cell) =>
      cell.kind !== 'group' &&
      resolveCellLanguage(
        { kind: cell.kind === 'group' ? 'group' : 'code', language: cell.language },
        projectLanguage,
      ) === language,
  )
  if (runnable.length === 0) return ''
  return runnable
    .map((cell) => {
      const header = cellMarker(language, scriptCellLabel(cell, cells))
      return `${header}\n${cell.code.replace(/\s+$/, '')}`
    })
    .join('\n\n')
    .concat('\n')
}

/** Languages that have at least one runnable cell (stable kernel order). */
export function languagesWithCodeCells(
  cells: {
    kind?: string
    language?: KernelLanguage
  }[],
  projectLanguage: KernelLanguage,
): KernelLanguage[] {
  const order: KernelLanguage[] = ['r', 'python', 'julia', 'javascript']
  const present = new Set<KernelLanguage>()
  for (const cell of cells) {
    if (cell.kind === 'group') continue
    present.add(
      resolveCellLanguage(
        { kind: cell.kind === 'group' ? 'group' : 'code', language: cell.language },
        projectLanguage,
      ),
    )
  }
  return order.filter((language) => present.has(language))
}

export function scriptToCells(script: string, existing?: Cell[]): Cell[] {
  const lines = script.replace(/\r\n/g, '\n').split('\n')
  const blocks: { name: string; code: string[] }[] = []
  let current: { name: string; code: string[] } | null = null

  for (const line of lines) {
    const match = line.match(CELL_RE)
    if (match) {
      if (current) blocks.push(current)
      current = { name: match[1]?.trim() || `Cell ${blocks.length + 1}`, code: [] }
      continue
    }
    if (!current) {
      current = { name: 'Cell 1', code: [] }
    }
    current.code.push(line)
  }
  if (current) blocks.push(current)

  if (blocks.length === 0) {
    blocks.push({ name: 'Cell 1', code: [''] })
  }

  // Flat script import stays ungrouped code cells (hierarchy lives in cello.json).
  const priorCode = existing ? codeCellsInOrder(existing) : []

  return blocks.map((block, index) => {
    const prev = priorCode[index]
    const code = block.code.join('\n').replace(/^\n+/, '').replace(/\n+$/, '')
    return {
      id: prev?.id ?? createId('cell'),
      name: block.name || `Cell ${index + 1}`,
      code,
      kind: 'code' as const,
      parentId: null,
      collapsed: false,
      status: prev?.status ?? 'idle',
      error: prev?.error,
      lastRunAt: prev?.lastRunAt,
      // Keep docs/comments when re-parsing the same script order; else seed template.
      explanation: prev?.explanation ?? emptyExplanationTemplate(),
      ...(prev?.explanationCodeHash ? { explanationCodeHash: prev.explanationCodeHash } : {}),
      comments: prev?.comments ?? [],
      consoleLines: prev?.consoleLines,
    }
  })
}

/** @deprecated Prefer isCodeCell from cellGroups — kept for local script filters. */
export function scriptRunnableCells(cells: Cell[]): Cell[] {
  return cells.filter(isCodeCell)
}

export function createId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

export const STARTER_SCRIPT_JS = `// %% Load sample data
const sales = [
  { month: "Jan", revenue: 42, region: "North" },
  { month: "Feb", revenue: 51, region: "North" },
  { month: "Mar", revenue: 47, region: "South" },
  { month: "Apr", revenue: 63, region: "South" },
  { month: "May", revenue: 58, region: "North" },
  { month: "Jun", revenue: 71, region: "South" },
];

cello.table(sales, "sales");
console.log("Loaded", sales.length, "rows");

// %% Summarize by month
const byMonth = sales.map((row) => row.revenue);
const total = byMonth.reduce((sum, value) => sum + value, 0);
const average = total / byMonth.length;

console.log("Total revenue:", total);
console.log("Average:", average.toFixed(1));

// %% Plot revenue
cello.plot({
  title: "Monthly revenue",
  kind: "bar",
  labels: sales.map((row) => row.month),
  values: byMonth,
});

// %% Spotlight a region
const south = sales.filter((row) => row.region === "South");
cello.table(south, "south_sales");
console.log("South months:", south.map((row) => row.month).join(", "));
`

export const STARTER_SCRIPT_R = `# %% Load sample data
sales <- data.frame(
  month = c("Jan", "Feb", "Mar", "Apr", "May", "Jun"),
  revenue = c(42, 51, 47, 63, 58, 71),
  region = c("North", "North", "South", "South", "North", "South"),
  stringsAsFactors = FALSE
)

console$log("Loaded", nrow(sales), "rows")

# %% Summarize by month
total <- sum(sales$revenue)
average <- mean(sales$revenue)

console$log("Total revenue:", total)
console$log("Average:", round(average, 1))

# %% Plot revenue
cello.plot(list(
  title = "Monthly revenue",
  kind = "bar",
  labels = sales$month,
  values = sales$revenue
))

# %% Spotlight a region
south <- subset(sales, region == "South")
console$log("South months:", paste(south$month, collapse = ", "))
`

export const STARTER_SCRIPT_PYTHON = `# %% Load sample data
sales = [
    {"month": "Jan", "revenue": 42, "region": "North"},
    {"month": "Feb", "revenue": 51, "region": "North"},
    {"month": "Mar", "revenue": 47, "region": "South"},
    {"month": "Apr", "revenue": 63, "region": "South"},
    {"month": "May", "revenue": 58, "region": "North"},
    {"month": "Jun", "revenue": 71, "region": "South"},
]

cello.table(sales, "sales")
console.log("Loaded", len(sales), "rows")

# %% Summarize by month
by_month = [row["revenue"] for row in sales]
total = sum(by_month)
average = total / len(by_month)

console.log("Total revenue:", total)
console.log("Average:", round(average, 1))

# %% Plot revenue
cello.plot({
    "title": "Monthly revenue",
    "kind": "bar",
    "labels": [row["month"] for row in sales],
    "values": by_month,
})

# %% Spotlight a region
south = [row for row in sales if row["region"] == "South"]
cello.table(south, "south_sales")
console.log("South months:", ", ".join(row["month"] for row in south))
`

export const STARTER_SCRIPT_JULIA = `# %% Load sample data
sales = [
    Dict("month" => "Jan", "revenue" => 42, "region" => "North"),
    Dict("month" => "Feb", "revenue" => 51, "region" => "North"),
    Dict("month" => "Mar", "revenue" => 47, "region" => "South"),
    Dict("month" => "Apr", "revenue" => 63, "region" => "South"),
    Dict("month" => "May", "revenue" => 58, "region" => "North"),
    Dict("month" => "Jun", "revenue" => 71, "region" => "South"),
]

cello.table(sales, "sales")
console.log("Loaded", length(sales), "rows")

# %% Summarize by month
by_month = [row["revenue"] for row in sales]
total = sum(by_month)
average = total / length(by_month)

console.log("Total revenue:", total)
console.log("Average:", round(average, digits=1))

# %% Plot revenue
cello.plot(Dict(
    "title" => "Monthly revenue",
    "kind" => "bar",
    "labels" => [row["month"] for row in sales],
    "values" => by_month,
))

# %% Spotlight a region
south = [row for row in sales if row["region"] == "South"]
cello.table(south, "south_sales")
console.log("South months:", join([row["month"] for row in south], ", "))
`

/** @deprecated Prefer STARTER_SCRIPT_JS / STARTER_SCRIPT_R / STARTER_SCRIPT_PYTHON / STARTER_SCRIPT_JULIA */
export const STARTER_SCRIPT = STARTER_SCRIPT_JS

export function starterScript(language: KernelLanguage): string {
  if (language === 'r') return STARTER_SCRIPT_R
  if (language === 'python') return STARTER_SCRIPT_PYTHON
  if (language === 'julia') return STARTER_SCRIPT_JULIA
  return STARTER_SCRIPT_JS
}

/** One blank Untitled cell — used for empty/welcome and New project (not the sample). */
export function emptyScript(language: KernelLanguage): string {
  return `${cellMarker(language, 'Untitled')}\n`
}

export function defaultScriptPath(language: KernelLanguage): string {
  if (language === 'r') return 'analysis.R'
  if (language === 'python') return 'analysis.py'
  if (language === 'julia') return 'analysis.jl'
  return 'analysis.js'
}

export function languageLabel(language: KernelLanguage): string {
  if (language === 'r') return 'R'
  if (language === 'python') return 'Python'
  if (language === 'julia') return 'Julia'
  return 'JS'
}

/** Cycle R → Python → Julia → JS → R for palette / settings toggle. */
export function nextKernelLanguage(language: KernelLanguage): KernelLanguage {
  if (language === 'r') return 'python'
  if (language === 'python') return 'julia'
  if (language === 'julia') return 'javascript'
  return 'r'
}

/**
 * Effective kernel for a cell: optional per-cell override, else project primary.
 * Groups have no language of their own.
 */
export function resolveCellLanguage(
  cell: Pick<Cell, 'kind' | 'language'> | null | undefined,
  projectLanguage: KernelLanguage,
): KernelLanguage {
  if (!cell || cell.kind === 'group') return projectLanguage
  return cell.language ?? projectLanguage
}
