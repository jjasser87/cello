/**
 * Cello Electron main process.
 *
 * Hosts the same kernel HTTP API as the Vite plugin (`createKernelSession`)
 * on a loopback server, then loads the built Vite UI from `dist/`.
 * Day-to-day development stays `npm run dev` (web + Vite middleware).
 */
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  shell,
  type BrowserWindowConstructorOptions,
  type IpcMainInvokeEvent,
  type NativeImage,
} from 'electron'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import {
  createReadStream,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { access, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  completeAiChatWithKey,
  normalizeAiChatMessages,
  normalizeAiToolDefinitions,
} from '../src/lib/aiChatHttp.ts'
import { isAiProviderId, type AiProviderId } from '../src/lib/aiProviders.ts'
import { CELLO_CONTENT_SECURITY_POLICY } from '../src/lib/cspPolicy.ts'
import {
  isPathInsideDir,
  isRealPathInsideDir,
  isSafeExternalUrl,
  resolveDistPath,
} from '../server/hostSecurity.ts'
import { createKernelSession, type KernelSession } from '../server/rKernelHost.ts'

const MANIFEST_NAME = 'cello.json'
const SIDECAR_DIR = '.cello'

/** Minimal lean manifest stub (mirrors src/lib/folderProject createFolderManifest). */
function stubFolderManifest(name: string): string {
  const now = Date.now()
  const cellId = `cell_${Math.random().toString(36).slice(2, 9)}`
  const doc = {
    format: 'cello-project',
    version: 2,
    meta: { name, createdAt: now, updatedAt: now },
    language: 'r',
    scriptPath: 'analysis.R',
    activeCellId: cellId,
    activePanel: 'files',
    cells: [
      {
        id: cellId,
        name: 'Untitled',
        code: '# %% Untitled\n',
        explanation: '',
        comments: [],
      },
    ],
    artifactsDir: '.cello',
  }
  return `${JSON.stringify(doc, null, 2)}\n`
}

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ELECTRON_DIR = path.dirname(fileURLToPath(import.meta.url))

/** Repo root in dev; `app.getAppPath()` when packaged (asar / resources/app). */
function appRoot(): string {
  return app.isPackaged ? app.getAppPath() : MODULE_ROOT
}

/** Vite UI build — inside the app package (asar-safe; Node streams it). */
function distDir(): string {
  return path.join(appRoot(), 'dist')
}

function preloadScript(): string {
  // Dev: electron/preload.cjs next to main.ts / main.mjs.
  // Packaged: same folder as main-bundle.mjs (shipped beside the asar entry).
  return path.join(ELECTRON_DIR, 'preload.cjs')
}

/**
 * Packaged installs keep process workers in `resources/kernel/{r,python,julia}`
 * (outside asar so interpreters can read them) and install R packages under
 * userData (Program Files is not writable).
 *
 * Spawn cwd must be a real directory. `app.getAppPath()` is the asar *file*
 * when packaged; using it as cwd makes `spawn(Rscript)` fail with ENOTDIR
 * (macOS) or ENOENT naming Rscript.exe (Windows) even when R is installed.
 */
function kernelSpawnRoot(): string {
  return app.isPackaged ? process.resourcesPath : MODULE_ROOT
}

function kernelSessionOptions() {
  if (!app.isPackaged) return {}
  return {
    root: kernelSpawnRoot(),
    workerPath: path.join(process.resourcesPath, 'kernel', 'r', 'worker.R'),
    libDir: path.join(app.getPath('userData'), 'r-lib'),
    pythonWorkerPath: path.join(process.resourcesPath, 'kernel', 'python', 'worker.py'),
    juliaWorkerPath: path.join(process.resourcesPath, 'kernel', 'julia', 'worker.jl'),
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
  '.ico': 'image/x-icon',
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function sendText(res: ServerResponse, status: number, body: string, type: string) {
  res.statusCode = status
  res.setHeader('Content-Type', type)
  res.setHeader('Cache-Control', 'no-store')
  res.end(body)
}

async function serveDist(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const dist = distDir()
  const resolved = resolveDistPath(dist, req.url)
  if (!resolved.ok) {
    sendText(
      res,
      resolved.status,
      resolved.status === 400 ? 'Bad Request' : 'Forbidden',
      'text/plain; charset=utf-8',
    )
    return
  }

  let target = resolved.filePath
  if (!(await pathExists(target))) {
    // SPA-style fallback for client routes (none today, but harmless).
    target = path.join(dist, 'index.html')
    if (!(await pathExists(target))) {
      sendText(
        res,
        404,
        'UI build missing. Run `npm run build` before `npm run desktop`.',
        'text/plain; charset=utf-8',
      )
      return
    }
  } else {
    const info = await stat(target)
    if (info.isDirectory()) {
      target = path.join(target, 'index.html')
      if (!(await pathExists(target))) {
        sendText(res, 404, 'Not found', 'text/plain; charset=utf-8')
        return
      }
    }
  }

  const ext = path.extname(target).toLowerCase()
  res.statusCode = 200
  res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream')
  // Local desktop host: never cache UI bundles. A rebuild + reload must pick up
  // Save/path fixes immediately (max-age left users on a stale Save that skipped .R).
  res.setHeader('Cache-Control', 'no-store')
  // Mermaid SVG uses inline styles; keep style-src able to accept them.
  if (ext === '.html') {
    res.setHeader('Content-Security-Policy', CELLO_CONTENT_SECURITY_POLICY)
  }
  createReadStream(target).pipe(res)
}

async function startHost(): Promise<{
  url: string
  close: () => Promise<void>
  session: KernelSession
  authToken: string
}> {
  if (!(await pathExists(path.join(distDir(), 'index.html')))) {
    throw new Error(
      'Missing dist/index.html. Run `npm run build` (or use `npm run desktop`, which builds first).',
    )
  }

  const authToken = randomBytes(32).toString('hex')
  const session = createKernelSession({ ...kernelSessionOptions(), authToken })
  void session.ensureStarted().catch(() => {
    /* status endpoint surfaces the reason */
  })

  const server = createServer(async (req, res) => {
    try {
      const handled = await session.handleApi(req, res)
      if (handled) return
      await serveDist(req, res)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (!res.headersSent) {
        sendText(res, 500, message, 'text/plain; charset=utf-8')
      } else {
        res.end()
      }
    }
  })

  const preferred = Number(process.env.CELLO_DESKTOP_PORT || '')
  const port = Number.isFinite(preferred) && preferred > 0 ? preferred : 0

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    // Loopback only — machine R stays local; no LAN bind.
    server.listen(port, '127.0.0.1', () => resolve())
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind desktop host on 127.0.0.1')
  }
  const url = `http://127.0.0.1:${address.port}/`
  console.log(`[cello-desktop] host ${url}`)

  const close = async () => {
    await session.shutdown()
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()))
    })
  }

  return { url, close, session, authToken }
}

