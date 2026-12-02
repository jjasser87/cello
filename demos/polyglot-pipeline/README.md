# Polyglot pipeline demo (R → Python → Julia)

Folder project that justifies language switches via the **explicit file bridge**
(`cello.export` / `cello.load` → `.cello/bridge/<name>.json`).

| Stage | Language | Why this kernel |
| --- | --- | --- |
| Simulate + GLM | **R** | Stats-native logistic / `glm` on synthetic patients |
| Score | **Python** | `sklearn` logistic regression on the bridged frame |
| Uncertainty | **Julia** | Fast stdlib bootstrap of mean score (no packages) |

No external CSV — R generates the sample in-cell.

## Requirements

| Tool | Notes |
| --- | --- |
| **R** (+ `jsonlite`) | Project primary; Cello installs `jsonlite` into its user lib when missing |
| **Python 3** | `pandas` + `scikit-learn` (`pip install pandas scikit-learn`) |
| **Julia** | Stdlib only (`Random`, `Statistics`) — no `Pkg` adds |

If Python extras or Julia are missing, run the stages you have; bridge files from
earlier stages still appear under `.cello/bridge/`.

## Open in Cello

1. From the repo root: `npm install` then `npm run dev` (or `npm run desktop`).
2. Command palette (`Ctrl/Cmd+Shift+P`) → **Open folder**.
3. Choose this directory: `demos/polyglot-pipeline/`.
4. Confirm Settings paths for R / Python / Julia if auto-detect fails.
5. Run cells top-to-bottom (`Ctrl/Cmd+Enter`), or **Run all**.
   - Each code cell already has its `language` set (R / Python / Julia).
   - Toolbar **Lang** shows the active cell’s kernel.
6. Open **Data** after each stage; in **Files**, show the `.cello` sidecar to
   inspect `bridge/patients.json`, `scores.json`, `bootstrap_summary.json`.

## Pipeline sketch

```text
R: patients  --export-->  .cello/bridge/patients.json
Python: load → sklearn scores  --export-->  scores.json
Julia: load → bootstrap CI  --export/table-->  bootstrap_summary.json
```

## Headless smoke (developers)

From the repo root (interpreters on `PATH`):

```bash
node --experimental-strip-types demos/polyglot-pipeline/verify.mjs
```

Skips soft when R, Python(+sklearn/pandas), or Julia is unavailable and prints
what ran.
