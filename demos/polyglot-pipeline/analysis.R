# %% R: build the cohort / Check bridge helpers
# cello.export / cello.load / cello.table come from Cello's R worker,
# not from a package. Check they exist instead of assuming it.
helpers <- c("cello.export", "cello.load", "cello.table")
stopifnot(vapply(helpers, exists, logical(1)))
R.version.string

# %% R: build the cohort / Simulate patients
set.seed(61)
n <- 240
cohort <- data.frame(
  id = seq_len(n),
  age = round(rnorm(n, 55, 12), 1),
  bmi = round(rnorm(n, 27, 4.5), 1),
  smoke = rbinom(n, 1, 0.4)
)

cohort_means <- round(colMeans(cohort[c("age", "bmi", "smoke")]), 2)
stopifnot(
  nrow(cohort) == 240,
  all(cohort$smoke %in% 0:1),
  cohort_means == c(age = 55.33, bmi = 26.64, smoke = 0.37),
  range(cohort$bmi) == c(11.9, 38.2)
)
cohort_means

# %% R: build the cohort / Simulate outcomes
set.seed(62)
z_age <- (cohort$age - 55) / 12
z_bmi <- (cohort$bmi - 27) / 4.5

# True risk: a J-shaped BMI curve plus an age-by-smoking interaction.
# The baseline GLM below sees neither term.
lp <- -1.6 + 0.5 * z_age + 0.3 * z_bmi + 0.5 * cohort$smoke +
  1.8 * z_bmi^2 + 2.2 * z_age * cohort$smoke

truth <- data.frame(
  id = cohort$id,
  true_risk = plogis(lp),
  event = rbinom(nrow(cohort), 1, plogis(lp))
)

stopifnot(
  sum(truth$event) == 123,
  round(mean(truth$event), 3) == 0.512,
  round(mean(truth$true_risk), 3) == 0.485
)
round(c(event_rate = mean(truth$event),
        mean_true_risk = mean(truth$true_risk)), 3)

# %% R: build the cohort / Assign CV folds
set.seed(63)
folds <- data.frame(
  id = cohort$id,
  fold = sample(rep(1:5, length.out = nrow(cohort)))
)

stopifnot(table(folds$fold) == 48)
table(folds$fold)

# %% R: build the cohort / Assemble patients
# true_risk stays in R: no model is allowed to see it.
patients <- merge(cohort, truth[c("id", "event")], by = "id")
patients <- merge(patients, folds, by = "id")

stopifnot(
  identical(patients$id, 1:240),
  !anyNA(patients),
  identical(names(patients),
            c("id", "age", "bmi", "smoke", "event", "fold"))
)
cello.table(patients, "patients")

# %% R: GLM baseline / Fit GLM
glm_formula <- event ~ age + bmi + smoke
glm_fit <- glm(glm_formula, data = patients, family = binomial())

odds <- data.frame(
  term = names(coef(glm_fit)),
  odds_ratio = round(exp(coef(glm_fit)), 3),
  p_value = round(coef(summary(glm_fit))[, "Pr(>|z|)"], 4),
  row.names = NULL
)

or <- setNames(odds$odds_ratio, odds$term)
p <- setNames(odds$p_value, odds$term)
stopifnot(
  or[["age"]] == 1.086, p[["age"]] < 0.001,
  or[["bmi"]] == 0.975, p[["bmi"]] > 0.4,
  or[["smoke"]] == 1.488, p[["smoke"]] > 0.1
)
odds

# %% R: GLM baseline / Out-of-fold GLM risk
# Fit on four folds, predict the fifth, five times over.
oof_glm <- function(k) {
  train <- patients[patients$fold != k, ]
  test <- patients[patients$fold == k, ]
  fit <- glm(glm_formula, data = train, family = binomial())
  data.frame(id = test$id,
             r_prob = predict(fit, newdata = test, type = "response"))
}
r_scores <- do.call(rbind, lapply(1:5, oof_glm))
r_scores <- r_scores[order(r_scores$id), ]

brier_r <- mean((patients$event - r_scores$r_prob)^2)
stopifnot(
  identical(r_scores$id, patients$id),
  round(brier_r, 3) == 0.212
)
round(brier_r, 3)

