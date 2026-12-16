# Architecture

## Purpose

Flight Diagnostics Workbench turns external synthetic telemetry into reproducible diagnostic and verification evidence. The design separates input handling, validation, detection, comparison, presentation, and persistence so that each stage can be tested without a browser.

Every bundled dataset, threshold, profile, and injected scenario is synthetic and unclassified. The architecture is educational and is not intended for operational or safety use.

## Data flow

```mermaid
flowchart LR
    A["CSV, JSON, or WebSocket"] --> B["Versioned adapters"]
    B --> C["Schema validation and normalization"]
    C --> D["Canonical telemetry run"]
    D --> E["Profile-driven deterministic rules"]
    D --> F["Experimental pointwise model"]
    E --> G["Evidence-backed findings"]
    F --> G
    G --> H["Baseline versus candidate verification"]
    H --> I["Accessible UI and evidence exports"]
    I --> J["Optional local SQLite history"]
    K["Seeded temporal scenarios"] --> L["Phase state and sensor fusion"]
    L --> M["Deterministic temporal indications"]
    L --> N["Experimental temporal model"]
    M --> O["Investigation and worker campaigns"]
    N --> O
    O --> I
    O --> J
```

The deterministic path is the authority. Experimental model output is an additional comparison signal and cannot suppress or downgrade deterministic findings.

## Layers

### 1. External inputs

- **Legacy CSV adapter:** preserves the included fixture and its exact field mapping.
- **Versioned JSON adapter:** requires a supported schema version and explicit units. Monitor imports `telemetry.v1` sample timestamps with the calendar and clock rules below.
- **Browser demo adapter:** produces protocol messages locally without a network dependency.
- **WebSocket adapter:** accepts only the documented versioned message protocol.

Adapters do not guess units, repair malformed values, or silently discard records. A mapping either declares the external field and unit or fails validation.

#### Legacy CSV field counts and locations

Legacy CSV adapter 2.1.0 checks each nonblank logical record against the number of header fields before assigning names. A wide or short record is quarantined with one recoverable `MALFORMED_CSV` issue. Diagnostics gives its physical start line and the actual and expected counts. Other full-width records continue through the usual value and unit checks.

Named extra columns count toward the declared width. Supply an empty field explicitly for an optional sequence or note, or omit its column from the header for the entire file. A missing field in the middle of a numeric row can otherwise shift later values into plausible channels. Equal-width data still depends on the producer using the declared column order.

The header and every retained record use one-based physical start lines. CRLF counts as one line break, and lone CR and LF each count as one. Blank records advance the source location. Quoted newlines remain in the field and advance the physical line. Elapsed CSV timestamps still use minutes and seconds.

Standard diagnostic exports include counts and locations for width failures. Enabling **Include uploaded source data in JSON export** also includes the ordered decoded fields in `quarantinedRows[].raw.cells`. Quotes used as CSV syntax have already been decoded. Matched-width rows with value errors retain their existing named-field evidence.

#### Telemetry sample timestamps

JSON adapter 2.1.0 reads an explicit instant for every sample. Use a four-digit Gregorian calendar date, `T`, a 24-hour clock with seconds, and either `Z` or a numeric offset in `±HH:MM` form. Lowercase `t` and `z` and surrounding whitespace are accepted. Offset hours range from 00 to 23 and minutes from 00 to 59. `-00:00` gives the same known UTC instant as `Z` while preserving the original spelling.

For example, `2026-12-02T07:00:00.123987-05:00` normalizes to `2026-12-02T12:00:00.123Z`. Fractions may have one or more digits. Short fractions are padded on the right, and digits beyond milliseconds are truncated. Each accepted sample keeps its original timestamp. Years 0000 through 9999 use proleptic Gregorian leap-year rules. When an offset carries the UTC date across these limits, the normalized string uses the signed six-digit UTC year returned by `toISOString()`, such as `-000001` or `+010000`.

Date-only values, a local time without a zone, compact offsets such as `-0500`, impossible calendar dates, hour 24, and leap-second notation are quarantined. Earlier adapters delegated these strings to the host parser, which accepted some and could normalize them differently by time zone. Diagnostics identifies the sample row and reason. Correct the source clock or supply the known zone before reopening the file.

