# Cello

**One cell. Full focus.**

Cello is a minimalist, cell-based development environment. The main window stays on a single active cell; everything else — plots, files, environment, data, script flow, console, and an agent — lives behind a thin side ribbon you expand when you need it.

## v0.1

- Dark / charcoal shell with warm cello-wood accents
- No top header chrome — the active cell owns the viewport
- Side ribbon collapsed by default; click a mode to expand (click again / Collapse to return)
- Plain-text scripts with `# %%` (R / Python / Julia) or `// %%` (JS) cell markers
- Focused cell editor with rename / reorder / run
- Panels: Cells, Explain, Plot, Files, Env, Data, Flow (auto Mermaid-style cell graph), Console, Agent — fixed size, no nested scrollbar chrome (Flow grows with the cell / page scroll)
- **Explain** — per-cell Markdown purpose doc (Purpose / Inputs / Outputs / …) plus feedback comments for focus auditing
- **R, Python, and Julia kernels** (local process via Vite / Electron host) plus in-browser JavaScript fallback — project primary language plus optional per-cell language
- Polyglot tabular handoff: `cello.export` / `cello.load` write/read `.cello/bridge/<name>.json` (not shared memory)
- `cello.plot` / `cello.table` helpers across kernels
- Native R graphics capture: base `plot()` / printed `ggplot()` appear in Plot (PNG via the R worker); Python captures matplotlib figures when matplotlib is installed; Julia ships structured `cello.plot` (Plots.jl PNG deferred)
- Native table capture: R `data.frame` / tibble / `matrix`, Python list-of-dicts (and pandas DataFrame when installed), Julia `Vector{Dict}` / `NamedTuple` rows, plus `cello.table`
- Plot + data panels auto-expand when a cell produces them
- **History** stays in panel drop-downs only (no separate History helper): **Cells** browses prior cell source; **Plot / Console / Data** keep their own prior outputs; **Agent** shows only the current prompt and reply, and History restores an earlier AI-created project state. Browse restores the producing code and highlights added/removed/changed lines in the editor vs the prior editor content; **Revert** also deletes newer entries after a confirmation that names how many will be removed
- Cancel a running cell: Stop button in the cell toolbar, **⌘/Ctrl+.**, or palette **Stop running cell**. R / Python / Julia are interrupted with SIGINT (3 s grace); if the worker ignores it — or on Windows — the kernel process is killed and respawned, Env is cleared and the Console says so. JS cells run synchronously and can't be interrupted.
- Command palette / settings entry via ⌘/Ctrl+Shift+P (panels, Explain cell, run, language, prefs stub)
- Compact cell nav under the editor: prev/next + Alt+↑/↓ (palette Navigate commands too)
- **Files** ribbon panel — real disk tree when a folder project is open; New / Save / **Open folder** / Open `.cello` from the command palette
- Folder projects (structure B): lean **`cello.json`** + **`.cello/`** sidecar; downloadable **`.cello`** JSON still works for in-memory projects; autosave uses the same schema in `localStorage`

## Develop (with R, Python, or Julia)

1. Install the interpreter you want:
   - **R** — `Rscript` on `PATH`, Settings → R path, or `CELLO_RSCRIPT`
   - **Python** — `python3` on `PATH`, Settings → Python path, or `CELLO_PYTHON`
   - **Julia** — `julia` on `PATH`, Settings → Julia path, or `CELLO_JULIA`
2. From the repo:

```bash
npm install
npm run dev
```

On first start the Vite plugin probes the default R worker (and installs `jsonlite` into `kernel/r/.lib/` when needed). Switch **Lang** to **Python** or **Julia** to start that worker on demand. Use **Run** / **Run all**.

Kernel helpers in R:

```r
cello.table(sales, "sales")
cello.plot(list(
  title = "Monthly revenue",
  kind = "bar",
  labels = sales$month,
  values = sales$revenue,
  xLabel = "Month",
  yLabel = "Revenue",
  theme = "cello"
))
console$log("hello")
```