# %% R: GLM baseline / Plot GLM calibration
# Group patients into five equal-size bins of predicted risk.
bin <- cut(r_scores$r_prob,
           quantile(r_scores$r_prob, seq(0, 1, 0.2)),
           include.lowest = TRUE)
calib_r <- data.frame(
  predicted = tapply(r_scores$r_prob, bin, mean),
  observed = tapply(patients$event, bin, mean)
)

plot(calib_r$predicted, calib_r$observed,
     xlim = c(0, 1), ylim = c(0, 1), pch = 19, col = "#c48a3a",
     xlab = "Predicted risk (GLM)", ylab = "Observed event rate",
     main = "GLM out-of-fold calibration (5 bins)")
abline(0, 1, lty = 2, col = "#888888")

stopifnot(
  table(bin) == 48,
  round(calib_r$predicted[1], 2) == 0.20,
  calib_r$observed[1] == 15 / 48,
  round(calib_r$predicted[5], 2) == 0.81,
  calib_r$observed[5] == 42 / 48
)

# %% R: GLM baseline / Export baseline
baseline <- merge(patients, r_scores, by = "id")
baseline$r_prob <- round(baseline$r_prob, 6)

stopifnot(
  nrow(baseline) == 240,
  !("true_risk" %in% names(baseline))
)
cello.export(baseline, "baseline")

# %% Python: gradient boosting / Load baseline
import importlib.util

for pkg in ("pandas", "sklearn"):
    assert importlib.util.find_spec(pkg), f"{pkg} is not installed"

import pandas as pd

baseline = cello.load("baseline")
assert isinstance(baseline, pd.DataFrame)
assert baseline.shape == (240, 7)
assert sorted(baseline["fold"].unique()) == [1, 2, 3, 4, 5]
assert "true_risk" not in baseline.columns
baseline.head()

# %% Python: gradient boosting / Out-of-fold GBDT risk
from sklearn.ensemble import GradientBoostingClassifier

features = ["age", "bmi", "smoke"]
py_prob = pd.Series(0.0, index=baseline.index)

# Same folds as R: fit on four, predict the fifth.
for k in range(1, 6):
    test = baseline["fold"] == k
    gbdt = GradientBoostingClassifier(
        n_estimators=60, max_depth=3, learning_rate=0.06,
        min_samples_leaf=8, random_state=61,
    )
    gbdt.fit(baseline.loc[~test, features],
             baseline.loc[~test, "event"])
    py_prob[test] = gbdt.predict_proba(
        baseline.loc[test, features])[:, 1]

assert py_prob.between(0, 1).all()
py_prob.describe().round(3).rename("py_prob").reset_index()

# %% Python: gradient boosting / Compare models
from sklearn.metrics import brier_score_loss, roc_auc_score

y = baseline["event"]
probs = {"glm_r": baseline["r_prob"], "gbdt_py": py_prob}
metrics = pd.DataFrame({
    "model": list(probs),
    "auc": [round(roc_auc_score(y, p), 3) for p in probs.values()],
    "brier": [round(brier_score_loss(y, p), 3) for p in probs.values()],
}).set_index("model")

# GLM numbers come from R and are exact. GBDT numbers can move in
# the third decimal between scikit-learn versions.
expected = {
    ("glm_r", "auc"): 0.728, ("glm_r", "brier"): 0.212,
    ("gbdt_py", "auc"): 0.830, ("gbdt_py", "brier"): 0.167,
}
for (model, col), value in expected.items():
    assert abs(metrics.loc[model, col] - value) <= 0.005, \
        (model, col, metrics.loc[model, col])
metrics.reset_index()

# %% Python: gradient boosting / Feature importance
# One model on all rows, only to see which inputs it leans on.
gbdt_all = GradientBoostingClassifier(
    n_estimators=60, max_depth=3, learning_rate=0.06,
    min_samples_leaf=8, random_state=61,
).fit(baseline[features], baseline["event"])

importance = pd.DataFrame({
    "feature": features,
    "importance": gbdt_all.feature_importances_.round(3),
}).sort_values("importance", ascending=False, ignore_index=True)

assert importance["feature"].tolist() == ["bmi", "age", "smoke"]
assert abs(importance["importance"][0] - 0.52) <= 0.02
importance

