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
