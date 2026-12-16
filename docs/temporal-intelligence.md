# Temporal fault intelligence

## Scope and status

This document describes the implemented v2.2 candidate modules for seeded temporal scenarios, mission-phase estimation, redundant sensor fusion, deterministic investigation, advisory model inference, campaign evaluation, and SQLite history.

The implementation is synthetic, unclassified, and employer-neutral. It is not designed for real aircraft, operational data, certification, maintenance disposition, or safety decisions. The current application wires the Investigation view, replay, charts, comparison baseline, four-signal evidence, minimized export, model-compatibility display, and campaign run, progress, cancellation, metrics, result, failure, and export states. The July 19 working tree passed the local Chromium desktop, mobile, accessibility, and network-disabled offline checks. Protected CI, Pages, and tagged release evidence remain exact-commit gates.

## Data flow

```mermaid
flowchart LR
    A["Seeded synthetic mission"] --> B["Redundant sensor fusion"]
    B --> C["Phase detector with hysteresis"]
    A --> D["Deterministic investigation rules"]
    B --> E["Robust covariance advisory"]
    B --> F["Kalman innovation evidence"]
    B --> G["40-sample temporal advisory"]
    C --> H["Investigation evidence"]
    D --> H
    E --> H
    F --> H
    G --> H
    H --> I["Four-way agreement and detection timing"]
    I --> J["Campaign result and JSON replay evidence"]
    J --> K["Optional SQLite campaign history"]
```

Deterministic rules own the authoritative indication. The production rule-to-temporal-model comparison can be `both-indicate`, `rules-only`, `model-only`, or `both-nominal`. The selected-sample four-way view separately compares deterministic rules, robust covariance advisory output, Kalman innovation supporting evidence, and temporal advisory output. Disabled, ineligible, warming, abstained, or unsupported signals remain `not-available` rather than being forced to nominal. The summary can be unanimous indicate, unanimous nominal, or mixed, and it records unavailable signals. Neither agreement view transfers authority to a learned model.

## Synthetic mission scenarios

`generateTemporalScenario` creates at least 60 samples at a declared cadence of at least 100 ms. The default is 180 samples at 1,000 ms. The wired Investigation control limits requests to 60 through 2,000 samples, while direct generator calls have no upper bound. A repeated seed and specification produce the same output. Each sample includes truth, nine sensor measurements, phase truth, quality by sensor, fault labels, an ISO timestamp, and `SYNTHETIC_UNCLASSIFIED` metadata.

| Mission generator ID      | Synthetic effect                       | Active target               |
| ------------------------- | -------------------------------------- | --------------------------- |
| `gradual-drift`           | Progressive altitude bias              | Barometric altitude         |
| `noise-growth`            | Growing random variation               | Vibration                   |
| `oscillation`             | Deterministic sinusoidal disturbance   | Inertial vertical rate      |
| `lag`                     | Three-sample delayed response          | Indicated airspeed          |
| `intermittent-dropout`    | Recurring explicit `null` observations | GPS altitude                |
| `stuck-value`             | Held onset value                       | Barometric altitude         |
| `gain-error`              | 18 percent scale error                 | GPS ground speed            |
| `fuel-leak`               | Quantity loss with excess flow         | Fuel quantity and fuel flow |
| `cross-sensor-decoupling` | Equal and opposite biases              | Barometric and GPS altitude |
| `simultaneous-faults`     | Drift, oscillation, and fuel loss      | Multiple channels           |

A nominal scenario has no fault timeline or injected labels. Every injected scenario has an onset index, active end, recovery end, target sensors, and active or recovering lifecycle. The generator labels truth for evaluation, but `analyzeTemporalScenario` does not read those labels when it creates deterministic indications.

The model label is `sensor-lag`, while the mission scenario ID is `lag`. This is an explicit mapping, not an inferred equivalence. Model v1 remains research-evidence-only and uses a separate five-channel generator. Model v2 is the production-integrated advisory path and uses the actual TypeScript mission generator plus the Investigation projection. Its checked values still describe selected 40-sample windows rather than complete mission streams.

## Mission-phase hysteresis

The phase detector is forward-only and confirms a candidate transition for two samples by default. Entry thresholds start a candidate. Wider maintain thresholds let that candidate survive normal boundary noise while it is confirmed.