`cello.plot` is a structured helper layer (bar, line, scatter, hist, density, box, violin, heatmap, multi-series, facets, labels/colors/theme). It does **not** replace native graphics — base `plot()` / `ggplot()` / matplotlib still appear in Plot as images.

```r
# scatter
cello.plot(list(
  title = "Revenue vs index",
  kind = "scatter",
  x = seq_along(sales$revenue),
  y = sales$revenue,
  xLabel = "Index",
  yLabel = "Revenue"
))

# histogram / density
cello.plot(list(title = "Revenue hist", kind = "hist", values = sales$revenue, bins = 8))
cello.plot(list(title = "Revenue density", kind = "density", values = sales$revenue))

# box / violin by group
cello.plot(list(
  title = "By region",
  kind = "box",
  groups = list(
    list(name = "North", values = sales$revenue[sales$region == "North"]),
    list(name = "South", values = sales$revenue[sales$region == "South"])
  )
))

# heatmap
cello.plot(list(
  title = "Grid",
  kind = "heatmap",
  matrix = list(c(1, 2, 3), c(2, 4, 1), c(0, 3, 5)),
  xLabels = c("a", "b", "c"),
  yLabels = c("r1", "r2", "r3")
))

# multi-series line + legend
cello.plot(list(
  title = "Two series",
  kind = "line",
  labels = sales$month,
  series = list(
    list(name = "Revenue", values = sales$revenue),
    list(name = "Revenue + 5", values = sales$revenue + 5)
  ),
  legend = TRUE
))
```


Native graphics (no helper required) also fill Plot for that cell:

```r
plot(1:10, main = "base plot")

# optional — install ggplot2 yourself if you want ggplot
# install.packages("ggplot2")
library(ggplot2)
ggplot(data.frame(x = 1:5, y = c(2, 4, 3, 5, 4)), aes(x, y)) + geom_line()
```

Native tables (no helper required) fill Data when a cell creates or returns a rectangular object:

```r
sales <- data.frame(month = c("Jan", "Feb"), revenue = c(42, 51))
# or: as.matrix(sales) / tibble::tibble(...) / read.csv(...)
```

If R was built without PNG (or the PNG device cannot open), the cell still runs and Console notes that native plot capture is unavailable. Structured `cello.plot` keeps working either way. Explicit `cello.plot(...)` / `cello.table(...)` in a cell win over native capture from the same cell.

API used by the UI (Vite dev middleware and Electron desktop host):

- `GET /api/kernel/status` (includes active `language`, `rscriptPath` / `pythonPath` / `juliaPath` overrides)
- `POST /api/kernel/config` `{ "language"?: "r"|"python"|"julia", "rscriptPath"?: string|null, "pythonPath"?: string|null, "juliaPath"?: string|null }` — language + Settings overrides
- `POST /api/kernel/eval` `{ "code", "cellId", "language"? }` — optional per-cell process kernel
- `POST /api/kernel/reset` `{ "language"? }`
- `POST /api/kernel/run-all` `{ "cells": [{ "id", "code", "language"? }] }`
- `POST /api/kernel/complete` `{ "code", "cursor", "language"? }` (R only today; Python / Julia return an empty list)

### Polyglot bridge (R ↔ Python ↔ Julia)

Folder projects keep Structure B (`cello.json` + `.cello/`). Tables cross kernels via an explicit JSON rectangle:

```r
# R cell
sales <- data.frame(month = c("Jan", "Feb"), revenue = c(42, 51))
cello.export(sales, "sales")
```

```python
# Python cell (Lang menu → Python)
sales = cello.load("sales")
print(sales)
cello.export(sales, "sales_py")
```

```julia
# Julia cell
sales = cello.load("sales_py")
cello.table(sales, "sales")
```