A local JSON file must be valid UTF-8. A leading UTF-8 BOM is permitted. Provenance reports the byte count and SHA-256 of the original file, including any BOM, original line endings and non-ASCII content. A malformed UTF-8 document records its byte identity and blocks analysis. A programmatic string uses its UTF-8 encoding. An already-parsed object uses the adapter's stable JSON serialization. Offsets that describe the same instant may have different source-file digests.

Legacy CSV uses elapsed minutes and seconds. The separate streaming envelope carries its own timestamp and the stream-health display uses receipt time. The campaign worker uses generated mission clocks.

### 2. Validation and normalization

Validation is split into two levels:

- **Fatal run issues** prevent analysis, such as an unsupported schema, missing required columns, incompatible profile, or input above a hard limit.
- **Recoverable row issues** quarantine the affected record and remain visible in the verification report, such as blank, nonnumeric, nonfinite, or invalid timestamp values.

Diagnostics indexes the current run's quarantined records by issue code. Each distinct code contributes the original row once to its matching list. The panel renders at most 25 records per page and keeps their original import order, source row numbers and all issue messages. JSON timestamp errors share the bounded text preview used by the findings table. Choosing another code starts on the first matching page. Replacing the run clears the filter and page. The index holds references to the original records and is used only for display.

The normalized representation has one time basis and explicitly declared units. Raw source values are retained only as limited evidence where safe and necessary. They are never interpreted as markup.

### 3. Canonical contracts

`TelemetryRun` contains:

- schema version and run metadata;
- selected adapter and profile provenance;
- sources and canonical samples;
- accepted and quarantined counts;
- validation issues and source hash.

`TelemetrySample` contains:

- source ID;
- optional sequence number;
- normalized timestamp;
- channel measurements;
- explicit units;
- quality flags.

`DetectionProfile` contains:

- profile ID, version, and synthetic-data declaration;
- supported schema and channels;
- allowed units and field mappings;
- enabled rules and parameters;
- cadence and freshness expectations where applicable.

`Finding` contains:

- stable rule ID and severity;
- source, time, and optional sequence location;
- observed value and expected condition;
- deterministic evidence and quality context.

`VerificationRun` contains:

- application, schema, profile, and adapter versions;
- dataset hashes and record counts;
- validation summaries;
- baseline and candidate findings;
- resolved, persisting, and newly introduced classifications;
- requirement results and final pass or fail status.

### 4. Deterministic rule engine

Rules are pure operations over a canonical run and profile. Each rule has a stable identifier, explicit inputs, declared expected condition, and deterministic output order. Profile data controls thresholds and channel applicability. Source code controls rule semantics.

Rule families cover:

- presence and numeric validity;
- absolute range;
- rate of change using actual timestamps;
- duplicate, out-of-order, and gapped timestamps;
- missing and duplicate sequences;
- frozen sensors and stale feeds;
- schema and profile mismatch;
- the preserved overspeed, rapid-descent, and fuel-change compatibility conditions.

### 5. Fault injection

Fault injectors accept a seed, a declared scenario, and a nominal synthetic run. They return the changed run plus a manifest of injected faults. The same inputs must produce byte-equivalent manifests and equivalent findings.

Injection is separate from detection. A detector cannot inspect the injection manifest. Evaluation compares detector output with the manifest after both operations complete.

### 6. Verification

Verification uses a stable finding identity derived from rule ID, source, and diagnostic location. It classifies candidate findings as:

- **resolved:** present in the baseline and absent in the candidate;
- **persisting:** equivalent evidence is present in both;
- **new:** absent in the baseline and present in the candidate.

The comparison records validation changes as well as detection changes. A candidate with fatal validation errors cannot pass.

### 7. Presentation

The browser layer renders five views from immutable application state:

- **Monitor:** charts, gauges, alerts, and replay controls.
- **Diagnostics:** filterable findings and evidence.
- **Verification:** baseline and candidate selection, classification, and pass or fail evidence.
- **Investigation:** seeded temporal missions, linked traces, phase and lifecycle bands, sensor-fusion residuals, deterministic indications, advisory hypotheses, and campaign evidence.
- **Configuration:** active versions, mappings, rules, provenance, and declared limits.

All status is represented with text and icons in addition to color. Controls expose accessible names and keyboard behavior. A failed load clears or replaces incompatible current state so prior results cannot be mistaken for the new file.

#### Monitor display and replay

