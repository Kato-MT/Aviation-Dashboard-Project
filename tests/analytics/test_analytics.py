from __future__ import annotations

import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from tools.analytics.analytics import (
    DEFAULT_MIGRATIONS,
    DEFAULT_QUERIES,
    connect_database,
    import_benchmarks,
    import_model_evaluation,
    ingest_verification_report,
    integrity_check,
    load_named_queries,
    markdown_report,
    migrate,
    run_analytical_queries,
)


class AnalyticsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.database = Path(self.temporary.name) / "history.db"
        self.connection = connect_database(self.database)
        migrate(self.connection, DEFAULT_MIGRATIONS)

    def tearDown(self) -> None:
        self.connection.close()
        self.temporary.cleanup()

    def test_migrations_create_required_tables_and_indexes(self) -> None:
        tables = {
            row[0]
            for row in self.connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        self.assertTrue(
            {
                "runs",
                "sources",
                "findings",
                "injected_faults",
                "requirement_results",
                "benchmarks",
                "model_evaluations",
            }.issubset(tables)
        )
        indexes = {
            row[0]
            for row in self.connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index'"
            )
        }
        self.assertIn("idx_findings_run_rule", indexes)
        self.assertIn("idx_benchmarks_size", indexes)

    def test_migrations_are_idempotent(self) -> None:
        self.assertEqual(migrate(self.connection, DEFAULT_MIGRATIONS), [])
        count = self.connection.execute("SELECT COUNT(*) FROM schema_migrations").fetchone()[0]
        self.assertEqual(count, 2)

    def test_ingests_run_children_and_is_idempotent(self) -> None:
        report = {
            "runId": "run-test-001",
            "createdAt": "2026-07-17T00:00:00.000Z",
            "status": "pass",
            "profile": {"id": "included-baseline", "version": "1.0.0"},
            "provenance": {
                "applicationVersion": "2.0.0",
                "adapter": "legacy-csv",
                "datasetHash": "abc123",
            },
            "recordCounts": {"accepted": 85, "quarantined": 0, "validationErrors": 0},
            "sources": [{"sourceId": "baseline", "acceptedRecords": 85}],
            "findings": [
                {
                    "findingId": "finding-1",
                    "ruleId": "baseline.overspeed",
                    "severity": "warning",
                    "sourceId": "baseline",
                    "timestamp": "2026-01-01T00:00:01.000Z",
                    "classification": "persisting",
                    "observedValue": 501,
                    "expectedCondition": "airspeed <= synthetic threshold",
                    "evidence": {"sampleIndex": 1},
                }
            ],
            "injectedFaults": [
                {"faultId": "fault-1", "scenarioId": "overspeed", "detected": True}
            ],
            "requirementResults": [
                {"requirementId": "REQ-DIAG-001", "status": "pass", "testIds": ["T-1"]}
            ],
        }
        self.assertEqual(ingest_verification_report(self.connection, report), "run-test-001")
        ingest_verification_report(self.connection, report)
        self.assertEqual(self.connection.execute("SELECT COUNT(*) FROM runs").fetchone()[0], 1)
        self.assertEqual(self.connection.execute("SELECT COUNT(*) FROM findings").fetchone()[0], 1)
        self.assertEqual(self.connection.execute("SELECT accepted_records FROM runs").fetchone()[0], 85)

    def test_foreign_keys_reject_orphans(self) -> None:
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute(
                "INSERT INTO sources(run_id, source_id) VALUES ('missing-run', 'source')"
            )

    def test_imports_benchmarks_and_model_metrics(self) -> None:
        benchmark_count = import_benchmarks(
            self.connection,
            {
                "recordedAt": "2026-07-17T00:00:00.000Z",
                "environment": {"node": "v24"},
                "results": [
                    {
                        "name": "profile-rule-engine",
                        "sampleCount": 1000,
                        "durationMs": 10,
                        "throughputPerSecond": 100000,
                    }
                ],
            },
        )
        evaluation_id = import_model_evaluation(
            self.connection,
            {
                "modelVersion": "1.0.0",
                "generatedAt": "2026-07-17T00:00:00.000Z",
                "evaluation": {
                    "seeds": [701],
                    "metrics": {
                        "precision": 0.9,
                        "recall": 0.95,
                        "f1": 0.924,
                        "falsePositiveRate": 0.01,
                    },
                },
                "qualityGate": {"passed": True},
            },
        )
        self.assertEqual(benchmark_count, 1)
        self.assertTrue(evaluation_id.startswith("model-"))
        self.assertEqual(self.connection.execute("SELECT COUNT(*) FROM benchmarks").fetchone()[0], 1)
        self.assertEqual(
            self.connection.execute("SELECT quality_gate_passed FROM model_evaluations").fetchone()[0],
            1,
        )

    def test_tc_db_007_rejects_temporal_evaluations_without_recording_scores(self) -> None:
        models = Path(__file__).resolve().parents[2] / "models"
        pointwise = json.loads((models / "evaluation_v1.json").read_text(encoding="utf-8"))
        evaluation_id = import_model_evaluation(self.connection, pointwise)

        for name in ("temporal_evaluation_v1.json", "temporal_evaluation_v2.json"):
            with self.subTest(artifact=name):
                temporal = json.loads((models / name).read_text(encoding="utf-8"))
                with self.assertRaisesRegex(ValueError, r"evaluation\.metrics\.precision"):
                    import_model_evaluation(self.connection, temporal)

        rows = self.connection.execute(
            "SELECT evaluation_id, f1 FROM model_evaluations"
        ).fetchall()
        self.assertEqual(
            [tuple(row) for row in rows],
            [(evaluation_id, pointwise["evaluation"]["metrics"]["f1"])],
        )

    def test_tc_db_007_rejects_invalid_model_metrics_and_preserves_explicit_zero(self) -> None:
        metrics = {"precision": 0.0, "recall": 0.0, "f1": 0.0, "falsePositiveRate": 0.0}
        for value in (None, True, "0.9", float("nan"), float("inf"), -0.1, 1.1):
            with self.subTest(value=value):
                document = {"evaluation": {"metrics": {**metrics, "f1": value}}}
                with self.assertRaisesRegex(ValueError, r"evaluation\.metrics\.f1"):
                    import_model_evaluation(self.connection, document)

        self.assertEqual(
            self.connection.execute("SELECT COUNT(*) FROM model_evaluations").fetchone()[0], 0
        )
        import_model_evaluation(self.connection, {"evaluation": {"metrics": metrics}})
        self.assertEqual(
            self.connection.execute("SELECT f1 FROM model_evaluations").fetchone()[0], 0.0
        )

    def test_integrity_check_passes(self) -> None:
        self.assertEqual(
            integrity_check(self.connection),
            {"ok": True, "integrity": ["ok"], "foreignKeyViolations": []},
        )

    def test_tc_db_005_aggregates_adapter_quarantine_rates(self) -> None:
        for run_id, adapter, accepted, quarantined in (
            ("csv-small", "legacy-csv", 1, 1),
            ("csv-large", "legacy-csv", 8, 0),
            ("json-empty", "versioned-json", 0, 0),
        ):
            ingest_verification_report(
                self.connection,
                {
                    "runId": run_id,
                    "adapter": adapter,
                    "recordCounts": {"accepted": accepted, "quarantined": quarantined},
                },
            )

        results = run_analytical_queries(self.connection)["adapter_data_quality"]
        self.assertEqual(
            {row["adapter"]: row["quarantine_rate"] for row in results},
            {"legacy-csv": 0.1, "versioned-json": None},
        )

    def test_fourteen_named_queries_execute_and_render(self) -> None:
        queries = load_named_queries(DEFAULT_QUERIES)
        self.assertGreaterEqual(len(queries), 14)
        results = run_analytical_queries(self.connection, DEFAULT_QUERIES)
        self.assertEqual(set(results), set(queries))
        report = markdown_report(results)
        self.assertIn("# Verification History Analytics", report)
        self.assertIn("## Recurring Faults", report)


if __name__ == "__main__":
    unittest.main()

