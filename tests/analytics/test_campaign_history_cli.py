"""Exercise campaign history commands against a temporary on-disk database."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_temporal_campaign import _campaign_result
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
