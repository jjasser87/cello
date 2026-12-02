/**
 * Layout contract for the main cell editor writing surface.
 *
 * Width stays strictly 80 monospace columns. Height fills the interface
 * as the OS window resizes — content never grows the window or layout;
 * overflow scrolls inside `.code-area`. Scrollbar chrome stays hidden;
 * edge shades cue that more content can be scrolled.
 *
 * Open helper panels / ribbon chrome may stretch to fill leftover window
 * space (height + leftover width). The editor cell must not stretch
 * horizontally — `.main-window` / `.code-area` stay on the 80ch column.
 *
 * The vertical shell uses flex-basis 0 (not height:100% cascading) so
 * maximize cannot collapse back to content-hug. `.code-surface` absolute-
 * fills `.main-window`; inner scrollers use content-box sizing with 1rem
 * vertical padding (`calc(100% - 2rem)`). The ribbon-track minimum lives
 * on `.workspace-lane`.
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
  /** `.workspace-lane` keeps the ribbon-track floor while the lane flex-grows. */
  surfaceMinHeight: 'max(220px, var(--ribbon-track-min))',
  overflow: 'auto',
  whiteSpace: 'pre',
  scrollbarWidth: 'none',
  /** Open helpers stretch the cluster; editor frame stays cell-width. */
  helpersFillCluster: '100%',
  editorFrameMaxWidth:
    'var(--cell-frame-width, calc(80ch + (var(--cell-pad-x) * 2) + (var(--cell-border) * 2)))',
} as const
