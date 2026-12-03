import type { Cell, CellKind, CellStatus } from '../types.ts'

/** True when the cell is a major stage (container), not runnable code. */
export function isGroupCell(cell: Pick<Cell, 'kind'>): boolean {
  return cell.kind === 'group'
}

/** True when the cell holds runnable source (default / legacy cells). */
export function isCodeCell(cell: Pick<Cell, 'kind'>): boolean {
  return !isGroupCell(cell)
}

export function cellParentId(cell: Pick<Cell, 'parentId'>): string | null {
  return cell.parentId ?? null
}

/** Children of a group in document order (contiguous after the group when normalized). */
export function childrenOf(cells: Cell[], groupId: string): Cell[] {
  return cells.filter((cell) => isCodeCell(cell) && cellParentId(cell) === groupId)
}

/** Top-level cells (groups + ungrouped code) in document order. */
export function topLevelCells(cells: Cell[]): Cell[] {
  return cells.filter((cell) => cellParentId(cell) === null)
}

/** Runnable code cells in document order (skips group containers). */
export function codeCellsInOrder(cells: Cell[]): Cell[] {
  return cells.filter(isCodeCell)
}

/**
 * Cells shown in nav / Cells panel when respecting collapse:
 * groups always; children only when their parent is expanded.
 */
export function visibleCells(cells: Cell[]): Cell[] {
  const collapsed = new Set(
    cells.filter((cell) => isGroupCell(cell) && cell.collapsed).map((cell) => cell.id),
  )
  return cells.filter((cell) => {
    const parent = cellParentId(cell)
    if (parent == null) return true
    return !collapsed.has(parent)
  })
}

/** Auto summary for a major stage from its subcell names. */
export function groupSummary(cells: Cell[], groupId: string): string {
  const kids = childrenOf(cells, groupId)
  if (kids.length === 0) return 'Empty stage — add subcells for the steps inside.'
  const names = kids.map((cell) => cell.name.trim() || 'Untitled')
  if (names.length === 1) return names[0]
  if (names.length === 2) return `${names[0]} · ${names[1]}`
  return `${names.slice(0, -1).join(' · ')} · ${names[names.length - 1]}`
}

/** Aggregate status for a group from its children. */
export function groupStatus(cells: Cell[], groupId: string): CellStatus {
  const kids = childrenOf(cells, groupId)
  if (kids.some((cell) => cell.status === 'running')) return 'running'
  if (kids.some((cell) => cell.status === 'error')) return 'error'
  if (kids.length > 0 && kids.every((cell) => cell.status === 'ok')) return 'ok'
  return 'idle'
}

/** Display index label: top-level 1, 2, …; children 1.1, 1.2 under their group. */
export function cellIndexLabel(cells: Cell[], cellId: string): string {
  const cell = cells.find((item) => item.id === cellId)
  if (!cell) return '?'
  const tops = topLevelCells(cells)
  const parent = cellParentId(cell)
  if (parent == null) {
    const index = tops.findIndex((item) => item.id === cellId)
    return index >= 0 ? String(index + 1) : '?'
  }
  const groupIndex = tops.findIndex((item) => item.id === parent)
  const kids = childrenOf(cells, parent)
  const childIndex = kids.findIndex((item) => item.id === cellId)
  if (groupIndex < 0 || childIndex < 0) return '?'
  return `${groupIndex + 1}.${childIndex + 1}`
}

/**
 * Normalize hierarchy: drop invalid parentIds, force groups to top-level,
 * keep children contiguous immediately after their group, preserve relative order.
 */
export function normalizeCellHierarchy(cells: Cell[]): Cell[] {
  const byId = new Map(cells.map((cell) => [cell.id, cell]))
  const groupIds = new Set(
    cells.filter((cell) => isGroupCell(cell)).map((cell) => cell.id),
  )

  const cleaned = cells.map((cell) => {
    if (isGroupCell(cell)) {
      return {
        ...cell,
        kind: 'group' as const,
        parentId: null,
        code: '',
        collapsed: Boolean(cell.collapsed),
      }
    }
    const parent = cellParentId(cell)
    const validParent = parent && groupIds.has(parent) && byId.has(parent) ? parent : null
    return {
      ...cell,
      kind: 'code' as const,
      parentId: validParent,
      collapsed: false,
    }
  })

  const tops = cleaned.filter((cell) => cellParentId(cell) === null)
  const used = new Set<string>()
  const out: Cell[] = []

  for (const top of tops) {
    if (used.has(top.id)) continue
    out.push(top)
    used.add(top.id)
    if (isGroupCell(top)) {
      for (const child of cleaned) {
        if (cellParentId(child) === top.id && !used.has(child.id)) {
          out.push(child)
          used.add(child.id)
        }
      }
    }
  }

  // Orphans that somehow remained (should be rare after cleaning).
  for (const cell of cleaned) {
    if (!used.has(cell.id)) {
      out.push({ ...cell, parentId: null })
      used.add(cell.id)
    }
  }

  return out
}

