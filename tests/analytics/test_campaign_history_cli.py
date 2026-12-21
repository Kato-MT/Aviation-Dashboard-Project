"""Exercise campaign history commands against a temporary on-disk database."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from test_temporal_campaign import _campaign_result, _seal_campaign_result
from tools.analytics.temporal_campaign import (
    connect_campaign_database,
    ingest_campaign_result,
    migrate_campaign_schema,
)


class CampaignHistoryCliTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.database = Path(folder.name) / "campaign.db"
        self.connection = connect_campaign_database(self.database)
        self.addCleanup(self.connection.close)
        migrate_campaign_schema(self.connection)

    def cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "tools/analytics/temporal_campaign.py",
             "--database", str(self.database), *args],
            capture_output=True, text=True, timeout=15,
        )

    def test_integrity_exit_code_reflects_orphaned_evidence(self) -> None:
        ingest_campaign_result(self.connection, _campaign_result())
        clean = self.cli("integrity")
        self.assertEqual(clean.returncode, 0, clean.stderr)
        self.assertTrue(json.loads(clean.stdout)["ok"])

        # Simulate a database modified by a writer without foreign key checks.
        self.connection.execute("PRAGMA foreign_keys = OFF")
        with self.connection:
            self.connection.execute("DELETE FROM campaign_cases")
        broken = self.cli("integrity")
        report = json.loads(broken.stdout)
        self.assertFalse(report["ok"])
        self.assertEqual(report["foreignKeyViolations"][0]["table"], "campaign_detections")
        self.assertEqual(broken.returncode, 1)

    def store_run(self, campaign_id: str, created_at: str) -> str:
        result = _campaign_result()
        result.update(campaignId=campaign_id, createdAt=created_at)
        return ingest_campaign_result(self.connection, _seal_campaign_result(result))

    def list_runs(self, *args: str) -> list[dict]:
        result = self.cli("list-runs", *args)
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)["runs"]

    def test_recent_runs_are_bounded_and_exclude_stored_payloads(self) -> None:
        self.assertEqual(self.list_runs(), [])
        recent = self.store_run("latest", "2026-07-17T00:01:00.000Z")
        self.store_run("older", "2026-07-17T00:00:00.000Z")
        self.assertEqual(self.list_runs("--limit", "1"), [{
            "campaign_run_id": recent,
            "campaign_id": "latest",
            "created_at": "2026-07-17T00:01:00.000Z",
            "status": "completed",
            "planned_cases": 1,
            "completed_cases": 1,
            "failed_cases": 0,
            "remaining_cases": 0,
        }])
        for limit in ("-1", "0", "101"):
            with self.subTest(limit=limit):
                invalid = self.cli("list-runs", "--limit", limit)
                self.assertEqual(invalid.returncode, 2)
                self.assertIn("between 1 and 100", invalid.stderr)
                self.assertEqual(invalid.stdout, "")

    def test_campaign_filter_is_exact_and_precedes_the_limit(self) -> None:
        name = "pilot's 100%_run"
        older = self.store_run(name, "2026-07-17T00:00:00.000Z")
        self.store_run("pilot's 100Xrun", "2026-07-17T01:00:00.000Z")
        rows = self.list_runs("--campaign-id", name, "--limit", "1")
        self.assertEqual([row["campaign_run_id"] for row in rows], [older])
        self.assertEqual(self.list_runs("--campaign-id", "pilot"), [])

    def test_find_cancelled_work_even_after_a_successful_rerun(self) -> None:
        partial = _campaign_result()
        partial["status"] = "cancelled"
        partial["spec"]["seeds"].append(18)
        replay = partial["replayManifest"]["cases"]
        replay.append({**replay[0], "caseIndex": 1, "caseId": "case-002", "seed": 18})
        partial["summary"].update(plannedCases=2, remainingCases=1)
        partial["metrics"]["scenarioCoverage"][0]["plannedCases"] = 2
        run_id = ingest_campaign_result(self.connection, _seal_campaign_result(partial))
        self.store_run(partial["campaignId"], "2026-07-17T01:00:00.000Z")
        rows = self.list_runs("--status", "cancelled", "--campaign-id", partial["campaignId"])
        self.assertEqual([row["campaign_run_id"] for row in rows], [run_id])
        self.assertEqual(rows[0]["remaining_cases"], 1)
        self.assertEqual(self.list_runs("--status", "completed-with-errors"), [])
        self.assertEqual(self.cli("list-runs", "--status", "typo").returncode, 2)

    def test_tied_run_dates_have_stable_report_selection_after_reimport(self) -> None:
        source = self.database.with_suffix(".json")
        ids = {}
        for name in ("alpha", "bravo", "alpha"):
            result = _campaign_result()
            result["campaignId"] = name
            source.write_text(json.dumps(_seal_campaign_result(result)), encoding="utf-8")
            imported = self.cli("ingest", str(source))
            self.assertEqual(imported.returncode, 0, imported.stderr)
            ids[name] = json.loads(imported.stdout)["runId"]

        rows = self.list_runs()
        self.assertEqual([r["campaign_run_id"] for r in rows], [ids["bravo"], ids["alpha"]])
        latest = self.cli("report")
        self.assertEqual(latest.returncode, 0, latest.stderr)
        self.assertEqual(json.loads(latest.stdout)["run"]["campaign_run_id"], ids["bravo"])
        selected = self.cli("report", "--run-id", rows[1]["campaign_run_id"])
        self.assertEqual(selected.returncode, 0, selected.stderr)
        report = json.loads(selected.stdout)
        self.assertEqual(report["run"]["campaign_id"], "alpha")
        self.assertEqual(report["detections"], {"matched": 1, "missing": 1, "unexpected": 1})

    def test_oversized_replacement_rolls_back_to_the_previous_snapshot(self) -> None:
        result = _campaign_result()
        run_id = ingest_campaign_result(self.connection, result)
        before = self.cli("report", "--run-id", run_id)
        self.assertEqual(before.returncode, 0, before.stderr)
        # Permit the existing database but no extra pages for this replacement.
        page_count = self.connection.execute("PRAGMA page_count").fetchone()[0]
        page_size = self.connection.execute("PRAGMA page_size").fetchone()[0]
        result["note"] = "x" * (page_size * 8)
        with patch("tools.analytics.temporal_campaign.MAX_CAMPAIGN_DATABASE_BYTES",
                   page_count * page_size):
            with self.assertRaisesRegex(ValueError, "ingestion was rolled back"):
                ingest_campaign_result(self.connection, result)

        stored = self.connection.execute(
            "SELECT result_json FROM campaign_runs WHERE campaign_run_id = ?", (run_id,)
        ).fetchone()
        self.assertEqual(json.loads(stored[0]), _campaign_result())
        after = self.cli("report", "--run-id", run_id)
        self.assertEqual(after.returncode, 0, after.stderr)
        self.assertEqual(json.loads(after.stdout), json.loads(before.stdout))
