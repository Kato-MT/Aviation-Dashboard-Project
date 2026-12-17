from __future__ import annotations

import copy
import hashlib
import json
import sqlite3
import subprocess
import sys
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier
from typing import Any
from unittest.mock import patch

import tools.analytics.temporal_campaign as temporal_campaign

from tools.analytics.temporal_campaign import (
    CAMPAIGN_MIGRATION_V1_SQL,
    CAMPAIGN_MIGRATION_VERSION,
    MAX_CAMPAIGN_CASES,
    MAX_CAMPAIGN_RESULT_BYTES,
    campaign_integrity_check,
    campaign_report,
    connect_campaign_database,
    ingest_campaign_result,
    ingest_campaign_snapshot,
    migrate_campaign_schema,
    validate_campaign_result,
)


def _group(group_id: str) -> dict[str, Any]:
    return {
        "groupId": group_id,
        "confusion": {
            "truePositives": 1,
            "falsePositives": 1,
            "trueNegatives": 1,
            "falseNegatives": 1,
        },
        "episodes": {"precision": 0.5, "recall": 0.5, "f1": 0.5},
    }


def _campaign_result() -> dict[str, Any]:
    result: dict[str, Any] = {
        "schemaVersion": "campaign.v1",
        "runId": "pending",
        "campaignId": "temporal-evaluation",
        "createdAt": "2026-07-17T00:00:00.000Z",
        "status": "completed",
        "spec": {
            "schemaVersion": "campaign.v1",
            "campaignId": "temporal-evaluation",
            "createdAt": "2026-07-17T00:00:00.000Z",
            "profiles": [
                {"profileId": "fixed-wing", "profileVersion": "1.0.0"}
            ],
            "scenarios": [
                {
                    "scenarioId": "temporal-disorder",
                    "phase": "cruise",
                    "variation": {
                        "variationId": "high-long-descent",
                        "generatorScenarioId": "oscillation",
                        "severityScale": 1.35,
                        "durationScale": 1.25,
                        "onsetPhase": "descent",
                    },
                }
            ],
            "seeds": [17],
        },
        "replayManifest": {
            "schemaVersion": "campaign.v1",
            "campaignId": "temporal-evaluation",
            "specSha256": "pending",
            "cases": [
                {
                    "caseId": "case-001",
                    "caseIndex": 0,
                    "profile": {
                        "profileId": "fixed-wing",
                        "profileVersion": "1.0.0",
                    },
                    "scenarioId": "temporal-disorder",
                    "phase": "cruise",
                    "seed": 17,
                    "variation": {
                        "variationId": "high-long-descent",
                        "generatorScenarioId": "oscillation",
                        "severityScale": 1.35,
                        "durationScale": 1.25,
                        "onsetPhase": "descent",
                    },
                }
            ],
        },
        "summary": {
            "plannedCases": 1,
            "attemptedCases": 1,
            "completedCases": 1,
            "failedCases": 0,
            "remainingCases": 0,
        },
        "cases": [
            {
                "caseId": "case-001",
                "caseIndex": 0,
                "seed": 17,
                "profile": {
                    "profileId": "fixed-wing",
                    "profileVersion": "1.0.0",
                },
                "scenarioId": "temporal-disorder",
                "phase": "cruise",
                "status": "completed",
                "syntheticDurationMs": 3_600_000,
                "expectedDetections": [
                    {"ruleId": "temporal.out-of-order", "episodeStartMs": 100},
                    {"ruleId": "temporal.gap", "episodeStartMs": 200},
                ],
                "negativeRuleIds": ["sensor.frozen", "nominal.safe"],
                "detections": [
                    {
                        "ruleId": "temporal.out-of-order",
                        "detectedAtMs": 125,
                        "confidence": 0.95,
                    },
                    {
                        "ruleId": "sensor.frozen",
                        "detectedAtMs": 300,
                        "confidence": 0.2,
                    },
                ],
                "confusion": {
                    "truePositives": 1,
                    "falsePositives": 1,
                    "trueNegatives": 1,
                    "falseNegatives": 1,
                },
                "matchedDetections": [
                    {
                        "expected": {
                            "ruleId": "temporal.out-of-order",
                            "episodeStartMs": 100,
                        },
                        "detection": {
                            "ruleId": "temporal.out-of-order",
                            "detectedAtMs": 125,
                            "confidence": 0.95,
                        },
                        "timeToDetectionMs": 25,
                    }
                ],
                "missingDetections": [
                    {"ruleId": "temporal.gap", "episodeStartMs": 200}
                ],
                "unexpectedDetections": [
                    {
                        "ruleId": "sensor.frozen",
                        "detectedAtMs": 300,
                        "confidence": 0.2,
                    }
                ],
                "calibration": [
                    {"confidence": 0.95, "correct": True, "abstained": False},
                    {"confidence": 0.2, "correct": False, "abstained": False},
                ],
            }
        ],
        "metrics": {
            "confusion": {
                "truePositives": 1,
                "falsePositives": 1,
                "trueNegatives": 1,
                "falseNegatives": 1,
            },
            "episodes": {"precision": 0.5, "recall": 0.5, "f1": 0.5},
            "confusionByProfile": [_group("fixed-wing@1.0.0")],
            "confusionByPhase": [_group("cruise")],
            "confusionByFault": [_group("temporal-disorder")],
            "scenarioCoverage": [
                {
                    "scenarioId": "temporal-disorder",
                    "plannedCases": 1,
                    "completedCases": 1,
                    "casesWithAllExpected": 0,
                    "expectedEpisodes": 2,
                    "detectedExpectedEpisodes": 1,
                    "coverage": 0.5,
                }
            ],
            "falseAlarmsPerRun": 1,
            "falseAlarmsPerSyntheticHour": 1,
            "syntheticHours": 1,
            "timeToDetection": {
                "count": 1,
                "minimumMs": 25,
                "maximumMs": 25,
                "meanMs": 25,
                "medianMs": 25,
                "p95Ms": 25,
            },
            "calibration": {
                "sampleCount": 2,
                "abstentionCount": 0,
                "abstentionRate": 0,
                "brierScore": 0.02125,
                "expectedCalibrationError": 0.125,
            },
            "bootstrap": {
                metric_name: {
                    "estimate": 0.5,
                    "lower": 0.25,
                    "upper": 0.75,
                    "confidenceLevel": 0.95,
                    "iterations": 200,
                }
                for metric_name in ("precision", "recall", "f1")
            },
        },
    }
    return _seal_campaign_result(result)