Files land under `.cello/bridge/<name>.json`. `cello.register` is an alias of `export`; R/Julia also accept `cello.import` as an alias of `load` (Python uses `cello.load` because `import` is a keyword).

**Demo folder:** open [`demos/polyglot-pipeline/`](demos/polyglot-pipeline/) (Structure B `cello.json`) for a staged R GLM baseline → Python GBDT → Julia paired bootstrap → R conclusions walkthrough, documented for focus auditing (per-cell and per-stage explanations, every cited number checked in code).

## Desktop (Electron)

The day-to-day development build remains `npm run dev` (Vite + browser). For the desktop shell:

```bash
npm install
npm run desktop
```

That builds the Vite UI into `dist/`, then launches Electron. `npm run desktop` (and `desktop:app`) first run `desktop:install`, which downloads Electron’s binary if `path.txt` / `dist/` are missing.

**macOS Dock icon (dev):** `BrowserWindow({ icon })` is ignored on macOS. The main process calls `app.dock.setIcon` with `build/icon.icns` (opaque full-tile Cello mark) so `npm run desktop` / `desktop:app` show the logo in the Dock without packaging. macOS draws the curved tile. Quit and relaunch after pulling this change — no icon-cache clear needed for the running Dock tile.

The Electron main process starts a **loopback-only** HTTP host that:

1. Serves the built UI from `dist/`
2. Runs the same multi-language kernel session as the Vite plugin (`createKernelSession` in `server/rKernelHost.ts`) on `/api/kernel/*`
3. Uses the **machine-installed** R / Python / Julia (Settings paths / `CELLO_RSCRIPT` / `CELLO_PYTHON` / `CELLO_JULIA` / PATH)

Kernel HTTP routes require a per-session `X-Cello-Token` (Electron IPC / Vite dev meta tag), loopback `Host`/`Origin`, and JSON `Content-Type` on POSTs. The desktop host binds `127.0.0.1` with an ephemeral port by default; the token is rotated on each process start and cleared on quit.

If you already have a fresh `dist/`:

```bash
npm run desktop:app
```

By default the desktop window is **frameless** with native overlay min/max/close (Windows/Linux: `frame: false` + title-bar overlay; macOS: `titleBarStyle: 'hiddenInset'` with traffic lights inset into a top drag strip so they do not cover the cell title). On Windows, the caption controls strip (minimize / maximize / close) follows the app theme: Dark keeps charcoal with light icons; Bright uses a light strip with dark icons. The UI fills the OS window as you resize; the editor writing surface stays exactly **80 characters** wide and scrolls internally. Restore the normal OS frame with `CELLO_NATIVE_FRAME=1`.

Helper ribbon panels dock on the **right** of the editor by default (expand rightward). Change the side under **Settings…** in the command palette (`Helper dock`: right / left / top / bottom). When helpers dock above, the above-editor menu sits on the right; when helpers dock below, the below menu sits on the right.

### npm install scripts (Electron / esbuild)

npm 12+ blocks dependency install scripts unless they are listed in `package.json` `allowScripts`. Cello commits approvals for **electron** (required — downloads the desktop binary) and **esbuild** (used by Vite/tsx). With that field present, a normal `npm install` should run Electron’s postinstall.

`npm run desktop:install` (also hooked as `predesktop`) repairs a missing binary: it clears `ELECTRON_SKIP_BINARY_DOWNLOAD` for the child, re-runs `electron/install.js`, and on Windows falls back to re-extracting the cached zip with PowerShell `Expand-Archive` when extract-zip leaves `electron.exe` / `path.txt` missing.

If you still see allowScripts warnings, or `desktop:install` / `npm run desktop` fails, use the recovery steps below.

**PowerShell (Windows):**

```powershell
Remove-Item Env:ELECTRON_SKIP_BINARY_DOWNLOAD -ErrorAction SilentlyContinue
npm install-scripts approve --no-allow-scripts-pin electron esbuild
Remove-Item -Recurse -Force node_modules\electron -ErrorAction SilentlyContinue
npm install
npm run desktop:install
npm run desktop
```

