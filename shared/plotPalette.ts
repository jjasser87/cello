/** Default cello-wood palette for structured cello.plot helpers. */
export const CELLO_PLOT_COLORS = [
  '#c48a3a',
  '#e0a84a',
  '#8b5a2b',
  '#d4c08a',
  '#a67c52',
  '#f0d9a8',
  '#b47830',
  '#6b4018',
] as const

export const MINIMAL_PLOT_COLORS = [
  '#c4b8a8',
  '#8a8074',
  '#e8dfd4',
  '#5c554c',
  '#a89a88',
  '#3d3832',
] as const

export type PlotThemeName = 'cello' | 'minimal'

export function resolvePlotColors(
  colors: string[] | undefined,
  theme: PlotThemeName | undefined,
  count = 1,
): string[] {
  const base =
    colors && colors.length > 0
      ? colors
      : theme === 'minimal'
        ? [...MINIMAL_PLOT_COLORS]
        : [...CELLO_PLOT_COLORS]
  if (count <= base.length) return base.slice(0, Math.max(1, count))
  const out: string[] = []
  for (let i = 0; i < count; i += 1) out.push(base[i % base.length]!)
  return out
}