type DiskEntry = {
  name: string
  kind: 'file' | 'folder'
  path: string
  children?: DiskEntry[]
}

async function listDiskTree(
  absRoot: string,
  rel: string,
  depth: number,
  maxDepth: number,
  showSidecar: boolean,
): Promise<DiskEntry[]> {
  if (depth > maxDepth) return []
  const abs = rel ? path.join(absRoot, rel) : absRoot
  let names: string[]
  try {
    names = await readdir(abs)
  } catch {
    return []
  }
  names.sort((a, b) => a.localeCompare(b))
  const out: DiskEntry[] = []
  for (const name of names) {
    if (!showSidecar && name === SIDECAR_DIR) continue
    if (name === '.git' || name === 'node_modules') continue
    const childRel = rel ? `${rel}/${name}` : name
    const childAbs = path.join(absRoot, childRel)
    let info
    try {
      info = await stat(childAbs)
    } catch {
      continue
    }
    if (info.isDirectory()) {
      const children = await listDiskTree(absRoot, childRel, depth + 1, maxDepth, showSidecar)
      out.push({ name, kind: 'folder', path: childRel.replace(/\\/g, '/'), children })
    } else if (info.isFile()) {
      out.push({ name, kind: 'file', path: childRel.replace(/\\/g, '/') })
    }
  }
  return out
}

const DESKTOP_SETTINGS_FILE = 'settings.json'
const DESKTOP_STORAGE_FILE = 'workspace-storage.json'
/** Encrypted BYO AI API keys — never stored in settings.json or project files. */
const DESKTOP_AI_SECRETS_FILE = 'ai-secrets.json'
const ALLOWED_STORAGE_KEYS = new Set(['cello.workspace.v1', 'cello.ui.v1'])