| Transition         | Entry condition                                                                                   | Maintain condition                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Ground to takeoff  | Speed at least 60 kts and vertical rate at least 250 ft/min                                       | Speed at least 50 and vertical rate at least 150                                    |
| Takeoff to climb   | Altitude at least 500 ft and vertical rate at least 350 ft/min                                    | Altitude at least 400 and vertical rate at least 250                                |
| Climb to cruise    | Altitude at least 4,000 ft, speed at least 130 kts, and absolute vertical rate at most 180 ft/min | Altitude at least 3,800, speed at least 120, and absolute vertical rate at most 250 |
| Cruise to descent  | Vertical rate at most -300 ft/min                                                                 | Vertical rate at most -200                                                          |
| Descent to landing | Altitude at most 800 ft and speed at most 120 kts                                                 | Altitude at most 1,000 and speed at most 135                                        |
| Landing to ground  | Altitude at most 40 ft, speed at most 30 kts, and absolute vertical rate at most 100 ft/min       | Altitude at most 60, speed at most 40, and absolute vertical rate at most 150       |

A transition emits `phase-transition.v1` evidence with the stable rule ID `temporal.phase.transition`, entry and hysteresis text, condition-level values, sample and timestamp, and synthetic classification.

## Redundant sensor fusion

`KinematicFusionEstimator` tracks hidden altitude and vertical rate. The prediction step links altitude to rate. Sequential updates consume:

- barometric and GPS altitude;
- inertial and barometric vertical rate.

Missing observations remain visible in `missingSensors`; present values must be finite. Timestamps must increase strictly. Prediction time is capped at 60 seconds, so upstream timing diagnostics must still identify large gaps rather than treating that cap as validation.

Each estimate includes predicted, observed, and posterior state; sensor innovations; innovation variance; normalized innovation; Kalman gain; posterior value; standard deviations; and 95 percent intervals. The stable evidence rule is `temporal.sensor-fusion.innovation`, with a declared three-sigma expected condition. The investigation path converts vertical rate from ft/min to ft/s before estimation and back to ft/min for display evidence.

## Deterministic investigation rules

The current analyzer creates observed-data indications for:

| Rule                                                  | Current condition                                                                                  |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `investigation.sensor.missing`                        | Any required mission sensor observation is `null`                                                  |
| `investigation.fusion.innovation`                     | Maximum normalized fusion innovation exceeds 3 after initial settling                              |
| `investigation.redundancy.altitude-disagreement`      | Redundant altitude difference exceeds 80 ft                                                        |
| `investigation.redundancy.speed-disagreement`         | Redundant speed difference exceeds 10 kts                                                          |
| `investigation.redundancy.vertical-rate-disagreement` | Redundant vertical-rate difference exceeds 90 ft/min                                               |
| `investigation.vibration.rolling-noise`               | Eight-sample vibration population standard deviation exceeds 0.025 g                               |
| `investigation.sensor.stuck-barometric-altitude`      | Six-sample barometric range is at most 0.5 ft while GPS range is at least 8 ft                     |
| `investigation.fuel.quantity-flow-relationship`       | Five-sample quantity loss exceeds 0.27 percentage points per sample while average flow exceeds 0.9 |

Each indication has a stable ID, rule ID, severity, sample, timestamp, sensor list, observed value, expected condition, evidence fields, and possible hypothesis types. Hypothesis counts help prioritize investigation, but they do not prove root cause.

## Advisory temporal model

The temporal model accepts exactly 40 samples with `airspeed`, `altitude`, `verticalRate`, `fuel`, and `vibration`. Missing values are deterministically forward-filled; an entirely missing channel falls back to zero, and missing fraction remains a feature. Deterministic missing-data rules must remain authoritative because imputation can conceal the operational importance of sustained loss.

The 51 features include, per channel, mean, population standard deviation, half-window shift, root-mean-square differences at offsets 1, 2, and 4, curvature, freeze ratio, and missing fraction. Six cross-channel features cover altitude-rate correlation and lag, airspeed-altitude correlation, fuel slope, and vibration growth.

The standardized feature vector is compared with nominal and ten fault centroids. Artifact-specific support rules can force `unknown`. Output includes the nearest label, final predicted label, normalized top-class similarity, distance, anomaly margin, abstention, anomaly state, normalized class similarities, and the top three fault hypotheses. These distance-derived similarities rank classes; they are not calibrated probabilities.

