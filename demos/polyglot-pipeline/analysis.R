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