type AiSecretsFile = {
  v: 1
  /** safeStorage when available; otherwise base64 plaintext in userData only. */
  encryption: 'safeStorage' | 'none'
  keys: Partial<Record<AiProviderId, string>>
}

function encryptAiSecret(plain: string): { encryption: 'safeStorage' | 'none'; value: string } {
  if (safeStorage.isEncryptionAvailable()) {
    return {
      encryption: 'safeStorage',
      value: safeStorage.encryptString(plain).toString('base64'),
    }
  }
  // Linux without a keyring: still keep secrets out of cello.json / settings.json.
  return { encryption: 'none', value: Buffer.from(plain, 'utf8').toString('base64') }
}

function decryptAiSecret(encryption: 'safeStorage' | 'none', value: string): string | null {
  try {
    const buf = Buffer.from(value, 'base64')
    if (encryption === 'safeStorage') {
      if (!safeStorage.isEncryptionAvailable()) return null
      return safeStorage.decryptString(buf)
    }
    return buf.toString('utf8')
  } catch {
    return null
  }
}

function readAiSecretsFile(): AiSecretsFile {
  const raw = readJsonFileSync(userDataFile(DESKTOP_AI_SECRETS_FILE))
  if (!raw || raw.v !== 1 || typeof raw.keys !== 'object' || !raw.keys || Array.isArray(raw.keys)) {
    return { v: 1, encryption: 'safeStorage', keys: {} }
  }
  const encryption = raw.encryption === 'none' ? 'none' : 'safeStorage'
  const keys: Partial<Record<AiProviderId, string>> = {}
  for (const [id, val] of Object.entries(raw.keys as Record<string, unknown>)) {
    if (isAiProviderId(id) && typeof val === 'string' && val) keys[id] = val
  }
  return { v: 1, encryption, keys }
}

function writeAiSecretsFile(file: AiSecretsFile): void {
  writeJsonFileAtomicSync(userDataFile(DESKTOP_AI_SECRETS_FILE), file)
}

function listConfiguredAiProviders(): AiProviderId[] {
  const file = readAiSecretsFile()
  return (Object.keys(file.keys) as AiProviderId[]).filter((id) => Boolean(file.keys[id]))
}

function readDecryptedAiKey(provider: AiProviderId): string | null {
  const file = readAiSecretsFile()
  const enc = file.keys[provider]
  if (!enc) return null
  const plain = decryptAiSecret(file.encryption, enc)
  return plain && plain.trim() ? plain.trim() : null
}

let mainWindow: BrowserWindow | null = null
let closeHost: (() => Promise<void>) | null = null
let kernelSession: KernelSession | null = null
let kernelAuthToken: string | null = null
let windowShown = false
/** Last opened project root — set only by native dialogs; sandboxes disk IPC. */
let projectRoot: string | null = null
/** Parent folders chosen via native directory picker for New project → Create. */
const authorizedParentDirs = new Set<string>()

function userDataFile(name: string): string {
  return path.join(app.getPath('userData'), name)
}

