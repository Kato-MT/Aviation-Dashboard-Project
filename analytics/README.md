# Verification History Analytics

The local SQLite history store uses Python's standard `sqlite3` module. It is
designed for exported verification evidence, not uploaded source telemetry.
Foreign keys, versioned migrations, indexes, integrity checks, and idempotent
imports are enabled by default.

## Try the benchmark report

Run this from the repository root in PowerShell. It uses the checked-in
benchmark and a fresh temporary directory so your local history and the
tracked Markdown report stay untouched.

```powershell
$folder = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
$db = Join-Path $folder.FullName 'history.db'
$json = Join-Path $folder.FullName 'trends.json'
python tools/analytics/analytics.py --database $db import-benchmarks benchmark/latest.json
python tools/analytics/analytics.py --database $db report --format json --output $json
$report = Get-Content -Raw $json | ConvertFrom-Json
$report.benchmark_scaling | Select-Object benchmark_name, sample_count, measurements, average_duration_ms
```

Expect one measurement each for 1,000, 10,000 and 100,000 samples. The JSON
file also includes the other [history queries](../docs/analytics-queries.md).
Queries without matching evidence return empty lists.

## Export just the sections you need

Using the temporary database above, list the available sections and export
the benchmark averages alongside the slowest individual measurements.

```powershell
$tool = 'tools/analytics/analytics.py'
python $tool list-queries
$selected = Join-Path $folder.FullName 'benchmarks.md'
python $tool --database $db report --query benchmark_scaling --query slowest_benchmarks --output $selected
if ($LASTEXITCODE -ne 0) { throw 'Report export failed' }
Get-Content -Raw $selected
```

`list-queries` reads the query catalog without opening the database.
Repeat `--query` to choose sections in order. Repeated names appear once.
Omit the flag for the full report, or add `--format json` for structured output.
An unknown section stops the export before any queries run.

Choose a regular output file separate from the database, its journal files,
the migration scripts and the query catalog. The exporter writes a temporary
file in the destination directory and replaces the previous report only after
the write succeeds. Symbolic links are rejected as output paths.

## Refresh the default report

Imports update the database. Run `pnpm analytics` after importing evidence to
regenerate `analytics/latest-report.md` from the default database. Replace the
verification report path with your exported file.

```powershell
python tools/analytics/analytics.py ingest path/to/verification-report.json
python tools/analytics/analytics.py import-benchmarks benchmark/latest.json
python tools/analytics/analytics.py import-model models/evaluation_v1.json
python tools/analytics/analytics.py integrity
pnpm analytics
```

The model import expects the pointwise evaluation shape in `models/evaluation_v1.json`.
Its `evaluation.metrics` object must include numeric precision, recall, F1, and
false-positive rate in the range 0 through 1. If supplied, `qualityGate` must be
an object and `qualityGate.passed` must be a JSON boolean. An omitted result
defaults to a failed gate. A string such as `"false"` rejects the import and
leaves existing history unchanged.

For the separate temporal evaluation
populations and their metrics, see the [temporal model evidence](../docs/temporal-model-evidence.md).

`queries.sql` contains fourteen named analyses covering recurring faults,
regressions, resolved findings, profile comparisons, message loss, benchmark
scaling, model quality, failed requirements, injected-fault coverage, adapter
data quality, quarantine trends, severity, slow benchmarks, and verification
outcomes. The generated `analytics/history.db` file is local evidence and is not
committed.

## Find a stored campaign run

Campaign history uses a separate database from the verification reports above.
Run these commands from the repository root with an existing campaign history.
Set `$db` to the path used for the original campaign import.

```powershell
$tool = 'tools/analytics/temporal_campaign.py'
$db = 'analytics/campaign-history.db'
if (-not (Test-Path -LiteralPath $db)) { throw 'Check the campaign database path' }
python $tool --database $db integrity
if ($LASTEXITCODE -ne 0) { throw 'Inspect the integrity results before continuing' }
$history = python $tool --database $db list-runs --limit 10 | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not list campaign runs' }
$history.runs | Format-Table campaign_run_id, status, completed_cases, remaining_cases
if ($history.runs.Count -gt 0) {
    $id = $history.runs[0].campaign_run_id
    python $tool --database $db report --run-id $id
}
```

The integrity command returns exit code 1 if SQLite or foreign key checks fail.
The listing defaults to 20 runs and accepts limits from 1 to 100. Runs sort by
creation timestamp and then run ID, both descending. Reimporting an older run
doesn't move it to the top. An empty `runs` array means no runs matched.

To investigate unfinished work, pass `--status cancelled` or
`--status completed-with-errors` to `list-runs`. Use `--status completed` for
successful runs. Combine a status filter with `--campaign-id` and an exact ID
to narrow the search before the limit applies. Only summary fields are listed.
The full campaign stays in SQLite.
