# Polyglot pipeline demo (R → Python → Julia)

Folder project that justifies each kernel switch via the **explicit file bridge**
(`cello.export` / `cello.load` → `.cello/bridge/<name>.json`): compare an
interpretable additive GLM baseline in R against a nonlinear gradient-boosted
model in Python on the exact same 5 CV folds, then quantify the lift with a
compiled paired bootstrap in Julia.

| Stage | Language | Why this kernel |
| --- | --- | --- |
| Simulate + GLM baseline | **R** | Formula-based `glm`, odds ratios, 5-fold baseline `r_prob`, native calibration `plot()` |
| Nonlinear CV scoring | **Python** | `sklearn` `GradientBoostingClassifier` on R's shared folds to capture J-shaped BMI + `age × smoke` |
| Paired bootstrap lift | **Julia** | Compiled 5,000-resample paired bootstrap of ΔBrier & ΔAUC + `cello.plot` histogram (stdlib only) |

No external CSV — R generates the 240-patient cohort and shared 5-fold split in-cell.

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
6. Check **Data** and **Plot** as you step through:
   - R cell 1.2 renders a native base-R 5-fold calibration plot.
   - Python cell 2.1 prints side-by-side 5-fold ROC AUC / Brier scores (`r_prob` vs `py_prob`).
   - Julia cell 3.1 populates both **Data** (`bootstrap_summary`) and **Plot** (paired bootstrap ΔBrier histogram).
   - In **Files**, `.cello/bridge/` shows `patients.json`, `scores.json`, and `bootstrap_summary.json`.

## Pipeline sketch

```text
R:      cohort (n=240, 5 folds) + additive GLM r_prob  --export-->  patients.json
Python: load patients → sklearn GBDT py_prob (same folds)  --export-->  scores.json
Julia:  load scores → 5,000× paired bootstrap (ΔBrier, ΔAUC) + plot  --export-->  bootstrap_summary.json
```

## Headless smoke (developers)

From the repo root (interpreters on `PATH`):

```bash
node --experimental-strip-types demos/polyglot-pipeline/verify.mjs
```

Runs `/api/kernel/run-all` when all three runtimes (+ `pandas` / `scikit-learn`)
are available, or runs available stages via `/api/kernel/eval` and soft-skips
missing ones.
