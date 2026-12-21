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
false-positive rate in the range 0 through 1. For the separate temporal evaluation
populations and their metrics, see the [temporal model evidence](../docs/temporal-model-evidence.md).

`queries.sql` contains fourteen named analyses covering recurring faults,
regressions, resolved findings, profile comparisons, message loss, benchmark
scaling, model quality, failed requirements, injected-fault coverage, adapter
data quality, quarantine trends, severity, slow benchmarks, and verification
outcomes. The generated `analytics/history.db` file is local evidence and is not
committed.
