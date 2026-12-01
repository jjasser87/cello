/**
 * Layout contract for the main cell editor writing surface.
 *
 * Width stays strictly 80 monospace columns. Height fills the interface
 * (min: ribbon track) as the OS window resizes — content never grows the
 * window or layout; overflow scrolls inside `.code-area`. Scrollbar chrome
 * stays hidden; edge shades cue that more content can be scrolled.
 *
 * Stage / group overviews (`.stage-surface`) share the same frame metrics so
 * opening a stage never collapses the side ribbon or overlaps tool labels.
 */
export const EDITOR_SCROLL_LAYOUT = {
  writingWidth: '80ch',
  maxWritingWidth: '80ch',
  /** Flex fill with the OS window; CSS also sets min-height to the ribbon track. */
  frameHeight: '100%',
  frameMinHeight: 'max(220px, var(--ribbon-track-min))',
  overflow: 'auto',
  whiteSpace: 'pre',
  scrollbarWidth: 'none',
} as const
