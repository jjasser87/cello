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
  /** BYO AI keys — encrypted in userData via safeStorage; never returns secret values. */
  listAiKeysSync() {
    return ipcRenderer.sendSync('cello:list-ai-keys-sync')
  },
  setAiKeySync(provider, key) {
    return ipcRenderer.sendSync('cello:set-ai-key-sync', { provider, key })
  },
  removeAiKeySync(provider) {
    return ipcRenderer.sendSync('cello:remove-ai-key-sync', { provider })
  },
  aiChat(payload) {
    return ipcRenderer.invoke('cello:ai-chat', payload)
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
  openFolderPath(root) {
    return ipcRenderer.invoke('cello:open-folder-path', { root })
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