def _seal_campaign_result(result: dict[str, Any]) -> dict[str, Any]:
    spec = result["spec"]
    spec["campaignId"] = result["campaignId"]
    spec["createdAt"] = result["createdAt"]
    digest = hashlib.sha256(
        json.dumps(
            spec,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
            allow_nan=False,
        ).encode("utf-8")
    ).hexdigest()
    result["runId"] = f"{result['campaignId']}-{digest[:16]}"
    result["replayManifest"]["campaignId"] = result["campaignId"]
    result["replayManifest"]["specSha256"] = digest
    return result


def _history_snapshots() -> tuple[dict[str, Any], dict[str, Any]]:
    partial = _campaign_result()
    partial["spec"]["seeds"].append(18)
    second = copy.deepcopy(partial["replayManifest"]["cases"][0])
    second.update(caseId="case-002", caseIndex=1, seed=18)
    partial["replayManifest"]["cases"].append(second)
    partial["summary"].update(plannedCases=2, remainingCases=1)
    partial["status"] = "cancelled"
    _seal_campaign_result(partial)
    full = copy.deepcopy(partial)
    failure = copy.deepcopy(full["cases"][0])
    failure.update(
        caseId="case-002",
        caseIndex=1,
        seed=18,
        status="failed",
        error={"name": "FixtureError", "message": "Synthetic failure"},
        detections=[],
        matchedDetections=[],
        unexpectedDetections=[],
        calibration=[],
        missingDetections=failure["expectedDetections"],
        confusion=dict.fromkeys(failure["confusion"], 0),
    )
    full["cases"].append(failure)
    full["status"] = "completed-with-errors"
    full["summary"].update(attemptedCases=2, remainingCases=0, failedCases=1)
    return partial, full


