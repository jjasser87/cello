/**
 * Layout contract for the main cell editor writing surface.
 *
 * Width stays strictly 80 monospace columns. Height fills the interface
 * as the OS window resizes — content never grows the window or layout;
 * overflow scrolls inside `.code-area`. Scrollbar chrome stays hidden;
 * edge shades cue that more content can be scrolled.
 *
 * Inner scrollers use content-box sizing with 1rem vertical padding, so
 * height is `calc(100% - 2rem)` (not bare `100%`) to avoid overflowing the
 * outer `.code-surface` frame. The ribbon-track minimum lives on that frame.
 *
 * Stage / group overviews (`.stage-surface`) share the same frame metrics so
 * opening a stage never collapses the side ribbon or overlaps tool labels.
 */
export const EDITOR_SCROLL_LAYOUT = {
  writingWidth: '80ch',
  maxWritingWidth: '80ch',
  /** Content-box fill: parent 100% minus 1rem top + 1rem bottom padding. */
  frameHeight: 'calc(100% - 2rem)',
  frameMinHeight: '0',
  /** Outer `.code-surface` / `.main-window` keep the ribbon-track floor. */
  surfaceMinHeight: 'max(220px, var(--ribbon-track-min))',
  overflow: 'auto',
  whiteSpace: 'pre',
  scrollbarWidth: 'none',
} as const
