/**
 * Folder-open listing policy for Structure B.
 *
 * `ui.json` may set `hideSidecar: false` (demos that want `.cello/` visible).
 * The first disk listing must honor that flag — otherwise Files shows
 * "Show .cello/" checked while the sidecar is missing from the tree, which
 * looks like Cello deleted the project environment.
 */
export function showSidecarForOpen(hideSidecar: boolean | undefined | null): boolean {
  // Default matches WorkspaceState / applyOpenedFolder: hide unless ui says show.
  const hidden = hideSidecar ?? true
  return !hidden
}