function readJsonFileSync(filePath: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function writeJsonFileAtomicSync(filePath: string, value: unknown): void {
  const dir = path.dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tmp = `${filePath}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(tmp, filePath)
}

function registerDesktopStoreIpc() {
  ipcMain.on('cello:kernel-token-sync', (event) => {
    event.returnValue = kernelAuthToken
  })

  ipcMain.on('cello:load-settings-sync', (event) => {
    event.returnValue = readJsonFileSync(userDataFile(DESKTOP_SETTINGS_FILE))
  })

  ipcMain.on('cello:save-settings-sync', (event, payload: unknown) => {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      event.returnValue = { ok: false, error: 'Invalid settings payload' }
      return
    }
    try {
      writeJsonFileAtomicSync(userDataFile(DESKTOP_SETTINGS_FILE), payload)
      event.returnValue = { ok: true }
    } catch (err) {
      event.returnValue = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.on('cello:load-storage-sync', (event, payload: unknown) => {
    const key =
      payload && typeof payload === 'object' && 'key' in payload
        ? String((payload as { key: unknown }).key)
        : ''
    if (!ALLOWED_STORAGE_KEYS.has(key)) {
      event.returnValue = null
      return
    }
    const bag = readJsonFileSync(userDataFile(DESKTOP_STORAGE_FILE))
    const val = bag ? bag[key] : null
    event.returnValue = typeof val === 'string' ? val : null
  })

  ipcMain.on('cello:save-storage-sync', (event, payload: unknown) => {
    const body =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const key = typeof body.key === 'string' ? body.key : ''
    const value = typeof body.value === 'string' ? body.value : null
    if (!ALLOWED_STORAGE_KEYS.has(key) || value === null) {
      event.returnValue = { ok: false, error: 'Invalid storage key or value' }
      return
    }
    try {
      const filePath = userDataFile(DESKTOP_STORAGE_FILE)
      const bag = readJsonFileSync(filePath) ?? {}
      bag[key] = value
      writeJsonFileAtomicSync(filePath, bag)
      event.returnValue = { ok: true }
    } catch (err) {
      event.returnValue = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.on('cello:list-ai-keys-sync', (event) => {
    try {
      event.returnValue = listConfiguredAiProviders()
    } catch {
      event.returnValue = []
    }
  })

  ipcMain.on('cello:set-ai-key-sync', (event, payload: unknown) => {
    const body =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const provider = typeof body.provider === 'string' ? body.provider : ''
    const key = typeof body.key === 'string' ? body.key.trim() : ''
    if (!isAiProviderId(provider)) {
      event.returnValue = { ok: false, error: 'Unknown AI provider' }
      return
    }
    if (!key) {
      event.returnValue = { ok: false, error: 'API key is empty' }
      return
    }
    try {
      const sealed = encryptAiSecret(key)
      const prev = readAiSecretsFile()
      // Re-seal existing keys if encryption mode changed (e.g. keyring appeared).
      const nextKeys: Partial<Record<AiProviderId, string>> = {}
      if (sealed.encryption === prev.encryption) {
        Object.assign(nextKeys, prev.keys)
      } else {
        for (const id of listConfiguredAiProviders()) {
          const plain = readDecryptedAiKey(id)
          if (!plain) continue
          nextKeys[id] = encryptAiSecret(plain).value
        }
      }
      nextKeys[provider] = sealed.value
      writeAiSecretsFile({ v: 1, encryption: sealed.encryption, keys: nextKeys })
      event.returnValue = { ok: true }
    } catch (err) {
      event.returnValue = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.on('cello:remove-ai-key-sync', (event, payload: unknown) => {
    const body =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const provider = typeof body.provider === 'string' ? body.provider : ''
    if (!isAiProviderId(provider)) {
      event.returnValue = { ok: false, error: 'Unknown AI provider' }
      return
    }
    try {
      const file = readAiSecretsFile()
      const keys = { ...file.keys }
      delete keys[provider]
      writeAiSecretsFile({ ...file, keys })
      event.returnValue = { ok: true }
    } catch (err) {
      event.returnValue = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  })

  ipcMain.handle('cello:ai-chat', async (_event, payload: unknown) => {
    const body =
      payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const provider = typeof body.provider === 'string' ? body.provider : ''
    if (!isAiProviderId(provider)) {
      return { ok: false, error: 'Unknown AI provider', code: 'unknown' }
    }
    const messages = normalizeAiChatMessages(body.messages)
    const tools = normalizeAiToolDefinitions(body.tools)
    const toolChoice = typeof body.toolChoice === 'string' ? body.toolChoice : undefined
    const timeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : undefined
    const apiKey = readDecryptedAiKey(provider)
    if (!apiKey) {
      return {
        ok: false,
        error:
          'No AI API key configured. Add an OpenAI or Anthropic key in Settings (Command Palette → Settings → AI providers).',
        code: 'no_key',
      }
    }
    return completeAiChatWithKey(provider, apiKey, messages, { tools, toolChoice, timeoutMs })
  })
}

/** Match BrowserWindow backgroundColor / charcoal shell. */
const WINDOW_CHROME_BG = '#0c0b0a'
const WINDOW_CHROME_FG = '#c8c2b8'
const TITLE_BAR_OVERLAY_HEIGHT = 32
/**
 * macOS traffic-light inset inside the renderer drag strip.
 * Strip height is 38px (`html.is-desktop-darwin .window-chrome-drag` in CSS).
 */
const MAC_TRAFFIC_LIGHT_POSITION = { x: 12, y: 12 } as const

/** Bright theme shell — match `[data-theme='bright']` --bg / --ink. */
const WINDOW_CHROME_BRIGHT_BG = '#f3efe6'
const WINDOW_CHROME_BRIGHT_FG = '#1c1812'

type TitleBarTheme = 'dark' | 'bright'

/**
 * Windows/Linux WCO caption strip colors.
 * Dark → charcoal + light icons; Bright → cream shell + dark icons.
 */
function titleBarOverlayFor(theme: TitleBarTheme = 'dark'): {
  color: string
  symbolColor: string
  height: number
} {
  if (theme === 'bright') {
    return {
      color: WINDOW_CHROME_BRIGHT_BG,
      symbolColor: WINDOW_CHROME_BRIGHT_FG,
      height: TITLE_BAR_OVERLAY_HEIGHT,
    }
  }
  return {
    color: WINDOW_CHROME_BG,
    symbolColor: WINDOW_CHROME_FG,
    height: TITLE_BAR_OVERLAY_HEIGHT,
  }
}

function normalizeTitleBarTheme(raw: unknown): TitleBarTheme {
  return raw === 'bright' ? 'bright' : 'dark'
}

/**
 * Default: true frameless window (`frame: false`) + native overlay min/max/close.
 * Opt out with CELLO_NATIVE_FRAME=1 for the normal OS frame.
 *
 * `#27` used only `titleBarStyle: 'hidden'`, which still left Windows border
 * chrome for some users — `frame: false` removes the OS title bar. Overlay
 * keeps caption buttons without a custom UI. Windows keeps `thickFrame` so
 * the user can resize; the UI fills the window (editor stays 80ch).
 *
 * macOS keeps native traffic lights via `hiddenInset` (not `frame: false`) and
 * pins them inside the renderer drag strip so they do not cover the cell title.
 */
function nativeFrameRequested(): boolean {
  const raw = String(process.env.CELLO_NATIVE_FRAME ?? '').trim().toLowerCase()
  return raw === '1' || raw === 'true' || raw === 'yes'
}

function windowChromeOptions(): BrowserWindowConstructorOptions {
  if (nativeFrameRequested()) return {}

  // macOS: hiddenInset + trafficLightPosition keep native lights in the
  // top drag band (renderer `.window-chrome-drag` is 38px on darwin).
  // Do not set frame:false or the lights disappear.
  if (process.platform === 'darwin') {
    return {
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { ...MAC_TRAFFIC_LIGHT_POSITION },
    }
  }

  // Windows / Linux: frameless + Window Controls Overlay for min/max/close.
  // thickFrame stays enabled on win32 so edge-resize works; the renderer
  // fills that size instead of hugging the cell cluster. Seed overlay from
  // saved theme so Bright does not flash a dark caption before applyTheme.
  const saved = readJsonFileSync(userDataFile(DESKTOP_SETTINGS_FILE))
  const theme = normalizeTitleBarTheme(saved?.theme)
  return {
    frame: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlayFor(theme),
    ...(theme === 'bright' ? { backgroundColor: WINDOW_CHROME_BRIGHT_BG } : {}),
  }
}

/**
 * Apply WCO caption colors for the current app theme. Call after theme flips so
 * Bright gets a light caption strip (dark icons) and Dark stays charcoal.
 */
function applyTitleBarOverlay(
  win: BrowserWindow | null,
  theme: TitleBarTheme,
): boolean {
  if (!win || win.isDestroyed()) return false
  if (nativeFrameRequested()) return false
  if (process.platform === 'darwin') return false
  if (typeof win.setTitleBarOverlay !== 'function') return false
  try {
    win.setTitleBarOverlay(titleBarOverlayFor(theme))
    win.setBackgroundColor(
      theme === 'bright' ? WINDOW_CHROME_BRIGHT_BG : WINDOW_CHROME_BG,
    )
    return true
  } catch {
    return false
  }
}

function windowFromEvent(event: IpcMainInvokeEvent): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win || win.isDestroyed()) return null
  return win
}