# %% Python: gradient boosting / Export scores
scores = baseline[["id", "event", "fold", "r_prob"]].copy()
scores["py_prob"] = py_prob.round(6)

assert scores.shape == (240, 5)
assert scores["id"].tolist() == list(range(1, 241))
_ = cello.export(scores, "scores")

# %% Julia: paired bootstrap / Load scores
rows = cello.load("scores")
y = Float64[row["event"] for row in rows]
p_r = Float64[row["r_prob"] for row in rows]
p_py = Float64[row["py_prob"] for row in rows]

@assert length(y) == 240
@assert all(v -> v in (0.0, 1.0), y)
@assert all(p -> 0 <= p <= 1, vcat(p_r, p_py))
(n = length(y), events = Int(sum(y)))

# %% Julia: paired bootstrap / Define Brier and AUC
brier(y, p) = sum((y .- p) .^ 2) / length(y)

# AUC = share of (event, non-event) pairs ranked correctly; ties = 1/2.
function auc(y, p)
    pos = p[y .== 1.0]
    neg = p[y .== 0.0]
    wins = sum((a > b) + 0.5 * (a == b) for a in pos, b in neg)
    return wins / (length(pos) * length(neg))
end

# Check both on cases with known answers before trusting them.
@assert brier([1.0, 0.0], [1.0, 0.0]) == 0.0
@assert brier([1.0, 0.0], [0.5, 0.5]) == 0.25
@assert auc([1.0, 0.0], [0.9, 0.1]) == 1.0
@assert auc([1.0, 0.0], [0.4, 0.4]) == 0.5
# Same answers as R and scikit-learn gave for the GLM.
@assert round(brier(y, p_r); digits = 3) == 0.212
@assert round(auc(y, p_r); digits = 3) == 0.728
(brier_glm = round(brier(y, p_r); digits = 3),
 auc_glm = round(auc(y, p_r); digits = 3))

# %% Julia: paired bootstrap / Define paired bootstrap
using Random

# Resample patients with replacement; score BOTH models on the same
# resample, so each draw gives one paired difference.
function paired_bootstrap(y, p_r, p_py; reps = 5000, seed = 61)
    rng = MersenneTwister(seed)
    n = length(y)
    d_brier = zeros(reps)
    d_auc = zeros(reps)
    for b in 1:reps
        i = rand(rng, 1:n, n)
        d_brier[b] = brier(y[i], p_r[i]) - brier(y[i], p_py[i])
        d_auc[b] = auc(y[i], p_py[i]) - auc(y[i], p_r[i])
    end
    return (d_brier = d_brier, d_auc = d_auc)
end
paired_bootstrap

# %% Julia: paired bootstrap / Run bootstrap
boot = paired_bootstrap(y, p_r, p_py; reps = 5000, seed = 61)

@assert length(boot.d_brier) == 5000
# A resample with no events (or no non-events) would give NaN AUC.
@assert all(isfinite, boot.d_auc)
(reps = length(boot.d_brier),)

# %% Julia: paired bootstrap / Summarize and export
using Statistics

d_brier_obs = brier(y, p_r) - brier(y, p_py)
d_auc_obs = auc(y, p_py) - auc(y, p_r)
ci(x) = quantile(x, [0.025, 0.975])

r3(x) = round(x; digits = 3)
summarize(name, obs, draws) = Dict(
    "metric" => name, "observed" => r3(obs),
    "lo" => r3(ci(draws)[1]), "hi" => r3(ci(draws)[2]),
    "share_py_wins" => r3(mean(draws .> 0)),
)
boot_summary = [
    summarize("delta_brier", d_brier_obs, boot.d_brier),
    summarize("delta_auc", d_auc_obs, boot.d_auc),
]

s = Dict(r["metric"] => r for r in boot_summary)
# Observed gains use no random numbers, so they are exact.
@assert s["delta_brier"]["observed"] == 0.044
@assert s["delta_auc"]["observed"] == 0.101
# Interval ends depend on Julia's random stream: allow drift.
@assert abs(s["delta_brier"]["lo"] - 0.014) <= 0.005
@assert abs(s["delta_brier"]["hi"] - 0.073) <= 0.005
@assert abs(s["delta_auc"]["lo"] - 0.038) <= 0.005
@assert abs(s["delta_auc"]["hi"] - 0.165) <= 0.005
@assert s["delta_brier"]["lo"] > 0 && s["delta_auc"]["lo"] > 0
cello.export(boot_summary, "bootstrap_summary")
nothing