The registry and score path default user selection to disabled. Eligibility is not consent. The v1 research artifact and v2 production-integrated advisory artifact have separate registry identities and evidence. See [temporal-model-evidence.md](temporal-model-evidence.md) for the exact contracts, hashes, evaluation units, recorded values, and limitations.

## Investigation evidence and charts

`analyzeTemporalScenario` produces aligned points, phase transitions, fusion evidence, rule indications, model warmup and score, production agreement, four-way detector evidence, onset and recovery markers, expected, observed, predicted, and estimated series, uncertainty bands, hypothesis scores, and deterministic and model detection delays. Robust covariance input compatibility is explicit. Kalman evidence includes the largest normalized innovations and up to three top residual sensor channels.

A display-only `InvestigationChartRenderer` module validates aligned arrays, preserves phase and fault evidence during downsampling, supports overlay visibility, disables animation, accepts mouse seeking, and supports Arrow, Page, Home, and End keyboard seeking. It does not read or mutate source telemetry.

The renderer and analysis DTO are wired into the application Investigation view with scenario, seed, and sample-count controls; replay; overlays; evidence lists; model hypotheses; four-signal status; deterministic indications; phase log; and JSON export.

The user can capture or replace a comparison baseline. The display overlays captured and current observed and predicted altitude waveforms only when profile ID, cadence, sample count, and every sample index match. A mismatch is reported explicitly, and the renderer does not interpolate or silently align data.

The normal `investigation-export.v1` JSON contains scenario identity, timeline, phase transitions, indications, markers, hypotheses, and detection results. Generated samples, point traces, and complete series are excluded by default. An explicit checkbox adds those generated source windows and records `exportPolicy.sourceDataIncluded: true`. Campaign exports omit source telemetry rows.

The source is linked to browser tests for the Investigation run, export minimization and explicit inclusion, learned-control state, four-way evidence, waveform compatibility, keyboard replay, responsive layout, accessibility, and network-disabled offline use. These links are implemented coverage, not passing browser evidence. Local normal and single-file compilation has completed, but integrated browser and offline-runtime verification remain release gates.

## Campaign evaluation

`campaign.v1` defines a matrix over profiles, scenarios, and seeds. Scenarios declare phase, expected detection episodes, negative rule opportunities, synthetic duration, and optional generated-fault variation parameters. Builder and evaluator callbacks keep the campaign engine independent of a specific detector.

For each case, the runner records detections, expected matches, misses, unexpected detections, calibration observations, confusion counts, duration, and contained errors. It supports progress callbacks and `AbortSignal` cancellation without committing an aborted in-flight case. The replay manifest preserves ordered case identities and the SHA-256 of the stable campaign specification.

Aggregate evidence includes:

- confusion matrices overall and by profile, phase, and fault;
- episode precision, recall, and F1, using `null` when a denominator is not identifiable;
- scenario coverage;
- false alarms per completed run and per synthetic hour;
- time-to-detection distribution;
- advisory-score reliability summaries, including the currently named Brier score and expected calibration error fields, plus abstention. The source score is a normalized similarity, not a calibrated probability;
- seeded deterministic bootstrap intervals for precision, recall, and F1.

The validated campaign boundary caps a specification at 4 profiles, 64 scenarios, 12 seeds, 372 total cases, and 256 KiB. Serialized results are capped at 10 MiB, and each case is capped at 128 detections and 2,048 calibration observations. The wired default campaign is narrower: one supported generic fixed-wing profile, one nominal case plus three declared severity, duration, and onset-phase variants for each of ten fault families, 1 through 12 unique positive 32-bit seeds, 180 samples per case, and 300 bootstrap iterations. That produces 31 through 372 cases from the application. The three parameter sets are low and short in climb, standard in cruise, and high and long in descent. Other profile IDs or versions fail as contained `UnsupportedTemporalCampaignProfileError` cases because the temporal generator does not implement rotary-wing or other profile truth. Bootstrap iterations in arbitrary specifications are validated from 1 through 10,000.