class TemporalCampaignAnalyticsTests(unittest.TestCase):
    def test_supplemental_timing_coverage_and_conflict_preserve_history(self) -> None:
        result = _campaign_result()
        self.assertIsNone(campaign_report(self.connection)["episodeTiming"])
        timing = {
            "schemaVersion": "campaign-episode-timing.v1",
            "episodes": [{"episodeId": "a", "ruleId": "temporal.out-of-order",
                          "onsetMs": 100, "activeEndMs": 110, "recoveryEndMs": 120}],
            "unboundedRuleIds": ["temporal.gap"],
            "observations": [
                {"ruleId": "temporal.out-of-order", "seriesId": "observed", "timesMs": [125, None]},
                {"ruleId": "sensor.frozen", "seriesId": "nominal", "timesMs": [300]},
            ],
        }
        result["cases"][0]["episodeTiming"] = timing
        run_id = ingest_campaign_result(self.connection, result)
        summary = campaign_report(self.connection, run_id)["episodeTiming"]
        self.assertEqual((summary["active"], summary["indeterminate"], summary["boundedEpisodes"]), (0, 1, 1))
        detail = temporal_campaign._read_case_timing(self.connection, run_id, 0)
        self.assertEqual([event["position"] for event in detail["events"]], ["after", "unrelated", "unknown"])
        with self.assertRaisesRegex(ValueError, "Case index"):
            temporal_campaign._read_case_timing(self.connection, run_id, 1)
        timing["observations"][0]["timesMs"] = [None]
        with self.assertRaisesRegex(ValueError, "Retained detection absent"):
            ingest_campaign_result(self.connection, result)
        self.assertEqual(temporal_campaign._read_case_timing(self.connection, run_id, 0), detail)

    def setUp(self) -> None:
        self.database = Path.cwd() / f".campaign-test-{uuid.uuid4().hex}.db"
        self.connection = connect_campaign_database(self.database)
        self.assertEqual(
            migrate_campaign_schema(self.connection), [1, 2, CAMPAIGN_MIGRATION_VERSION]
        )

    def tearDown(self) -> None:
        self.connection.close()
        for suffix in ("", "-shm", "-wal"):
            candidate = Path(f"{self.database}{suffix}")
            if candidate.exists():
                candidate.unlink()

    def test_retains_typed_case_input_fingerprint_without_rewriting_evidence(self) -> None:
        result = _campaign_result()
        certificate = {"schemaVersion": "temporal-input.v1", "generatorSha256": "a" * 64, "sha256": "b" * 64}
        result["cases"][0]["inputFingerprint"] = certificate
        self.assertEqual(ingest_campaign_snapshot(self.connection, result)["disposition"], "inserted")
        self.assertEqual(ingest_campaign_snapshot(self.connection, result)["disposition"], "unchanged")
        saved, = self.connection.execute("SELECT result_json FROM campaign_runs").fetchone()
        self.assertEqual(json.loads(saved)["cases"][0]["inputFingerprint"], certificate)

    def test_migration_is_idempotent_and_creates_contract(self) -> None:
        self.assertEqual(migrate_campaign_schema(self.connection), [])
        self.assertEqual(self.connection.execute("PRAGMA foreign_keys").fetchone()[0], 1)
        tables = {
            row[0]
            for row in self.connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        self.assertTrue(
            {
                "campaign_schema_migrations",
                "campaign_runs",
                "campaign_cases",
                "campaign_detections",
                "campaign_metrics",
            }.issubset(tables)
        )
        indexes = {
            row[0]
            for row in self.connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'index'"
            )
        }
        self.assertTrue(
            {
                "idx_campaign_runs_created",
                "idx_campaign_cases_matrix",
                "idx_campaign_detections_outcome",
                "idx_campaign_metrics_scope",
                "idx_campaign_cases_variation",
            }.issubset(indexes)
        )
        columns = {
            row[1] for row in self.connection.execute("PRAGMA table_info(campaign_cases)")
        }
        self.assertTrue(
            {"variation_id", "severity_scale", "duration_scale", "onset_phase"}.issubset(
                columns
            )
        )

    def test_v1_database_upgrades_to_queryable_variation_columns(self) -> None:
        connection = sqlite3.connect(":memory:")
        try:
            connection.executescript(CAMPAIGN_MIGRATION_V1_SQL)
            connection.execute(
                "INSERT INTO campaign_schema_migrations(version, applied_at) VALUES (1, ?)",
                ("2026-07-17T00:00:00.000Z",),
            )
            self.assertEqual(migrate_campaign_schema(connection), [2, 3])
            columns = {row[1] for row in connection.execute("PRAGMA table_info(campaign_cases)")}
            self.assertIn("variation_id", columns)
            self.assertEqual(migrate_campaign_schema(connection), [])
            self.assertEqual(connection.execute("PRAGMA foreign_keys").fetchone()[0], 1)
        finally:
            connection.close()

    def test_failed_migration_rolls_back_ddl_and_restores_foreign_keys(self) -> None:
        connection = sqlite3.connect(":memory:")
        failing_script = """
        CREATE TABLE rolled_back_marker(value INTEGER);
        INSERT INTO table_that_does_not_exist(value) VALUES (1);
        """
        try:
            with patch.object(
                temporal_campaign, "CAMPAIGN_MIGRATIONS", ((99, failing_script),)
            ):
                with self.assertRaises(sqlite3.OperationalError):
                    temporal_campaign.migrate_campaign_schema(connection)
            self.assertIsNone(
                connection.execute(
                    "SELECT name FROM sqlite_master WHERE name = 'rolled_back_marker'"
                ).fetchone()
            )
            self.assertEqual(connection.execute("PRAGMA foreign_keys").fetchone()[0], 1)
        finally:
            connection.close()

    def test_foreign_keys_reject_orphan_cases(self) -> None:
        with self.assertRaises(sqlite3.IntegrityError):
            self.connection.execute(
                """
                INSERT INTO campaign_cases(
                    case_id, campaign_run_id, case_index, seed, profile_id,
                    profile_version, scenario_id, phase, status,
                    synthetic_duration_ms, true_positives, false_positives,
                    true_negatives, false_negatives
                ) VALUES (
                    'orphan', 'missing-run', 0, 1, 'profile', '1.0.0',
                    'scenario', 'cruise', 'completed', 0, 0, 0, 0, 0
                )
                """
            )

    def test_history_keeps_the_longest_consistent_prefix(self) -> None:
        partial, full = _history_snapshots()
        run_id = full["runId"]

        def ingest(result):
            response = ingest_campaign_snapshot(self.connection, result)
            self.assertEqual(response["runId"], run_id)
            return response["disposition"]

        self.assertEqual(ingest(partial), "inserted")
        first_detections = self.connection.execute(
            "SELECT detection_id FROM campaign_detections WHERE case_id = 'case-001' ORDER BY detection_id"
        ).fetchall()
        self.assertEqual(ingest(full), "extended")
        self.assertEqual(first_detections, self.connection.execute(
            "SELECT detection_id FROM campaign_detections WHERE case_id = 'case-001' ORDER BY detection_id"
        ).fetchall())
        changes = self.connection.total_changes
        with patch.object(temporal_campaign, "MAX_CAMPAIGN_HISTORY_PAYLOAD_BYTES", 1):
            self.assertEqual(ingest(partial), "stale")
            self.assertEqual(ingest(full), "unchanged")
        for value in (False, 1):
            divergent = copy.deepcopy(partial)
            divergent["cases"][0]["calibration"][0]["correct"] = value
            with self.assertRaisesRegex(ValueError, "conflict.*case 0"):
                ingest(divergent)
        metric = copy.deepcopy(full)
        metric["metrics"]["calibration"]["abstentionRate"] = 0.25
        with self.assertRaisesRegex(ValueError, "conflict.*equal-length"):
            ingest(metric)
        changed_plan = copy.deepcopy(partial)
        changed_plan["replayManifest"]["cases"][1]["caseId"] = "different-unattempted-case"
        with self.assertRaisesRegex(ValueError, "conflict.*replay plan"):
            ingest(changed_plan)
        self.assertEqual(self.connection.total_changes, changes)
        self.assertEqual(json.loads(self.connection.execute(
            "SELECT result_json FROM campaign_runs").fetchone()[0]), full)

    def test_nested_import_rolls_back_only_its_own_writes(self) -> None:
        partial, full = _history_snapshots()
        ingest_campaign_result(self.connection, partial)
        self.connection.execute("CREATE TEMP TABLE caller_work(note TEXT)")
        self.connection.execute("INSERT INTO caller_work VALUES ('pending')")
        self.connection.execute("""
            CREATE TEMP TRIGGER block_metric BEFORE INSERT ON campaign_metrics
            BEGIN SELECT RAISE(ABORT, 'simulated metric failure'); END
        """)
        with self.assertRaisesRegex(sqlite3.IntegrityError, "simulated metric failure"):
            ingest_campaign_result(self.connection, full)
        self.assertTrue(self.connection.in_transaction)
        self.assertEqual(self.connection.execute("SELECT note FROM caller_work").fetchone()[0], "pending")
        self.assertEqual(self.connection.execute("SELECT count(*) FROM campaign_cases").fetchone()[0], 1)
        self.assertEqual(json.loads(self.connection.execute(
            "SELECT result_json FROM campaign_runs").fetchone()[0]), partial)
        self.connection.execute("DROP TRIGGER block_metric")
        with patch.object(temporal_campaign, "MAX_CAMPAIGN_HISTORY_PAYLOAD_BYTES", 1):
            with self.assertRaisesRegex(ValueError, "payload limit"):
                ingest_campaign_result(self.connection, full)
        self.assertEqual(ingest_campaign_snapshot(self.connection, full)["disposition"], "extended")
        self.connection.rollback()
        self.assertEqual(self.connection.execute("SELECT count(*) FROM caller_work").fetchone()[0], 0)
        self.assertEqual(self.connection.execute("SELECT count(*) FROM campaign_cases").fetchone()[0], 1)
        self.assertEqual(ingest_campaign_snapshot(self.connection, full)["disposition"], "extended")
        self.assertTrue(campaign_integrity_check(self.connection)["ok"])

    def test_standalone_import_and_migrations_in_autocommit_modes(self) -> None:
        modes = [{"isolation_level": None}]
        if hasattr(sqlite3, "LEGACY_TRANSACTION_CONTROL"):
            modes.append({"autocommit": True})
        for mode in modes:
            with self.subTest(mode=mode):
                connection = sqlite3.connect(":memory:", **mode)
                try:
                    connection.execute("PRAGMA foreign_keys = ON")
                    self.assertEqual(migrate_campaign_schema(connection), [1, 2, 3])
                    for result in _history_snapshots():
                        ingest_campaign_result(connection, result)
                    self.assertEqual(connection.execute("SELECT count(*) FROM campaign_cases").fetchone()[0], 2)
                    self.assertFalse(connection.in_transaction)
                    self.assertEqual(connection.execute("PRAGMA foreign_keys").fetchone()[0], 1)
                finally:
                    connection.close()

    def test_first_use_migrations_and_distinct_prefixes_converge(self) -> None:
        partial, full = _history_snapshots()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.db"
            barrier = Barrier(2)

            def first_use(result):
                connection = connect_campaign_database(path)
                try:
                    barrier.wait(timeout=10)
                    versions = migrate_campaign_schema(connection)
                    ingest_campaign_result(connection, result)
                    return versions
                finally:
                    connection.close()

            with ThreadPoolExecutor(max_workers=2) as pool:
                versions = list(pool.map(first_use, [partial, full]))
            self.assertEqual(sorted([*versions[0], *versions[1]]), [1, 2, 3])
            connection = connect_campaign_database(path)
            try:
                stored = json.loads(connection.execute("SELECT result_json FROM campaign_runs").fetchone()[0])
                self.assertEqual(stored, full)
                self.assertEqual(connection.execute("SELECT count(*) FROM campaign_cases").fetchone()[0], 2)
                self.assertTrue(campaign_integrity_check(connection)["ok"])
            finally:
                connection.close()

    def test_competing_runs_share_the_same_serialized_history_quota(self) -> None:
        first = _campaign_result()
        other = copy.deepcopy(first)
        other["campaignId"] += "-other"
        _seal_campaign_result(other)
        # Either report fits by itself; retaining both would exceed the history quota.
        cap = max(len(temporal_campaign._json(item).encode("utf-8")) for item in (first, other))
        barrier = Barrier(2)

        def import_one(item):
            connection = connect_campaign_database(self.database)
            try:
                barrier.wait(timeout=10)
                return ingest_campaign_snapshot(connection, item)["disposition"]
            except ValueError as error:
                self.assertIn("history payload limit", str(error))
                return "over-capacity"
            finally:
                connection.close()

        with patch.object(temporal_campaign, "MAX_CAMPAIGN_HISTORY_PAYLOAD_BYTES", cap):
            with ThreadPoolExecutor(max_workers=2) as pool:
                self.assertCountEqual(pool.map(import_one, (first, other)), ["inserted", "over-capacity"])
        self.assertEqual(self.connection.execute("SELECT count(*) FROM campaign_runs").fetchone()[0], 1)
        self.assertTrue(campaign_integrity_check(self.connection)["ok"])

    def test_summary_reads_one_snapshot_while_an_extension_commits(self) -> None:
        partial, full = _history_snapshots()
        self.assertEqual(self.connection.execute("PRAGMA journal_mode=WAL").fetchone()[0], "wal")
        ingest_campaign_result(self.connection, partial)
        expected = campaign_report(self.connection)
        writer = connect_campaign_database(self.database)
        dispositions = []

        def extend_after_parent(query):
            if "FROM campaign_cases WHERE campaign_run_id" in query and not dispositions:
                dispositions.append(ingest_campaign_snapshot(writer, full)["disposition"])

        self.connection.set_trace_callback(extend_after_parent)
        try:
            self.assertEqual(campaign_report(self.connection), expected)
        finally:
            self.connection.set_trace_callback(None)
            writer.close()
        self.assertEqual(dispositions, ["extended"])
        self.assertEqual(campaign_report(self.connection)["run"]["attempted_cases"], 2)

    def test_ingestion_is_idempotent_and_preserves_evidence(self) -> None:
        result = _campaign_result()
        self.assertEqual(ingest_campaign_result(self.connection, result), result["runId"])
        ingest_campaign_result(self.connection, result)

        self.assertEqual(
            self.connection.execute("SELECT COUNT(*) FROM campaign_runs").fetchone()[0],
            1,
        )
        self.assertEqual(
            self.connection.execute("SELECT COUNT(*) FROM campaign_cases").fetchone()[0],
            1,
        )
        self.assertEqual(
            self.connection.execute(
                "SELECT COUNT(*) FROM campaign_detections"
            ).fetchone()[0],
            3,
        )
        outcomes = {
            row[0]: row[1]
            for row in self.connection.execute(
                "SELECT outcome, COUNT(*) FROM campaign_detections GROUP BY outcome"
            )
        }
        self.assertEqual(outcomes, {"matched": 1, "missing": 1, "unexpected": 1})
        self.assertGreaterEqual(
            self.connection.execute("SELECT COUNT(*) FROM campaign_metrics").fetchone()[0],
            30,
        )
        variation = self.connection.execute(
            """
            SELECT variation_id, severity_scale, duration_scale, onset_phase
            FROM campaign_cases WHERE case_id = 'case-001'
            """
        ).fetchone()
        self.assertEqual(
            tuple(variation), ("high-long-descent", 1.35, 1.25, "descent")
        )

    def test_case_identity_is_scoped_to_each_campaign_run(self) -> None:
        first = _campaign_result()
        second = copy.deepcopy(first)
        second["campaignId"] = "temporal-evaluation-copy"
        second["createdAt"] = "2026-07-17T00:01:00.000Z"
        _seal_campaign_result(second)

        ingest_campaign_result(self.connection, first)
        ingest_campaign_result(self.connection, second)

        self.assertEqual(
            self.connection.execute("SELECT COUNT(*) FROM campaign_runs").fetchone()[0],
            2,
        )
        self.assertEqual(
            self.connection.execute("SELECT COUNT(*) FROM campaign_cases").fetchone()[0],
            2,
        )
        self.assertEqual(
            self.connection.execute(
                "SELECT COUNT(*) FROM campaign_cases WHERE case_id = 'case-001'"
            ).fetchone()[0],
            2,
        )
        self.assertEqual(
            self.connection.execute(
                "SELECT COUNT(*) FROM campaign_detections WHERE case_id = 'case-001'"
            ).fetchone()[0],
            6,
        )
        self.assertEqual(
            campaign_report(self.connection)["run"]["campaign_run_id"],
            second["runId"],
        )

    def test_integrity_and_report_summarize_latest_run(self) -> None:
        result = _campaign_result()
        ingest_campaign_result(self.connection, result)
        self.assertEqual(
            campaign_integrity_check(self.connection),
            {"ok": True, "integrity": ["ok"], "foreignKeyViolations": []},
        )

        report = campaign_report(self.connection)
        self.assertEqual(report["run"]["campaign_run_id"], result["runId"])
        self.assertNotIn("result_json", report["run"])
        self.assertFalse(report["evidencePolicy"]["storedResultJsonIncluded"])
        self.assertEqual(
            report["variations"],
            [
                {
                    "variation_id": "high-long-descent",
                    "severity_scale": 1.35,
                    "duration_scale": 1.25,
                    "onset_phase": "descent",
                    "case_count": 1,
                }
            ],
        )
        self.assertEqual(report["cases"], {"completed": 1})
        self.assertEqual(
            report["detections"], {"matched": 1, "missing": 1, "unexpected": 1}
        )
        self.assertEqual(report["metrics"]["f1"], 0.5)
        with self.assertRaises(KeyError):
            campaign_report(self.connection, "unknown-run")

    def test_validation_rejects_malformed_contract_without_partial_write(self) -> None:
        result = _campaign_result()
        invalid = copy.deepcopy(result)
        invalid["schemaVersion"] = "campaign.v0"
        with self.assertRaisesRegex(ValueError, "campaign.v1"):
            validate_campaign_result(invalid)
        with self.assertRaises(ValueError):
            ingest_campaign_result(self.connection, invalid)
        self.assertEqual(
            self.connection.execute("SELECT COUNT(*) FROM campaign_runs").fetchone()[0],
            0,
        )

        forged_digest = _campaign_result()
        forged_digest["replayManifest"]["specSha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "does not match"):
            validate_campaign_result(forged_digest)

        forged_summary = _campaign_result()
        forged_summary["summary"]["completedCases"] = 0
        with self.assertRaisesRegex(ValueError, "summary"):
            validate_campaign_result(forged_summary)

        nonfinite = _campaign_result()
        nonfinite["metrics"]["episodes"]["f1"] = float("nan")
        with self.assertRaisesRegex(ValueError, "finite JSON"):
            validate_campaign_result(nonfinite)

        forged_partition = _campaign_result()
        forged_partition["cases"][0]["unexpectedDetections"] = []
        with self.assertRaisesRegex(ValueError, "partitions"):
            validate_campaign_result(forged_partition)

    def test_validation_bounds_case_count_and_payload_size(self) -> None:
        excessive_cases = _campaign_result()
        excessive_cases["cases"] = [
            {**excessive_cases["cases"][0], "caseId": f"case-{index:03d}"}
            for index in range(MAX_CAMPAIGN_CASES + 1)
        ]
        with self.assertRaisesRegex(ValueError, "cases must not exceed"):
            validate_campaign_result(excessive_cases)

        excessive_payload = _campaign_result()
        excessive_payload["spec"]["note"] = "x" * MAX_CAMPAIGN_RESULT_BYTES
        with self.assertRaisesRegex(ValueError, "byte limit"):
            validate_campaign_result(excessive_payload)


class CampaignWireTests(unittest.TestCase):
    """TC-TDB-008 exercises bytes captured by the real TypeScript campaign worker."""

    def setUp(self) -> None:
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.fixture = (
            Path(__file__).parent / "fixtures" / "wire-checkpoint.json"
        ).read_text(encoding="utf-8")

    def ingest(self, raw: str, database: str = "history.db") -> subprocess.CompletedProcess[str]:
        report = self.root / "import.json"
        report.write_text(raw, encoding="utf-8")
        return subprocess.run(
            [sys.executable, "-B", temporal_campaign.__file__, "--database",
             str(self.root / database), "ingest", str(report)],
            capture_output=True, text=True, check=False,
        )

    def stored(self, database: str = "history.db") -> list[str]:
        connection = sqlite3.connect(self.root / database)
        try:
            return [row[0] for row in connection.execute("SELECT result_json FROM campaign_runs")]
        finally:
            connection.close()

    def test_producer_checkpoint_round_trip_and_equivalent_wire_notation(self) -> None:
        inserted = self.ingest(self.fixture)
        self.assertEqual(inserted.returncode, 0, inserted.stderr)
        self.assertEqual(json.loads(inserted.stdout)["disposition"], "inserted")
        stored, = self.stored()
        self.assertEqual(json.loads(stored), json.loads(self.fixture))
        metadata = json.loads(stored)["spec"]["metadata"]
        self.assertEqual(metadata["names"]["\ud800"], "\udfff")
        self.assertEqual(metadata["large"], 1000000000000000100)
        with closing(sqlite3.connect(self.root / "history.db")) as connection:
            self.assertEqual(
                connection.execute(
                    "SELECT synthetic_duration_ms, typeof(synthetic_duration_ms) FROM campaign_cases"
                ).fetchone(),
                (1e20, "real"),
            )
        equivalent = self.fixture.replace('"micro": 0.000001', '"micro": 1.000e-6')
        equivalent = equivalent.replace("41701,", "41701.00000000,")
        equivalent = equivalent.replace('"caseIndex": 0,', '"caseIndex": 0.0,')
        self.assertNotEqual(equivalent, self.fixture)
        replay = self.ingest(equivalent)
        self.assertEqual(replay.returncode, 0, replay.stderr)
        self.assertEqual(json.loads(replay.stdout)["disposition"], "unchanged")
        self.assertEqual(self.stored(), [stored])
        self.assertEqual(self.ingest(equivalent, "old-spelling.db").returncode, 0)
        old_spelling = self.stored("old-spelling.db")
        self.assertEqual(
            json.loads(self.ingest(self.fixture, "old-spelling.db").stdout)["disposition"],
            "unchanged",
        )
        self.assertEqual(self.stored("old-spelling.db"), old_spelling)

    def test_aliases_and_tampering_fail_before_storing_or_replacing_evidence(self) -> None:
        self.assertEqual(self.ingest(self.fixture).returncode, 0)
        before = self.stored()
        forged = json.loads(self.fixture)
        del forged["spec"]["metadata"]["names"]["\ud800"]
        del forged["checkpoint"]
        _seal_campaign_result(forged)  # The former Python-only digest and its matching run ID.
        variants = [
            (self.fixture.replace("1000000000000000100", "1000000000000000128"), "precision"),
            (self.fixture.replace("1000000000000000100", "1000000000000000128.0"), "precision"),
            (self.fixture.replace("0.000001,", "0.0000010000000000000000001,"), "precision"),
            (self.fixture.replace("0.000001,", "1e-1000,"), "precision"),
            (self.fixture.replace("1e+21", "1e+400"), "nonfinite"),
            (self.fixture.replace('"micro":', '"micro":0,"micro":'), "duplicate"),
            (json.dumps(forged), "specSha256"),
            (self.fixture.replace("Unsupported temporal campaign profile", "Altered case evidence"), "checkpoint"),
            (self.fixture.replace('"campaign-checkpoint.v1"', '"campaign-checkpoint.v0"'), "checkpoint"),
        ]
        for raw, diagnostic in variants:
            with self.subTest(diagnostic=diagnostic, sample=raw[:20]):
                self.assertNotEqual(raw, self.fixture)
                for database, expected in (("empty.db", []), ("history.db", before)):
                    process = self.ingest(raw, database)
                    self.assertNotEqual(process.returncode, 0)
                    self.assertIn(diagnostic, process.stderr)
                    self.assertEqual(self.stored(database), expected)

    def test_normalized_text_rejection_preserves_otherwise_valid_history(self) -> None:
        legacy = _campaign_result()
        raw = json.dumps(legacy)
        self.assertEqual(self.ingest(raw).returncode, 0)
        before = self.stored()
        # Use a different run so the new value reaches normalized SQLite TEXT binding.
        legacy["campaignId"] += "-surrogate"
        _seal_campaign_result(legacy)
        rule = legacy["cases"][0]["detections"][0]["ruleId"]
        altered = json.dumps(legacy).replace(json.dumps(rule), json.dumps("rule-\udfff"))
        failed = self.ingest(altered)
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("normalized SQLite text", failed.stderr)
        self.assertNotIn("Traceback", failed.stderr)
        self.assertEqual(self.stored(), before)


if __name__ == "__main__":
    unittest.main()