function siblingScope(cells: Cell[], cellId: string): { parentId: string | null; ids: string[] } {
  const cell = cells.find((item) => item.id === cellId)
  if (!cell) return { parentId: null, ids: [] }
  const parentId = cellParentId(cell)
  if (parentId != null) {
    return {
      parentId,
      ids: childrenOf(cells, parentId).map((item) => item.id),
    }
  }
  return {
    parentId: null,
    ids: topLevelCells(cells).map((item) => item.id),
  }
}

/**
 * Move a cell among its siblings. Groups move with their children as a block.
 * Returns the same array reference when the move is a no-op.
 */
export function moveCellAmongSiblings(
  cells: Cell[],
  cellId: string,
  direction: -1 | 1,
): Cell[] {
  const normalized = normalizeCellHierarchy(cells)
  const { ids } = siblingScope(normalized, cellId)
  const index = ids.indexOf(cellId)
  const target = index + direction
  if (index < 0 || target < 0 || target >= ids.length) return cells

  const order = [...ids]
  const [item] = order.splice(index, 1)
  order.splice(target, 0, item)

  const byId = new Map(normalized.map((cell) => [cell.id, cell]))
  const next: Cell[] = []
  const emitTop = (id: string) => {
    const cell = byId.get(id)
    if (!cell) return
    next.push(cell)
    if (isGroupCell(cell)) {
      for (const child of childrenOf(normalized, cell.id)) {
        next.push(child)
      }
    }
  }

  if (siblingScope(normalized, cellId).parentId != null) {
    // Rebuild full list but reorder only within that group's children.
    const parentId = siblingScope(normalized, cellId).parentId!
    for (const cell of normalized) {
      if (cellParentId(cell) === parentId) continue
      next.push(cell)
      if (cell.id === parentId) {
        for (const id of order) {
          const child = byId.get(id)
          if (child) next.push(child)
        }
      }
    }
    return normalizeCellHierarchy(next)
  }

  for (const id of order) emitTop(id)
  return normalizeCellHierarchy(next)
}

/** Insert `newCell` after `afterId` (or at end). Honors group membership. */
export function insertCellAfter(
  cells: Cell[],
  newCell: Cell,
  afterId?: string | null,
): Cell[] {
  const normalized = normalizeCellHierarchy(cells)
  if (!afterId) {
    return normalizeCellHierarchy([...normalized, newCell])
  }
  const after = normalized.find((cell) => cell.id === afterId)
  if (!after) {
    return normalizeCellHierarchy([...normalized, newCell])
  }

  let insert: Cell = { ...newCell }
  let spliceAt = normalized.findIndex((cell) => cell.id === afterId) + 1

  if (isGroupCell(after)) {
    // Selecting a group + Add → append as last child (unless the new cell is a group).
    const kids = childrenOf(normalized, after.id)
    if (isGroupCell(insert)) {
      // Groups stay top-level: place after the whole group block.
      spliceAt = normalized.findIndex((cell) => cell.id === afterId) + 1 + kids.length
      insert = { ...insert, parentId: null }
    } else {
      insert = { ...insert, parentId: after.id, kind: 'code' }
      spliceAt = normalized.findIndex((cell) => cell.id === afterId) + 1 + kids.length
    }
  } else if (cellParentId(after) != null) {
    if (isGroupCell(insert)) {
      // New group after a child → place after the whole parent group block.
      const parentId = cellParentId(after)!
      const parentIndex = normalized.findIndex((cell) => cell.id === parentId)
      const kids = childrenOf(normalized, parentId)
      spliceAt = parentIndex + 1 + kids.length
      insert = { ...insert, parentId: null }
    } else {
      insert = { ...insert, parentId: cellParentId(after), kind: 'code' }
    }
  } else {
    insert = {
      ...insert,
      parentId: isGroupCell(insert) ? null : null,
    }
  }

  const next = [...normalized]
  next.splice(spliceAt, 0, insert)
  return normalizeCellHierarchy(next)
}

/**
 * Remove a cell. Deleting a group also removes its children.
 * Returns remaining cells (may be empty — caller seeds a blank cell).
 */
export function removeCellTree(cells: Cell[], cellId: string): Cell[] {
  const normalized = normalizeCellHierarchy(cells)
  const target = normalized.find((cell) => cell.id === cellId)
  if (!target) return cells
  const removeIds = new Set<string>([cellId])
  if (isGroupCell(target)) {
    for (const child of childrenOf(normalized, cellId)) {
      removeIds.add(child.id)
    }
  }
  return normalizeCellHierarchy(normalized.filter((cell) => !removeIds.has(cell.id)))
}

/** Toggle collapse on a group; no-op for code cells. */
export function toggleGroupCollapsed(cells: Cell[], groupId: string): Cell[] {
  return cells.map((cell) =>
    cell.id === groupId && isGroupCell(cell)
      ? { ...cell, collapsed: !cell.collapsed }
      : cell,
  )
}

/**
 * Cell ids whose Plot / Data / Console artifacts belong with the selection.
 * Stages have no own artifacts — return their children's ids instead.
 */