`campaign-worker.v1` is implemented through an inline worker handler and a browser client. It versions requests, associates responses by request ID, reports progress, supports one active browser request, rejects malformed or stale responses, and exposes cancellation. The temporal executor yields to the worker event loop between cases so queued cancellation messages can be observed. A cancellation response carries a validated partial `CampaignResult` with completed and remaining cases; the browser promise still rejects with `CampaignCancelledError`, which retains that partial result for rendering and export. The temporal executor uses the real mission generator and investigation analyzer, maps the model class `sensor-lag` to generator scenario `lag`, and stores model output as advisory details. The application validates seed input, disables conflicting controls during a run, renders progress and terminal states, shows episode F1, false alarms per run, median detection delay, abstention, confusion, bootstrap interval, synthetic exposure, and replay identity, and exports `campaign.v1` JSON without source telemetry rows.

The wired path passed the local browser and network-disabled offline workflow. Those results apply to the checked working tree and must not be described as protected CI, Pages, or tagged release evidence until GitHub verifies the exact commit.

### Inspect episode timing

Open a local campaign JSON in **Investigation → Scenario lab** and select a planned case under **Supplemental episode timing**. The selected case shows its expected episode IDs, inclusive bounds and first confirmed active and recovery observations in elapsed milliseconds. Expand **Observed events** to inspect up to 40 observations per page. Comparison shows the same evidence independently for each selected side.

The legacy first-onset metric uses the first retained same-rule match at or after the declared onset, with no cutoff at recovery end. A retained observation without a timestamp may match under that contract. The supplemental measure uses the recorded generator window for each expected rule. It counts a confirmed active episode once when any timed observation matches that rule and exactly one window from onset through active end. Recovery begins strictly after active end and includes recovery end. A later recovery observation can coexist with an active hit.

The denominator includes all bounded expected rule episodes in completed cases with timing, including indeterminate episodes. Unbounded expected rules, completed cases without timing, failed cases and unattempted cases have separate coverage counts. Nominal cases can supply observations while contributing zero expected episodes. Events before, between or after same-rule windows describe relative timing. No inference about the cause of these observations follows from their position.

The optional per-case `campaign-episode-timing.v1` record contains bounded episodes, expected rules whose bounds are unavailable, and series of elapsed event times. The stock worker takes times from the full Investigation indication stream before first-onset deduplication. Generic evaluators supply their own observation series. Readers check recorded bounds and coverage of retained detections. An export alone cannot establish that its producer included every observation.

Episode IDs are unique per case. Events are identified within a case by rule, series, time and occurrence at that time. Events that could belong to multiple episodes receive an ambiguous position. An unknown time receives no timing credit. If such evidence could change the active outcome, the episode is indeterminate unless an active observation was independently confirmed. Events with no expected rule, or a same-rule window with unavailable bounds, remain visible. The format allows 128 episodes, 128 unbounded rule IDs, 128 series and 4,096 total observed events per case within the existing 10 MiB report limit.

The standalone Python history command derives the same timing coverage from the selected stored report. The detail command uses the zero-based planned case index and includes every recorded event with its position and eligible episode IDs.

```sh
python tools/analytics/temporal_campaign.py --database campaign.db ingest saved-campaign.json
python tools/analytics/temporal_campaign.py --database campaign.db report --run-id RUN_ID
python tools/analytics/temporal_campaign.py --database campaign.db timing --run-id RUN_ID --case-index 0
```

### Compare saved campaigns

**Paired active-window detections** measures a separate endpoint from the legacy first-onset comparison. It joins unique windows on rule ID, onset, inclusive active end and inclusive recovery end within a shared case. Each determinate pair contributes once to gained, lost, active in both, or no active hit in either. Recovery-only and after-window observations do not establish an active hit. A confirmed active observation establishes a hit even if other observations have uncertain attribution. Without a confirmed active observation, any unresolved eligible observation withholds the pair.

Both cases must be complete, with compatible profile, variation, seed, start instant, sampling, duration and measurement definition. Each report must identify its executor and supply matching versioned whole-input and generator digests. Known Workbench builds must support the recorded timing format and generator. Other executors need an explicit evaluator policy. An additional input commitment with a different digest or unknown conflicting encoding withholds comparison. These are checks on recorded declarations. Distinct identified evaluators can yield different results on a shared input. Conflicting events under an identical executor, policy and input withhold claims for that case.