If `desktop:install` still reports a missing binary, extract the cached zip manually:

```powershell
$zip = Get-ChildItem -Recurse "$env:LOCALAPPDATA\electron\Cache\electron-v*-win32-*.zip" |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
New-Item -ItemType Directory -Force node_modules\electron\dist | Out-Null
Expand-Archive -LiteralPath $zip.FullName -DestinationPath node_modules\electron\dist -Force
Set-Content -Path node_modules\electron\path.txt -Value 'electron.exe' -NoNewline
npm run desktop
```

If GitHub releases are blocked, set a mirror first: `$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"`.

**bash / zsh:**

```bash
unset ELECTRON_SKIP_BINARY_DOWNLOAD
npm install-scripts approve --no-allow-scripts-pin electron esbuild
rm -rf node_modules/electron
npm install
npm run desktop:install
npm run desktop
```

### Windows installer (no local `npm` Electron postinstall)

End users should install a **prebuilt Windows app**, not fight `node_modules/electron` on their machine. The installer bundles Electron; they still need a **machine-installed R** (Settings → R path if needed).

**Artifacts** (from CI or a local Windows build):

| File | Use |
| --- | --- |
| `Cello-Setup-<version>-x64.exe` | NSIS installer (Start Menu + optional dir) |
| `Cello-Portable-<version>-x64.exe` | Portable single-folder exe (no install) |

Download the latest CI artifacts from the **Windows desktop installer** workflow (Actions → workflow run → `cello-windows-installer`), or build locally on Windows:

```powershell
npm ci
npm run desktop:dist:win
# outputs under release\
```

That command builds the Vite UI, bundles the Electron main process (`electron/main-bundle.mjs`), and runs `electron-builder` (NSIS + portable). Electron’s binary is fetched by electron-builder for the Windows target — users of the `.exe` never run `npm install` / `desktop:install`.

**CI:** `.github/workflows/windows-desktop.yml` builds on `windows-latest` (push/PR when desktop packaging paths change, or `workflow_dispatch`) and uploads the setup + portable executables.

**Linux/macOS note:** prefer the GitHub Actions job (or a Windows machine) for the full `npm run desktop:dist:win` (NSIS + portable). Cross-building NSIS needs a working Wine; portable / zip usually work without it:

```bash
npm run desktop:dist:prepare
npx electron-builder --win portable --x64   # release/Cello-Portable-*.exe
npx electron-builder --win zip --x64        # release/Cello-*.zip (unpacked dir)
```

**Windows packaged app / installer icon:** `build/icon.ico` (multi-size 16–256, from the same Notion Cello mark as `build/icon.png`) is wired via `electron-builder.yml` → `win.icon` plus NSIS `installerIcon` / `uninstallerIcon` / `installerHeaderIcon`. Resource editing stays on (`signExecutable: false` only skips code signing) so the Cello logo lands on `Cello.exe`, Setup.exe, Start Menu / desktop shortcuts, and the taskbar. Unpackaged `npm run desktop` uses `BrowserWindow({ icon })` from `build/icon.ico`. Rebuild the Windows installer on a Windows machine (JJ-Acer / CI) after pulling — do not expect a Linux cloud VM to prove the `.exe` icon.

**macOS packaged app / Finder icon:** `build/icon.icns` is the official Cello mark on an opaque black square that fills the Dock tile. macOS 26 rounds that tile and does not add a gray plate. A pre-masked squircle with transparent corners is treated as a legacy icon and inset onto a gray plate. `build/icon.png` stays the square master used for Windows/Linux. `electron-builder.yml` → `mac.icon` embeds the `.icns` into the `.app` bundle. Packaged launches keep that bundle icon (runtime `dock.setIcon` is unpackaged-only). Rebuild `icon-mac.png` / `icon.icns` from the square master with `python3 scripts/make-mac-icon.py` (Pillow). Package on a Mac with:

