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