A source-local trace uses the channel named by the selected profile and checks its recorded unit exactly. Missing or incompatible readings interrupt that trace. A quarantined source row interrupts its own trace, and an unassigned rejected row can interrupt every source. Monitor can still show the original number and its recorded unit beside a hidden gauge. Numeric rules require a finite value in the exact profile unit. A missing or incompatible reading interrupts only the affected source and channel. A quarantine interrupts histories for the affected source, or all possible sources for a row without an identity. Timing and sequence checks remain independent. The pointwise preview requires the fixed-wing profile and all declared model inputs in their expected units. A stream must declare those units for its own source in the current connection.

Elapsed coordinates use signed millisecond differences from the source's first accepted record. Charts bound the number of plotted points and retain extrema. The cursor always refers to an original accepted record. Intervals connect adjacent accepted records in the same source with a positive duration. The endpoints are observations, with no inference about intervening data.

Local JSON bookmarks contain a version, hashes, an observation index, the axis and, for interval bookmarks, two endpoint indices. Opening a bookmark checks the dataset digest, adapter, profile, interpretation and selected indices before changing the view. The hashes detect mismatch and do not authenticate the sender.

### 8. Exports

Diagnostic and verification JSON include identifiers, provenance, complete validation issues and finding evidence, which can contain submitted values. Findings CSV includes source IDs, times, channels, observed and expected values, and evidence. The source checkbox adds source definitions, complete accepted samples and raw quarantined rows to Configuration's run export.

Diagnostics can also download `validation-summary.v1.json` from the current run. The [closed JSON schema](../schemas/validation-summary.v1.schema.json) allows only the version, record totals, fatal status, fixed issue codes, counts and row numbers. Unsupported issue codes, invalid locations or invalid totals prevent the download.

- `receivedRecords` is the adapter-recorded total. Fatal validation can stop evaluation before any rows are accepted or quarantined. A malformed or unparsed file may yield only a partial count of its intended records.
- `issues` counts the entire canonical validation issue list. `byCode` contains the same counts for each observed code in alphabetical order. Neither the quarantine list nor rule-engine findings contribute additional occurrences. Accepted measurements can produce rule warnings with zero validation issues.
- `affectedRowNumbers` lists the distinct positive locations in ascending order. CSV uses physical source lines, including a fatal header or syntax location when recorded. JSON uses one-based sample positions. A recorded location does not imply that a data record was quarantined.
- `occurrences` counts every issue, including repeats on one row. `affectedRowCount` counts distinct locations. `runLevelOccurrences` counts issues without a recorded location. `fatalOccurrences` counts fatal issues with or without a location.

### 9. v2.1 streaming

The local simulator and browser demo use the same protocol. Every message requires
`type`, `protocolVersion`, `sourceId`, `sequence`, and `timestamp`. The message
type determines which additional fields are required:

| Type        | Additional required fields                            |
| ----------- | ----------------------------------------------------- |
| `hello`     | `schemaVersion`, `profileId`, `units`, `capabilities` |
| `telemetry` | `measurements`, `qualityFlags`                        |
| `heartbeat` | `status`, `uptimeMs`, `queueDepth`, `droppedMessages` |
| `end`       | `reason`, `finalSequence`                             |

Each connection has a bounded queue. When pressure exceeds the configured capacity, the system increments a visible dropped-message count. It never presents silent loss as a complete stream. Reconnect uses bounded exponential backoff, and heartbeat age is reported separately from transport status.

### 10. v2.1 learned baseline

Python training generates nominal synthetic telemetry, fits a versioned robust covariance artifact, and evaluates held-out seeds with labeled injected faults. TypeScript inference consumes only the exported artifact. The UI shows anomaly score and per-channel residual contribution next to deterministic findings.

The model is disabled by default unless held-out evidence meets both gates: F1 at least 0.85 and false-positive rate at most 5 percent. Meeting those gates does not make the model authoritative and is not a claim about real-world performance.

### 11. v2.1 history analytics

Python's standard `sqlite3` module owns migrations and integrity checks. The schema includes runs, sources, findings, injected faults, requirement results, benchmarks, and model evaluations. Foreign keys are enabled for every connection. Indexed identifiers and timestamps support documented trend queries.

Local databases are generated artifacts and are not committed or sent by the web application.

### 12. v2.2 model registry and agreement

