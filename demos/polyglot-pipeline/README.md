# Polyglot pipeline demo (R → Python → Julia → R)

A small model comparison that crosses three languages through Cello's
explicit file bridge (`cello.export` / `cello.load` →
`.cello/bridge/<name>.json`). R simulates a cohort whose true risk is known
and fits a readable GLM. Python fits gradient-boosted trees on the same five
folds. Julia runs a paired bootstrap to ask whether the gain is luck. R then
compares both models with the true risk. Claude wrote every cell, stage and
explanation. Your job is to audit it.

## Structure

| Stage | Subcells | Question it answers |
| --- | --- | --- |
| 1. R: build the cohort | 1.1–1.5 | What data, and what is the truth? |
| 2. R: GLM baseline | 2.1–2.4 | How well does a readable model do? |
| 3. Python: gradient boosting | 3.1–3.5 | Does a flexible model do better? |
| 4. Julia: paired bootstrap | 4.1–4.6 | Is the gain bigger than chance? |
| 5. R: conclusions | 5.1–5.2 | How close does each model get to the truth? |

On-disk sources mirror each language (so Files and kernels see real files):

| File | Cells |
| --- | --- |
| `analysis.R` | Stages 1, 2, and 5 |
| `analysis.py` | Stage 3 |
| `analysis.jl` | Stage 4 |

Each stage sits where its language is most familiar for the job: formula
GLMs and base graphics in R, scikit-learn in Python, a plain-loop bootstrap
(about 144 million comparisons) in Julia. Any one language could do the
whole project. The split exists to show the bridge.

## Bridge files

| File | Written by | Read by | Holds |
| --- | --- | --- | --- |
| `baseline.json` | 2.4 (R) | 3.1 (Python) | patients, folds, GLM risk |
| `scores.json` | 3.5 (Python) | 4.1 (Julia), 5.1 (R) | both models' risks |
| `bootstrap_summary.json` | 4.5 (Julia) | 5.2 (R) | gains and 95% intervals |

`true_risk` never leaves R. Stage 5 uses it as the floor no model can beat.

## Two levels of explanation

- **Subcell explanations** audit one step: what it does, what it claims, and
  what the code checks.
- **Stage explanations** audit the argument: how the subcells combine to
  answer the stage's question and how the stage hands off to the next one.
  This is where cross-cell problems show up, such as whether a model was ever
  scored on patients it was trained on.
- Each stage ends with **Audit questions** a reviewer can answer without
  reading code.

## Conventions (same as cello test 5)

- One idea per subcell. Code cells are short: most are under 20 lines and
  the longest is 29.
- Every number in an explanation is checked in code: `stopifnot()` in R,
  `assert` in Python, `@assert` in Julia.
- Checks are split into *Enforced in code* and *For you to verify by eye*.
- Numbers that depend on a library version (scikit-learn) or a random stream
  (Julia's bootstrap) are checked within a stated tolerance. Everything else
  is checked exactly.
- Each simulation cell sets its own seed, so cells can be re-run in any
  order after their dependencies.
- The bridge helpers are verified (1.1, 3.1), not assumed.
- Every line is 80 characters or fewer.
- History is empty: the first entry in each cell will be your run.

## Requirements

| Tool | Notes |
| --- | --- |
| **R** (+ `jsonlite`) | Project primary; Cello installs `jsonlite` into its user lib when missing |
| **Python 3** | `pandas` + `scikit-learn` (`pip install pandas scikit-learn`) |
| **Julia** | Stdlib only (`Random`, `Statistics`); no `Pkg` adds |

Built and checked with R 4.3, Python 3 with scikit-learn 1.9 and Julia 1.13.

## Open in Cello

1. From the repo root: `npm install` then `npm run dev` (or `npm run
   desktop`).
2. Command palette (`Ctrl/Cmd+Shift+P`) → **Open folder** → this directory.
3. Confirm Settings paths for R / Python / Julia if auto-detect fails.
4. The project opens on Stage 1 with Flow showing. Run all, or run stage by
   stage.

## Flow

The custom Flow chart uses Cello's own subgraph ids (`g_<groupId>`), so
Reset to auto gives a like-for-like comparison. Node colours mark the
language.

- Solid arrows: objects passed between cells in one language.
- Thick arrows: bridge files that cross a language boundary.
- Dotted arrows: reasoning, a result that motivated the next step. Audit
  these as claims too.

## Suggested audit protocol

1. Open Flow and read the five stages before any code.
2. For each stage: read its Purpose, run the stage, then audit each subcell
   (predict, run, compare).
3. Return to the stage explanation and answer its Audit questions.
4. Open each bridge file in **Files** and confirm it holds what the table
   above says.
5. Note any claim you accepted only because the explanation sounded
   convincing.

## Headless smoke (developers)

From the repo root (interpreters on `PATH`):

```bash
node --experimental-strip-types demos/polyglot-pipeline/verify.mjs
```

With all three runtimes it uses `/api/kernel/run-all`. Otherwise it runs
cells one by one and stops at the first language that is missing, since
every later stage needs that stage's bridge file.
