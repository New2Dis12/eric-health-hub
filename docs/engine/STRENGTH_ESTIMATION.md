# Strength estimates in Performance

The seven tracked lifts use `nuzzo-rir-v2`. Only the eligibility boundary changed. Immutable `nuzzo-rir-v1` receipts retain their original results. Chart reads apply the current policy to each effective set, including previously unestimated sets. Its evidence level is **Estimated**. A calibrated result would require independent personal benchmark validation. A measured 1RM requires an actual maximum. Neither is derived from these estimates.

## Calculation

The research coordinator inspected Nuzzo et al. (2024), figures 2–4, pp. 308–310. The worker used the coordinator’s transcription and did not independently retrieve the paper. Values are mean repetitions at each percentage. [Scientific handoff](https://github.com/New2Dis12/eric-health-hub/issues/103#issuecomment-7644424085) · [Publisher](https://doi.org/10.1007/s40279-023-01937-7)

| Percent | General | Bench press | Leg press |
|---:|---:|---:|---:|
|95|3.28|2.59|7.04|
|90|4.94|4.11|8.69|
|85|7.15|6.23|10.69|
|80|9.75|8.82|13.05|
|75|12.37|11.51|15.79|
|70|14.80|14.08|18.96|

For actual completed working sets, effective reps equal completed reps plus recorded repetitions in reserve. Set lifting RPE with explicit RIR semantics contributes 10 minus RPE. Require reserve from 0 to 3, positive whole completed reps, positive actual external load with known total basis, supported movement and units. An unmarked historical RPE has unknown scale. A change to reps or load alone must preserve the original effort semantics. Session and prescribed RPE never enter the calculation.

For adjacent rep knots r0 and r1, interpolate load fraction p = p0 + (p1 − p0) × (r − r0) / (r1 − r0). The estimate equals load / p. For flat bench use 2.59–14.08 effective reps inclusive. For incline barbell press, back squat, front squat, Romanian deadlift, standing overhead press and barbell row use the general curve from 3.28 through 14.80 inclusive. Preserve fractional reserve when comparing to the knots. All other movements retain their previous eligibility, including the 12-effective-rep ceiling for leg press and other supported compound movements. Higher-repetition estimates are less certain because differences in endurance and reported reserve can influence the estimate. Do not extrapolate or append a 100% knot. For bench press, 205 lb × 6 at documented lifting RPE 8 yields 8 effective reps, fraction 0.815830115830 and about 251.28 lb. Preserve full precision until presentation.

Use the highest eligible estimate within a session and exercise occurrence. Keep equipment, comparison context, load basis, units and exercise identity separate. Calculate on demand from latest saved revisions; the reader preserves set ID, revision, occurrence, session, date, original effort and original load. Recompute the entire window with one version. Recovery/deload exposures identified in the pinned purpose remain inspectable and are excluded from the estimate series.

## Interpretation

The inversion approximates a published population spline. Reported reserve is subjective. The original study modeled non-fatigued first sets; later sets can have different repetition capacity. A change across exposures is descriptive. Selection, fatigue and daily variability limit inference about true strength. No model-derived confidence interval or mandatory maximum test is provided.

The coordinator compared Roberts et al. (2025), a failure-set cross-validation at 80% in young recreationally active men, and Halperin et al. (2022), which reported imperfect reserve prediction. Holmes et al. (2026) compared perceived reserve and Borg RPE under specific machine conditions. These results do not establish universal agreement across scales. Epley and Brzycki remain comparators. The Marzagao preprint assessed consistency with user-level cross-validation rather than measured maxima; peer-reviewed publication was unverified. The 2025 reserve review full text was unavailable. [Comparator references and access details](https://github.com/New2Dis12/eric-health-hub/issues/103#issuecomment-7644424085)

The Current block filter follows the shared strategic lifecycle. For an unclosed block it includes actual observations from the approved start date through the athlete's local today, even after the planned end date. Closure removes that block from the Current block filter. Logged interval duration and distance use the latest correction for the matching occurrence and retain its original units. These observations supply exercise-specific alternatives and never enter the e1RM calculation.
