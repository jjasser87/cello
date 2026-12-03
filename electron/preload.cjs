/**
 * Preload bridge for the Cello desktop shell.
 * Kept as CommonJS so Electron can load it without a bundler step.
 */
'use strict'

const { contextBridge, ipcRenderer } = require('electron')

const kernelToken = ipcRenderer.sendSync('cello:kernel-token-sync')

contextBridge.exposeInMainWorld('celloDesktop', {
  isDesktop: true,
  /** Node process.platform — used for macOS traffic-light layout CSS. */
  platform: process.platform,
  /** Per-session token sent in `X-Cello-Token` to the loopback kernel API. */
  kernelToken: typeof kernelToken === 'string' && kernelToken ? kernelToken : null,
  /** Persistent desktop settings stored in Electron userData (survives port:0 restarts). */
  loadSettingsSync() {
    return ipcRenderer.sendSync('cello:load-settings-sync')
  },
  saveSettingsSync(settings) {
    return ipcRenderer.sendSync('cello:save-settings-sync', settings)
  },
  /** Persistent desktop workspace autosave stored in Electron userData. */
  loadStorageSync(key) {
    return ipcRenderer.sendSync('cello:load-storage-sync', { key })
  },
  saveStorageSync(key, value) {
    return ipcRenderer.sendSync('cello:save-storage-sync', { key, value })
  },
  /**
   * Fit the OS window to the cell + helper cluster.
   * `options.mode`: 'grow' (helper open — never shrink) or 'exact' (collapse /
   * initial hug). Maximized / fullscreen are skipped in main.
   */
  setContentSize(width, height, options) {
    const mode =
      options && (options.mode === 'grow' || options.mode === 'exact')
        ? options.mode
        : 'exact'
    return ipcRenderer.invoke('cello:set-content-size', { width, height, mode })
  },
  minimize() {
    return ipcRenderer.invoke('cello:window-minimize')
  },
  maximizeToggle() {
    return ipcRenderer.invoke('cello:window-maximize-toggle')
  },
  close() {
    return ipcRenderer.invoke('cello:window-close')
  },
  /**
   * Sync Windows/Linux WCO caption colors (min/max/close) with app theme.
   * Bright → light strip + dark icons; Dark → charcoal + light icons.
   */
  assertTitleBarOverlay(theme) {
    return ipcRenderer.invoke('cello:assert-title-bar-overlay', { theme })
  },
  openFolder() {
    return ipcRenderer.invoke('cello:open-folder')
  },
  pickDirectory() {
    return ipcRenderer.invoke('cello:pick-directory')
  },
  createProjectFolder(name, parent) {
    return ipcRenderer.invoke('cello:create-project-folder', { name, parent })
  },
  listFolder(root, options) {
    return ipcRenderer.invoke('cello:list-folder', { root, ...(options || {}) })
  },
  readTextFile(absolutePath) {
    return ipcRenderer.invoke('cello:read-text', { path: absolutePath })
  },
  writeTextFile(absolutePath, contents) {
    return ipcRenderer.invoke('cello:write-text', { path: absolutePath, contents })
  },
  setProjectCwd(cwd) {
    return ipcRenderer.invoke('cello:set-project-cwd', { cwd })
  },
})