Select a case and expand a window to inspect the local episode IDs, bounds in milliseconds, each side’s first confirmed times and eligible event series. The elapsed range on the window heading runs from onset through active end. Each event has a keyboard-accessible disclosure for its exact time, raw rule ID, sensor series, duplicate occurrence and eligible episodes. Same-rule events outside all windows have separate evidence with their time relative to the mission. Late events alone cannot be attributed to a particular episode. **Input and evaluator identities** shows each report’s full-input and generator digests, clock, executor and policy.

The active denominator covers only determinate paired episodes. Coverage separately lists unattempted and failed cases, completed cases without timing, unbounded rules, one-sided windows, repeated window definitions and unique pairs with withheld answers. The existing first-onset endpoint can still compare its supported relative-clock cases. A nominal-only pair has zero active-window opportunities.

Under **Investigation → Scenario lab → Compare saved campaigns**, choose a baseline and a candidate, then select **Compare reports**. Each local file passes the same 10 MiB limit, structural and metric checks, and digest verification as a reopened report. A rejected replacement leaves the displayed pair available. Comparison reads recorded evidence in the current page and runs no campaign.

Coverage counts the union of both replay plans. Cases join on profile ID and version, scenario, phase and seed. Matrix order and campaign-specific case IDs can differ. Drill down to see both local case IDs, variation settings, rule observations, elapsed milliseconds and any contained error. Report provenance includes the two file digests, specification digests, start instants, recorded runtimes and any saved checkpoints. These digests identify reported content. They do not attest who created it.

Outcome counts require two completed attempts with consistent generator variation, sampling, declared and realized duration, expected rule/onset pairs and negative rules. An unmatched plan, unattempted case, failure, contradictory match or observation outside the case window retains its coverage and carries a reason for withholding the outcome. Each expected rule is counted once per comparable case. The summary distinguishes gains, losses, detection on both sides and misses on both sides, then counts cases with only gains, only losses, mixed changes and unchanged outcomes. Identified nominal controls have separate case and unexpected-detection counts. An arbitrary case with no expected rules contributes no positive opportunity.

The [runtime identities checked for relative clocks](../src/campaign/compare.ts) generate 180 samples at 1,000 ms for the supported fixed-wing profile. Within each of these identities, equal seeds and generator settings allow comparing elapsed mission time across different absolute start instants. A discrepancy under the same deterministic executor is surfaced as a recorded difference. Other executors require matching runtime digests, start instants, sampling dimensions and a matching reported input digest for each pair. A custom producer may supply these optional specification fields.

```json
{
  "comparisonEvidence": {
    "evaluatorPolicy": "declared policy identifier",
    "caseInputSha256": {
      "<this report's full replay case ID>": "<lowercase SHA-256 of the generated input>"
    }
  }
}
```

Different declared evaluator policies can share a generated input. Reports without sufficient identities retain their plans, observations and provenance for inspection. The comparison describes only the paired synthetic evidence.

### Reproduce a selected case signal

Choose a case in **Compare saved campaigns**, then select **Reproduce baseline signal** or **Reproduce candidate signal**. Each side is checked independently. The signal view reproduces one completed synthetic input, even when the two sides cannot be compared. Returning closes the signal view and restores the selected case.

New completed Workbench cases carry `inputFingerprint` with `schemaVersion: "temporal-input.v1"`, a `generatorSha256`, and a `sha256` of the actual generated input captured before detector evaluation. The input digest covers the UTF-8 bytes of `stableCampaignStringify(TemporalScenario)`, including absolute timestamps, generator settings, all sensor measurements and nulls, quality flags, truth and fault timeline. The generator digest covers the campaign parameter mapping and its transitive local generator dependencies. The detector executor retains its separate runtime digest. Validating a report’s digests establishes consistency with its recorded claims, not authorship.

The signal view checks the version, generator identity, original start instant, profile, scenario, variation, seed and sampling dimensions, then regenerates the input with the same campaign generator and compares the full input digest. A mismatch leaves the waveform hidden. The channel selector covers all nine measurements. The sample cursor shows the exact UTC timestamp, elapsed milliseconds, quality and fault state. Missing measurements remain gaps. Saved observations retain their original rule and time. An off-grid event links to the nearest sample with a separate index label.