# %% Julia: paired bootstrap / Plot bootstrap ΔBrier
# Bins 0.01 wide, with 0 always on a bin edge, so the bins left of 0
# count the resamples where the GLM did better.
w = 0.01
k_lo = floor(Int, minimum(boot.d_brier) / w)
k_hi = ceil(Int, maximum(boot.d_brier) / w)
edges = w .* (k_lo:k_hi)
counts = [count(v -> edges[k] <= v < edges[k + 1], boot.d_brier)
          for k in 1:(length(edges) - 1)]

below_zero = sum(counts[edges[1:(end - 1)] .< 0])
@assert 0.0 in edges
@assert sum(counts) == 5000
@assert below_zero < 25
fmt(x) = string(round(x; digits = 2))
labels = [fmt(edges[k]) * " to " * fmt(edges[k + 1])
          for k in 1:(length(edges) - 1)]
cello.plot(Dict(
    "title" => "Bootstrap ΔBrier (GLM − GBDT); > 0 means GBDT wins",
    "kind" => "bar",
    "labels" => labels,
    "values" => counts,
))
nothing

# %% R: conclusions / Compare calibration
scores <- cello.load("scores")
stopifnot(all(scores$id == truth$id))

calib_bins <- function(p, y) {
  bin <- cut(p, quantile(p, seq(0, 1, 0.2)), include.lowest = TRUE)
  data.frame(predicted = tapply(p, bin, mean),
             observed = tapply(y, bin, mean))
}
cal_glm <- calib_bins(scores$r_prob, scores$event)
cal_gbdt <- calib_bins(scores$py_prob, scores$event)

plot(cal_glm$predicted, cal_glm$observed, xlim = c(0, 1),
     ylim = c(0, 1), pch = 19, col = "#c48a3a",
     xlab = "Predicted risk", ylab = "Observed event rate",
     main = "Out-of-fold calibration: GLM vs GBDT")
points(cal_gbdt$predicted, cal_gbdt$observed, pch = 17,
       col = "#6b4f3a")
abline(0, 1, lty = 2, col = "#888888")
legend("topleft", c("GLM (R)", "GBDT (Python)"), pch = c(19, 17),
       col = c("#c48a3a", "#6b4f3a"), bty = "n")

stopifnot(
  abs(cal_gbdt$predicted[1] - 0.10) < 0.02,
  abs(cal_gbdt$observed[1] - 0.10) < 0.02,
  abs(cal_gbdt$predicted[5] - 0.93) < 0.02,
  abs(cal_gbdt$observed[5] - 0.85) < 0.02
)

# %% R: conclusions / Summarize findings
boot_tbl <- cello.load("bootstrap_summary")
rownames(boot_tbl) <- boot_tbl$metric
gain <- function(m) with(boot_tbl[m, ],
  sprintf("%.3f [%.3f, %.3f]", observed, lo, hi))

brier_of <- function(p) mean((scores$event - p)^2)
brier_glm <- brier_of(scores$r_prob)
brier_gbdt <- brier_of(scores$py_prob)
# Same events, scored with the true risk that only R knows.
brier_true <- mean((truth$event - truth$true_risk)^2)

findings <- data.frame(
  finding = c("Patients", "Event rate", "Brier: GLM (R)",
              "Brier: GBDT (Python)", "Brier: true risk (floor)",
              "Brier gain, 95% CI", "AUC gain, 95% CI"),
  value = c(nrow(scores), round(mean(scores$event), 3),
            round(c(brier_glm, brier_gbdt, brier_true), 3),
            gain("delta_brier"), gain("delta_auc"))
)

stopifnot(
  all(truth$event == scores$event),
  round(brier_true, 3) == 0.136,
  brier_true < brier_gbdt, brier_gbdt < brier_glm,
  # GBDT closes a little over half the GLM-to-floor gap.
  (brier_glm - brier_gbdt) / (brier_glm - brier_true) > 0.5
)
cello.table(findings, "findings")