```bash
npm ci
npm run desktop:dist:mac
# outputs under release/ (dmg + zip)
```

Replace any previous `Cello.app` (drag the new build over `/Applications` or open the DMG and reinstall), then launch the new bundle. Finder and the Dock tile for the installed `.app` come from that embed — a plain `npm run desktop` relaunch does not refresh an old installed `.app`.

If Finder still shows a stale icon after reinstalling the new `.app`, quit Cello and run `killall Dock` (or log out/in). Full icon-service cache clears are rarely needed.

Auto-update / code signing are not in this slice yet.

## Develop (JS-only fallback)

If R is not installed, switch **Lang** to **JS**. The in-browser kernel still runs `console`, `cello.plot`, and `cello.table`. Console will note that the R kernel is unavailable. Vite itself does not require bash or R to start — `Rscript` is found via a Node PATH walk (Windows-safe).

```bash
npm install
npm run test:server
npm run dev
npm run build
```

Cell source is normalized (CRLF → LF, strip BOM) before R `parse()`, so Windows line endings in the editor do not break eval.

## Explanations & persistence

Each code cell carries a Markdown **explanation** (seeded with focus-audit headings when empty) and a list of **comments** (`id`, `body`, `createdAt`, `author`).

### `.cello` project file

Durable save format: a JSON document with `"format": "cello-project"` / `"version": 1`. It stores:

- `meta` (project name + timestamps)
- `language`, `scriptPath`, `activeCellId`, `activePanel`
- `cells[]` (code + explanation + comments)
- `files[]` (project tree shown in the Files ribbon)

Autosave writes the same payload to `localStorage` (`cello.workspace.v1`; v0 payloads migrate on load). Runtime plots / tables / env / history are not persisted — they rebuild on run. Flow graphs are derived from cells (no separate Mermaid blob).

Command palette (`⌘/Ctrl+Shift+P`): **Open folder…** (desktop: native picker → `cello.json` + `.cello/`; R `setwd` to that folder while the worker process cwd stays on the app root), **New project** / Settings → **Create or use folder…** (chooser: **Create folder** requires an explicit parent location via folder picker — shown in the dialog before Create; **Use existing folder** opens when `cello.json` is present, otherwise initializes), **Save project…** / **⌘/Ctrl+S** (folder project: lean `cello.json` with cells/code/explain/comments + `.cello/history.json` / `ui.json`; opt-in **Save outputs** writes `.cello/runs/artifacts.json`; otherwise downloads `name.cello`), **Open .cello file…**.

Plain-text script export (`⇩`) remains code-only with `# %%` / `// %%` markers — explanations are **not** embedded in `.R` / `.js` files.

Open **Explain** from the ribbon (`Ex`), the ¶ toolbar icon, or the command palette (“Explain cell” / “Go to Explain”). Open **Files** from the ribbon (`Fi`) or palette (“Go to Files”).


## Architecture (short)

- Browser / Electron UI talks to `/api/kernel/*` when language is R.
- `server/rKernelHost.ts` owns one `Rscript` child running `kernel/r/worker.R` — Vite plugin in `npm run dev`, Electron main in `npm run desktop`.
- The worker keeps a shared `.GlobalEnv`, streams printed output into Console, and returns Env / Plot / Data payloads as JSON.
- During each eval the worker opens a temporary PNG device (cairo when it actually opens; otherwise the platform PNG device, such as quartz on macOS) and, if `plot.new` / `grid.newpage` fire, returns `kind: "image"` with a `data:image/png;base64,…` payload for the Plot panel.
- After each eval, if `cello.table` was not called, the worker auto-captures a visible or newly assigned `data.frame` / tibble / `matrix` into the Data payload for that cell.

See the project note at `docs/r-kernel-v1.md` in the Cello agent store for the v1 plan and deferred items.