export function artifactScopeIds(cells: Cell[], activeCellId: string): string[] {
  const active = cells.find((cell) => cell.id === activeCellId)
  if (active && isGroupCell(active)) {
    return childrenOf(cells, activeCellId).map((child) => child.id)
  }
  return [activeCellId]
}

/** Helper panels that show per-cell run artifacts. */
const OUTPUT_PANELS = new Set(['plot', 'data', 'console'])

/**
 * When browsing cells while an output helper is open, prefer the panel that
 * matches what the selection actually produced.
 *
 * Plot cells that also `cello.load` a table (demo 5.1) would otherwise keep
 * showing Data after Run all — the calibration plot looked "missing" until the
 * user manually clicked Plot. Prefer plot > data > console when artifacts exist.
 */
export function preferredOutputPanel(args: {
  currentPanel: string
  hasPlot: boolean
  hasTable: boolean
  hasConsole: boolean
}): string {
  if (!OUTPUT_PANELS.has(args.currentPanel)) return args.currentPanel
  if (args.hasPlot) return 'plot'
  if (args.hasTable) return 'data'
  if (args.hasConsole) return 'console'
  return args.currentPanel
}

/**
 * Expand the parent stage when `cellId` is a hidden subcell so nav / Cells list
 * can show the active child.
 */
export function expandAncestors(cells: Cell[], cellId: string): Cell[] {
  const cell = cells.find((item) => item.id === cellId)
  const parentId = cell ? cellParentId(cell) : null
  if (!parentId) return cells
  let changed = false
  const next = cells.map((item) => {
    if (item.id === parentId && isGroupCell(item) && item.collapsed) {
      changed = true
      return { ...item, collapsed: false }
    }
    return item
  })
  return changed ? next : cells
}

/**
 * Selection order for ←/→ / Alt+↑↓ — document pipeline order.
 *
 * - Expanded stage with subcells: walk those subcells (skip the stage shell)
 *   so “next” enters the stage instead of jumping to the following stage.
 * - Collapsed (or empty) stage: one stop on the stage itself.
 * - Ungrouped code cells: included as usual.
 *
 * Cells-panel visibility still uses `visibleCells` (includes stage shells).
 */
export function pipelineNavCells(cells: Cell[]): Cell[] {
  const collapsed = new Set(
    cells.filter((cell) => isGroupCell(cell) && cell.collapsed).map((cell) => cell.id),
  )
  const out: Cell[] = []
  for (const cell of cells) {
    if (isGroupCell(cell)) {
      if (cell.collapsed || childrenOf(cells, cell.id).length === 0) {
        out.push(cell)
      }
      continue
    }
    const parent = cellParentId(cell)
    if (parent != null && collapsed.has(parent)) continue
    out.push(cell)
  }
  return out
}

/**
 * Prev/next nav sequence with the active cell forced visible.
 * Collapsed parents of `activeCellId` are expanded first — otherwise
 * `pipelineNavCells` omits hidden children and callers that coerce
 * `findIndex === -1` to `0` jump to the wrong cell (or look stuck).
 *
 * When the active cell is an expanded stage shell (not in the pipeline
 * sequence), `index` is `-1`; use `neighborInPipeline` for prev/next.
 */
export function cellNavSequence(
  cells: Cell[],
  activeCellId: string,
): { cells: Cell[]; nav: Cell[]; index: number } {
  const revealed = expandAncestors(cells, activeCellId)
  const nav = pipelineNavCells(revealed)
  return {
    cells: revealed,
    nav,
    index: nav.findIndex((cell) => cell.id === activeCellId),
  }
}

/** Previous or next cell id in pipeline selection order, or null at an end. */
export function neighborInPipeline(
  cells: Cell[],
  activeCellId: string,
  direction: -1 | 1,
): string | null {
  const { cells: revealed, nav, index } = cellNavSequence(cells, activeCellId)
  if (index >= 0) {
    const next = index + direction
    if (next < 0 || next >= nav.length) return null
    return nav[next]?.id ?? null
  }
  // Expanded stage overview: next → first subcell; prev → cell before the stage.
  const active = revealed.find((cell) => cell.id === activeCellId)
  if (!active || !isGroupCell(active) || active.collapsed) return null
  const kids = childrenOf(revealed, active.id)
  if (kids.length === 0) return null
  const firstIdx = nav.findIndex((cell) => cell.id === kids[0].id)
  if (firstIdx < 0) return null
  if (direction === 1) return kids[0].id
  if (firstIdx <= 0) return null
  return nav[firstIdx - 1]?.id ?? null
}

/** Wrap lean persisted fields onto a live Cell-shaped object. */
export function withCellKindDefaults<T extends {
  id: string
  name: string
  code: string
  kind?: CellKind
  parentId?: string | null
  collapsed?: boolean
}>(
  cell: T,
): T & { kind: CellKind; parentId: string | null; collapsed: boolean } {
  const kind: CellKind = cell.kind === 'group' ? 'group' : 'code'
  return {
    ...cell,
    kind,
    parentId: kind === 'group' ? null : (cell.parentId ?? null),
    collapsed: kind === 'group' ? Boolean(cell.collapsed) : false,
    code: kind === 'group' ? '' : cell.code,
  }
}
