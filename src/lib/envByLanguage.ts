/**
 * Per-kernel Environment snapshots for polyglot projects.
 *
 * Each process kernel (R / Python / Julia) and the in-browser JS runtime keep
 * their own bindings. The Env panel and completions must show the snapshot for
 * the *selected cell's* language — never overwrite sibling kernels when a
 * cell in another language runs.
 */
import type { Cell, EnvBinding, KernelLanguage } from '../types.ts'
import { resolveCellLanguage } from './script.ts'

export type EnvByLanguage = Partial<Record<KernelLanguage, EnvBinding[]>>

export function emptyEnvByLanguage(): EnvByLanguage {
  return {}
}

/**
 * Language whose Env panel / completions should display for the selection.
 * Code cells use their own override; groups use a unanimous child language
 * when every subcell agrees (Python stage → Python Env), else the project
 * primary.
 */
export function resolveEnvDisplayLanguage(
  cell: Pick<Cell, 'kind' | 'language' | 'id'> | null | undefined,
  cells: Pick<Cell, 'id' | 'kind' | 'language' | 'parentId'>[],
  projectLanguage: KernelLanguage,
): KernelLanguage {
  if (!cell) return projectLanguage
  if (cell.kind !== 'group') return resolveCellLanguage(cell, projectLanguage)
  const kids = cells.filter((item) => item.parentId === cell.id && item.kind !== 'group')
  if (kids.length === 0) return projectLanguage
  const langs = kids.map((kid) => resolveCellLanguage(kid, projectLanguage))
  const first = langs[0]
  return langs.every((lang) => lang === first) ? first : projectLanguage
}

/** Bindings cached for a language (empty when that kernel has not run yet). */
export function envForLanguage(
  envByLanguage: EnvByLanguage | undefined,
  language: KernelLanguage,
): EnvBinding[] {
  return envByLanguage?.[language] ?? []
}

/**
 * Store a fresh snapshot for `language` and choose which bindings the Env
 * panel / completions should display.
 *
 * When `displayLanguage` is omitted, the panel follows the language that just
 * ran (typical after eval). Pass the selected cell's language when selecting
 * a cell so sibling caches stay intact while the panel switches.
 */
export function withLanguageEnv(
  envByLanguage: EnvByLanguage | undefined,
  language: KernelLanguage,
  env: EnvBinding[],
  displayLanguage: KernelLanguage = language,
): { envByLanguage: EnvByLanguage; env: EnvBinding[] } {
  const next: EnvByLanguage = { ...(envByLanguage ?? {}), [language]: env }
  return {
    envByLanguage: next,
    env: envForLanguage(next, displayLanguage),
  }
}

/** Merge many language snapshots (e.g. Run all) then display one of them. */
export function withLanguageEnvBatch(
  envByLanguage: EnvByLanguage | undefined,
  updates: { language: KernelLanguage; env: EnvBinding[] }[],
  displayLanguage: KernelLanguage,
): { envByLanguage: EnvByLanguage; env: EnvBinding[] } {
  let next: EnvByLanguage = { ...(envByLanguage ?? {}) }
  for (const update of updates) {
    next = { ...next, [update.language]: update.env }
  }
  return {
    envByLanguage: next,
    env: envForLanguage(next, displayLanguage),
  }
}