Each learned artifact is registered by profile and version. The entry declares training, calibration, held-out evaluation, model-card, and quality-gate evidence references. Compatibility evaluates schema, profile, channels, units, cadence, window length, artifact identity, configuration identity, stored quality evidence, and the user's enablement choice. Unsupported combinations return explicit reasons and never fabricate a score.

Agreement records distinguish both-indicate, rules-only, model-only, and both-nominal states. These labels compare signals; deterministic rules remain the production authority.

### 13. v2.2 temporal scenarios and phase state

The temporal generator produces seeded, redundant, noisy synthetic measurements for ground, takeoff, climb, cruise, descent, and landing. Ten declared fault classes include onset, active duration, and recovery labels. A deterministic state machine uses confirmation windows and hysteresis to record phase transitions with evidence.

The fault manifest is display and evaluation truth only. Deterministic indications and model features read observed telemetry, never fault labels.

### 14. v2.2 sensor fusion and temporal inference

A two-state altitude and vertical-rate estimator predicts hidden state, updates from redundant measurements, and retains innovations, normalized residuals, gains, missing-sensor evidence, and 95 percent uncertainty bands. This is a simplified synthetic Kalman baseline, not a flight estimator.

The temporal evidence has two deliberately separate tracks. Model v1 is research-evidence-only. Its separate five-channel generator supports the same-population persistence, linear, unchanged covariance, and compatible deterministic-rule projections plus the disjoint post-hoc challenge. Those metrics do not describe the browser's production-integrated path.

Model v2 is the production-integrated advisory artifact. It is fitted in Python from the actual TypeScript mission generator, Investigation projection, and 51-feature browser encoder, then scored locally in TypeScript with parity fixtures. Its held-out values cover one deliberately selected 40-sample causal window for each seed-label mission. They are selected-window observations, not episode-level or full-stream performance. Runtime inference evaluates every rolling window after warmup, so end-to-end false alarms, onset detection, delay, phase, duration, and recovery require separate campaign evidence. Its normalized distance scores rank hypotheses but are not calibrated probabilities.

### 15. v2.2 campaign execution

`CampaignSpec` expands declared profiles, parameterized scenarios, and seeds into a deterministic case matrix. The wired fixed-wing campaign covers three severity, duration, and onset-phase configurations per fault family and fails other profile identities closed. An inline worker evaluates one active request, publishes progress, yields between cases to observe cancellation, contains per-case failures, and returns a versioned complete or partial `CampaignResult` with replay hashes. Metrics include expected, missing, and unexpected detections; confusion by profile, phase, and fault; episode precision, recall, and F1; false alarms; detection delay; calibration; abstention; and deterministic bootstrap intervals.

The browser exports campaign evidence without uploaded telemetry. Ordered Python `sqlite3` migrations ingest explicit campaign reports into local history tables with foreign keys, indexes, integrity checks, queryable variation fields, and run-scoped deterministic case identity. The full result stays in SQLite, while concise history output omits the duplicate serialized payload.

### 16. v2.2 Investigation presentation

Chart.js renders linked observed, predicted, fused, uncertainty, phase, fault-lifecycle, detection, and residual evidence. Replay and chart seeking use a shared selected-sample index. Keyboard controls, text status, reduced motion, responsive layouts, and explicit empty, unsupported, warning, cancellation, and failure states remain part of the UI contract.

## Trust boundaries

```mermaid
flowchart TB
    U["Untrusted file or socket input"] --> V["Size, protocol, and schema boundary"]
    V --> Q["Validated samples and quarantined rows"]
    Q --> R["Pure deterministic analysis"]
    R --> S["Escaped application state"]
    S --> E["Explicit local export"]
    S --> P["Optional local history import"]
```

The browser is the primary trust boundary. GitHub Pages serves static assets only. The local simulator and analytics tools are developer features and do not receive public web uploads.

## Build and deployment

- Vite builds strict TypeScript modules with dependencies bundled locally.
- The Pages artifact and offline HTML artifact come from the same commit and lockfile.
- CI checks normal, empty, failure, accessibility, responsive, and offline paths.
- Release automation generates an SBOM, checksums, and provenance for the exact release artifacts.
- GitHub Pages deploys only after CI succeeds for the selected commit.

See [configuration-management.md](configuration-management.md) for version ownership and [release-verification.md](release-verification.md) for the evidence gate.
