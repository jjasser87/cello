/**
 * Preload bridge for the Cello desktop shell.
 * Kept as CommonJS so Electron can load it without a bundler step.
 */
'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('celloDesktop', {
  isDesktop: true,
  /** Node process.platform — used for macOS traffic-light layout CSS. */
  platform: process.platform,
  /**
   * Legacy hug-window bridge. Main ignores resize and keeps the OS window size;
   * the UI fills the window while the editor stays 80ch.
   */
  setContentSize(width, height) {
    return ipcRenderer.invoke('cello:set-content-size', { width, height })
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