The signal view performs no detector or model evaluation. A custom evaluator can carry an independently verifiable input fingerprint for this generator. Its saved observations and reported executor are attributed to the original report. Older exports with only the executor digest or an unversioned comparison hash remain inspectable. Checkpoint continuation still requires the exact executor that created the checkpoint. Use its matching saved Workbench build to continue an older partial campaign.

## SQLite history

The `ingest` command returns the run ID and a `disposition`. An `inserted` result is the first snapshot of a run. An `extended` result adds previously unattempted cases. An `unchanged` result repeats the stored report. A `stale` result contains a shorter matching prefix. Both repeat and stale imports leave the stored report and child rows intact.

For a shared run ID, the importer compares the entire specification, ordered replay manifest, other fixed source fields and every overlapping case, including failures, calibration entries and detection details. Two snapshots with the same attempt count must agree on their summaries, metrics and any saved checkpoint as well. A conflict exits with code 1 and preserves the stored report. Whitespace and object key order do not affect comparisons. Array order matters. Equivalent numeric spellings such as `1`, `1.0` and `1e0` compare equally. A boolean such as `true` remains distinct from a number.

The importer verifies the specification SHA-256 using the TypeScript producer’s JSON representation. For a cancelled report with a `campaign-checkpoint.v1` checkpoint, it also verifies the SHA-256 of the replay manifest and committed cases. Older reports without a checkpoint can still be imported. Their specification digest covers the specification only. A first import of an unsealed report can therefore retain internally consistent changes to case evidence.

The producer uses binary64 numbers, UTF-16 key ordering, and JavaScript’s enumeration order for array-index property names. The importer rejects duplicate keys, nonfinite numbers and numeric tokens that would silently change value when converted to the producer’s shortest decimal spelling. Free-form JSON can store an unpaired UTF-16 surrogate as a JSON escape. A normalized SQLite text field, such as a detected rule ID, requires valid UTF-8 text. A rejected import preserves the previous snapshot.

SQLite serializes the comparison, capacity checks, insertion of new case evidence and replacement of summary metrics in one transaction. A history report reads the selected run and its child evidence from one snapshot even when an extension commits concurrently. The Python entry point `ingest_campaign_result` returns the run ID. `ingest_campaign_snapshot` also returns the disposition. If the caller already has an open transaction, it retains control of commit or rollback.

`tools/analytics/temporal_campaign.py` adds independent campaign migrations and four evidence tables:

- `campaign_runs` stores status, specification identity, counts, and the serialized result;
- `campaign_cases` stores matrix identity, status, duration, confusion, contained errors, and migration-v2 variation ID, severity scale, duration scale, and onset phase fields. Migration v3 scopes each deterministic case ID to its campaign run so repeated matrices can coexist in history;
- `campaign_detections` stores matched, missing, and unexpected evidence;
- `campaign_metrics` stores campaign, group, scenario, calibration, timing, and bootstrap values.

Foreign keys, uniqueness constraints, checks, and indexes protect relationships. Ingestion is parameterized and idempotent by campaign run ID. The full result remains stored in SQLite for reproducibility, while the selected-run or latest-run history report intentionally omits `result_json` and returns concise status, outcome, metric, and variation summaries. Integrity and summary reports are available. The importer rejects individual result files above 10 MiB, retained result payloads above 64 MiB, and database growth above 128 MiB. It fails explicitly and never silently prunes evidence.

## Pending work

- Complete browser, responsive, keyboard, accessibility, and export execution for the wired Investigation view on the release candidate.
- Ensure every activation path is gated by the displayed registry compatibility result. Low-level scoring does not independently recompute the artifact's file hash.
- Preserve the explicit `lag` to `sensor-lag` mapping and add full-stream, phase-, duration-, and recovery-aware model evaluation before treating selected-window observations as mission-level evidence.
- Verify the wired campaign controls and inline `campaign-worker.v1` client and worker end to end.
- Verify that cancellation remains responsive during the real CPU-bound campaign, not only with injected asynchronous test executors.
- Verify the campaign specification, matrix, per-case evidence, result, retained-payload, and database limits through the exact release-candidate gates before accepting untrusted input.
- Execute the compiled self-contained artifact with networking disabled and verify the Investigation view, inline worker, comparison overlay, and minimized exports.
- Run the complete TypeScript, Python, browser, accessibility, build, and release gates on one exact commit before making a v2.2 release claim.