function registerWindowIpc() {
  // OS window size stays user-controlled (manual resize / maximize).
  // Do not grow or shrink the frame when helpers open or close — that
  // auto-fit path was recalled after it crashed the desktop app.

  ipcMain.handle('cello:window-minimize', (event) => {
    windowFromEvent(event)?.minimize()
    return { ok: true as const }
  })

  ipcMain.handle('cello:window-maximize-toggle', (event) => {
    const win = windowFromEvent(event)
    if (!win) return { ok: false as const }
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return { ok: true as const, maximized: win.isMaximized() }
  })

  ipcMain.handle('cello:window-close', (event) => {
    windowFromEvent(event)?.close()
    return { ok: true as const }
  })

  // Sync Windows/Linux caption controls with Dark / Bright theme.
  ipcMain.handle('cello:assert-title-bar-overlay', (event, payload: unknown) => {
    const body =
      payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>)
        : {}
    const theme = normalizeTitleBarTheme(body.theme)
    const ok = applyTitleBarOverlay(windowFromEvent(event), theme)
    return { ok: true as const, applied: ok, theme }
  })
}

function sanitizeProjectFolderName(raw: unknown): string {
  const trimmed = String(raw ?? '').trim() || 'untitled'
  const leaf = trimmed.split(/[/\\]/).filter(Boolean).pop() ?? 'untitled'
  const cleaned = leaf
    .replace(/[<>:"|?*]/g, '-')
    .split('')
    .map((ch) => (ch.charCodeAt(0) < 32 ? '-' : ch))
    .join('')
    .replace(/\.+$/g, '')
  return cleaned.trim() || 'untitled'
}

async function ensureFolderProject(
  root: string,
  preferredName?: string,
): Promise<
  | { ok: true; root: string; manifestText: string; created: boolean }
  | { ok: false; error: string }
> {
  const manifest = path.join(root, MANIFEST_NAME)
  try {
    if (await pathExists(manifest)) {
      const manifestText = await readFile(manifest, 'utf8')
      return { ok: true, root, manifestText, created: false }
    }
    const name = preferredName?.trim() || path.basename(root) || 'project'
    const manifestText = stubFolderManifest(name)
    await mkdir(root, { recursive: true })
    await writeFile(manifest, manifestText, 'utf8')
    await mkdir(path.join(root, SIDECAR_DIR), { recursive: true })
    return { ok: true, root, manifestText, created: true }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

async function activateProjectRoot(root: string): Promise<void> {
  projectRoot = root
  if (!kernelSession) return
  try {
    await kernelSession.setProjectCwd(root)
  } catch {
    /* status surfaces later */
  }
}

function registerProjectIpc() {
  ipcMain.handle('cello:open-folder', async (event) => {
    const win = windowFromEvent(event)
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Use existing folder',
          buttonLabel: 'Use folder',
          properties: ['openDirectory', 'createDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Use existing folder',
          buttonLabel: 'Use folder',
          properties: ['openDirectory', 'createDirectory'],
        })
    if (result.canceled || !result.filePaths[0]) {
      return { ok: false as const, error: 'Cancelled', cancelled: true as const }
    }
    const root = path.resolve(result.filePaths[0])
    const ensured = await ensureFolderProject(root)
    if (!ensured.ok) return { ok: false as const, error: ensured.error }
    await activateProjectRoot(ensured.root)
    return {
      ok: true as const,
      root: ensured.root,
      manifestText: ensured.manifestText,
      created: ensured.created,
    }
  })

  /** Reopen last project folder on startup (no dialog). Path must already exist. */
  ipcMain.handle('cello:open-folder-path', async (_event, payload: unknown) => {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const raw = typeof body.root === 'string' ? body.root.trim() : ''
    if (!raw) {
      return { ok: false as const, error: 'Missing folder path' }
    }
    const root = path.resolve(raw)
    try {
      const info = await stat(root)
      if (!info.isDirectory()) {
        return { ok: false as const, error: 'Path is not a folder' }
      }
    } catch {
      return { ok: false as const, error: 'Folder no longer exists' }
    }
    const ensured = await ensureFolderProject(root)
    if (!ensured.ok) return { ok: false as const, error: ensured.error }
    await activateProjectRoot(ensured.root)
    return {
      ok: true as const,
      root: ensured.root,
      manifestText: ensured.manifestText,
      created: ensured.created,
    }
  })

  ipcMain.handle('cello:pick-directory', async (event) => {
    const win = windowFromEvent(event)
    const result = win
      ? await dialog.showOpenDialog(win, {
          title: 'Choose parent folder',
          buttonLabel: 'Choose this folder',
          properties: ['openDirectory', 'createDirectory'],
        })
      : await dialog.showOpenDialog({
          title: 'Choose parent folder',
          buttonLabel: 'Choose this folder',
          properties: ['openDirectory', 'createDirectory'],
        })
    if (result.canceled || !result.filePaths[0]) {
      return { ok: false as const, error: 'Cancelled', cancelled: true as const }
    }
    const chosen = path.resolve(result.filePaths[0])
    authorizedParentDirs.add(chosen)
    return { ok: true as const, path: chosen }
  })

  ipcMain.handle('cello:create-project-folder', async (_event, payload: unknown) => {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const folderName = sanitizeProjectFolderName(body.name)
    const parentRaw = typeof body.parent === 'string' ? body.parent.trim() : ''
    if (!parentRaw) {
      return {
        ok: false as const,
        error: 'Choose a parent folder before creating the project.',
      }
    }
    const parent = path.resolve(parentRaw)
    if (!authorizedParentDirs.has(parent)) {
      return {
        ok: false as const,
        error: 'Parent folder was not chosen through the folder picker.',
      }
    }
    const root = path.join(parent, folderName)
    if (!isPathInsideDir(parent, root)) {
      return { ok: false as const, error: 'Invalid project folder name.' }
    }
    // If the target already exists with a Cello project, open it instead of clobbering.
    const ensured = await ensureFolderProject(root, folderName)
    if (!ensured.ok) return { ok: false as const, error: ensured.error }
    await activateProjectRoot(ensured.root)
    return {
      ok: true as const,
      root: ensured.root,
      manifestText: ensured.manifestText,
      created: ensured.created,
    }
  })

  ipcMain.handle('cello:list-folder', async (_event, payload: unknown) => {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const root = typeof body.root === 'string' ? path.resolve(body.root) : ''
    if (!root) return { ok: false as const, error: 'Missing folder root' }
    if (!projectRoot || !(await isRealPathInsideDir(projectRoot, root))) {
      return { ok: false as const, error: 'Folder is outside the opened project' }
    }
    const showSidecar = Boolean(body.showSidecar)
    const maxDepth =
      typeof body.maxDepth === 'number' && Number.isFinite(body.maxDepth)
        ? Math.max(1, Math.min(12, Math.floor(body.maxDepth)))
        : 6
    try {
      const entries = await listDiskTree(root, '', 1, maxDepth, showSidecar)
      return { ok: true as const, entries }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('cello:read-text', async (_event, payload: unknown) => {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const target = typeof body.path === 'string' ? path.resolve(body.path) : ''
    if (!target) return { ok: false as const, error: 'Missing path' }
    if (!projectRoot || !(await isRealPathInsideDir(projectRoot, target))) {
      return { ok: false as const, error: 'Path is outside the opened project' }
    }
    try {
      const text = await readFile(target, 'utf8')
      return { ok: true as const, text }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('cello:write-text', async (_event, payload: unknown) => {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const target = typeof body.path === 'string' ? path.resolve(body.path) : ''
    const contents = typeof body.contents === 'string' ? body.contents : null
    if (!target || contents === null) return { ok: false as const, error: 'Missing path or contents' }
    if (!projectRoot || !(await isRealPathInsideDir(projectRoot, target))) {
      return { ok: false as const, error: 'Path is outside the opened project' }
    }
    try {
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, contents, 'utf8')
      return { ok: true as const }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })

  ipcMain.handle('cello:set-project-cwd', async (_event, payload: unknown) => {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
    const raw = body.cwd
    const cwd =
      raw === null || raw === undefined || raw === ''
        ? null
        : path.resolve(String(raw))
    if (cwd === null) {
      projectRoot = null
    } else if (!projectRoot || !(await isRealPathInsideDir(projectRoot, cwd))) {
      // Never let renderer IPC expand `projectRoot` outside native-dialog folders.
      return { ok: false as const, error: 'Path is outside the opened project' }
    }
    if (!kernelSession) return { ok: false as const, error: 'Kernel host not ready' }
    try {
      await kernelSession.setProjectCwd(cwd)
      return { ok: true as const, cwd }
    } catch (err) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) }
    }
  })
}

/**
 * App / window icon candidates.
 *
 * - Dev (`npm run desktop`): prefer platform-native build icons (Notion mark).
 *   macOS uses the opaque full-tile `icon.icns` / `icon-mac.png`.
 * - Packaged: `build/` is not shipped; Windows/Linux fall back to `dist/cello-logo.png`
 *   (Vite copies `public/`). Packaged Windows/mac also get the mark from electron-builder
 *   `win.icon` / `mac.icon` baked into the exe / `.app`.
 *
 * BrowserWindow `icon` is ignored on macOS; Dock needs `app.dock.setIcon`.
 * Packaged macOS skips setIcon so the bundle `.icns` stays on the Dock.
 * Load via buffer so asar-packaged `dist/` paths work with `nativeImage`.
 */
async function resolveAppIconImage(): Promise<NativeImage | undefined> {
  const candidates =
    process.platform === 'darwin'
      ? [
          path.join(appRoot(), 'build', 'icon.icns'),
          path.join(appRoot(), 'build', 'icon-mac.png'),
        ]
      : process.platform === 'win32'
        ? [
            path.join(appRoot(), 'build', 'icon.ico'),
            path.join(appRoot(), 'build', 'icon.png'),
            path.join(distDir(), 'cello-logo.png'),
            path.join(appRoot(), 'public', 'cello-logo.png'),
          ]
        : [
            path.join(appRoot(), 'build', 'icon.png'),
            path.join(distDir(), 'cello-logo.png'),
            path.join(appRoot(), 'public', 'cello-logo.png'),
          ]
  for (const candidate of candidates) {
    if (!(await pathExists(candidate))) continue
    try {
      // createFromPath supports .icns on macOS / .ico on Windows; asar paths often
      // return empty — fall back to buffer (PNG/JPEG) so packaged dist/cello-logo.png
      // still loads.
      let image = nativeImage.createFromPath(candidate)
      if (image.isEmpty()) {
        image = nativeImage.createFromBuffer(await readFile(candidate))
      }
      if (!image.isEmpty()) return image
    } catch {
      /* try next candidate */
    }
  }
  return undefined
}

/**
 * macOS Dock: BrowserWindow `icon` does not apply; set explicitly when available.
 * Packaged apps already carry the full-tile `.icns` in the bundle — do not replace
 * it with a runtime image.
 */
function applyDockIcon(icon: NativeImage | undefined) {
  if (!icon || process.platform !== 'darwin' || !app.dock) return
  if (app.isPackaged) return
  app.dock.setIcon(icon)
}

async function createWindow(url: string) {
  windowShown = false
  const icon = await resolveAppIconImage()
  applyDockIcon(icon)
  mainWindow = new BrowserWindow({
    // Default OS window size; UI fills it. Editor writing surface stays 80ch.
    width: 1100,
    height: 720,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: WINDOW_CHROME_BG,
    title: 'Cello',
    autoHideMenuBar: true,
    ...(icon ? { icon } : {}),
    ...windowChromeOptions(),
    webPreferences: {
      preload: preloadScript(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isSafeExternalUrl(target)) {
      void shell.openExternal(target)
    }
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    mainWindow = null
    windowShown = false
  })

  mainWindow.once('ready-to-show', () => {
    if (!windowShown && mainWindow && !mainWindow.isDestroyed()) {
      windowShown = true
      mainWindow.show()
    }
  })
  // Fallback if ready-to-show never fires (older Electron / failed load).
  const showFallback = setTimeout(() => {
    if (!windowShown && mainWindow && !mainWindow.isDestroyed()) {
      windowShown = true
      mainWindow.show()
    }
  }, 2500)
  mainWindow.once('closed', () => clearTimeout(showFallback))

  await mainWindow.loadURL(url)
}

let hostUrl: string | null = null

// Windows taskbar / toast grouping + notification icon identity (matches appId).
// Call before ready so the shell associates the process with Cello, not Electron.
if (process.platform === 'win32') {
  app.setAppUserModelId('app.cello.desktop')
}

app.whenReady().then(async () => {
  registerDesktopStoreIpc()
  registerWindowIpc()
  registerProjectIpc()
  try {
    const host = await startHost()
    closeHost = host.close
    kernelSession = host.session
    kernelAuthToken = host.authToken
    hostUrl = host.url
    await createWindow(host.url)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error('[cello-desktop]', message)
    app.quit()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && hostUrl) {
      void createWindow(hostUrl)
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

let isQuitting = false
app.on('before-quit', (event) => {
  if (isQuitting) return
  const closer = closeHost
  if (!closer) {
    // Drop the session secret so a stale renderer cannot reuse it after restart.
    kernelAuthToken = null
    kernelSession = null
    hostUrl = null
    return
  }

  // Await SIGTERM→kill of R/Python/Julia so quit cannot orphan workers.
  event.preventDefault()
  isQuitting = true
  closeHost = null
  hostUrl = null
  // Drop the session secret so a stale renderer cannot reuse it after restart.
  kernelAuthToken = null
  kernelSession = null
  void closer()
    .catch(() => {
      /* ignore shutdown races */
    })
    .finally(() => {
      app.quit()
    })
})
