"""Exercise the published history queries through synthetic report imports."""

import unittest
from pathlib import Path

from tools.analytics.analytics import (
    connect_database,
    ingest_verification_report,
    migrate,
    run_analytical_queries,
)


class HistoryReportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.db = connect_database(Path(":memory:"))
        self.addCleanup(self.db.close)
        migrate(self.db)

    def test_recurrence_prioritizes_distinct_runs_over_bursts(self) -> None:
        for run_id, rules in (("first", ["lag", "lag", "lag", "drift"]), ("second", ["drift"])):
            ingest_verification_report(self.db, {
                "runId": run_id,
                "findings": [{"ruleId": rule, "severity": "warning"} for rule in rules],
            })

        report = run_analytical_queries(self.db)
        self.assertEqual(report["recurring_faults"], [
            {"rule_id": "drift", "occurrences": 2, "affected_runs": 2},
            {"rule_id": "lag", "occurrences": 3, "affected_runs": 1},
        ])
        self.assertEqual(report["severity_distribution"], [
            {"severity": "warning", "findings": 5, "affected_runs": 2},
        ])

    def test_comparison_counts_exclude_persisting_findings(self) -> None:
        changes = [
            ("lag", "persisting"), ("lag", "resolved"),
            ("drift", "new"), ("lag", "new"), ("drift", "new"),
        ]
        ingest_verification_report(self.db, {
            "runId": "comparison",
            "comparison": {"findings": [
                {"ruleId": rule, "classification": state} for rule, state in changes
            ]},
        })

        report = run_analytical_queries(self.db)
        self.assertEqual(report["newly_introduced_regressions"], [
            {"rule_id": "drift", "newly_introduced": 2},
            {"rule_id": "lag", "newly_introduced": 1},
        ])
        self.assertEqual(report["resolved_findings"], [{"rule_id": "lag", "resolved": 1}])
