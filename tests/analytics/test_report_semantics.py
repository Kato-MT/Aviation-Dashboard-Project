"""Exercise the published history queries through synthetic report imports."""

import unittest
from pathlib import Path

from tools.analytics.analytics import (
    connect_database,
    import_model_evaluation,
    ingest_verification_report,
    migrate,
    run_analytical_queries,
)


class HistoryReportTests(unittest.TestCase):
    def setUp(self) -> None:
        self.db = connect_database(Path(":memory:"))
        self.addCleanup(self.db.close)
        migrate(self.db)

    def test_tc_db_009_only_boolean_gate_results_can_replace_model_history(self) -> None:
        document = {
            "modelVersion": "synthetic-v1",
            "generatedAt": "2026-07-17T00:00:00Z",
            "evaluation": {
                "metrics": {"precision": 0.8, "recall": 0.8, "f1": 0.8, "falsePositiveRate": 0.1},
            },
        }

        def gate_history() -> list[int]:
            rows = run_analytical_queries(self.db)["model_quality_trend"]
            return [row["quality_gate_passed"] for row in rows]

        for optional in ({}, {"qualityGate": {}}):
            import_model_evaluation(self.db, {**document, **optional})
            self.assertEqual(gate_history(), [0])
        with self.assertRaisesRegex(ValueError, "qualityGate must be an object"):
            import_model_evaluation(self.db, {**document, "qualityGate": "false"})

        for passed in (False, True):
            import_model_evaluation(self.db, {**document, "qualityGate": {"passed": passed}})
            self.assertEqual(gate_history(), [int(passed)])
            for invalid in ("false", "true", 0, 1, None, [], {}):
                with self.subTest(passed=passed, invalid=invalid):
                    with self.assertRaisesRegex(ValueError, r"qualityGate\.passed must be a boolean"):
                        import_model_evaluation(
                            self.db, {**document, "qualityGate": {"passed": invalid}}
                        )
                    self.assertEqual(gate_history(), [int(passed)])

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

    def test_latest_failure_uses_event_time_and_includes_blocked_runs(self) -> None:
        for day, status in ((3, "passed"), (2, "blocked"), (1, "failed"), (4, "pending")):
            ingest_verification_report(self.db, {
                "runId": f"run-{day}",
                "createdAt": f"2026-01-0{day}T12:00:00Z",
                "requirementResults": [
                    {"requirementId": "REQ-A", "status": status},
                    {"requirementId": "REQ-B", "status": "pass"},
                ],
            })

        failures = run_analytical_queries(self.db)["failed_requirements"]
        self.assertEqual(failures, [{
            "requirement_id": "REQ-A", "failures": 2, "latest_failure": "2026-01-02T12:00:00Z",
        }])

    def test_fault_replay_preserves_per_scenario_denominators(self) -> None:
        report = {
            "runId": "original",
            "injectedFaults": [
                {"faultId": "a", "scenarioId": "lag", "detected": True},
                {"faultId": "b", "scenarioId": "lag", "detected": False},
                {"faultId": "c", "scenarioId": "drift", "detected": False},
            ],
        }
        ingest_verification_report(self.db, report)
        ingest_verification_report(self.db, report)
        ingest_verification_report(self.db, {
            "runId": "repeat",
            "injectedFaults": [{"faultId": "a", "scenarioId": "lag", "detected": True}],
        })

        coverage = run_analytical_queries(self.db)["injected_fault_coverage"]
        self.assertEqual(coverage, [
            {"scenario_id": "drift", "injections": 1, "detected": 0, "detection_rate": 0.0},
            {"scenario_id": "lag", "injections": 3, "detected": 2, "detection_rate": 0.666667},
        ])

    def test_profile_comparisons_do_not_pool_different_versions(self) -> None:
        for index, (version, status, count) in enumerate((
            ("1.0", "nominal", 0), ("1.0", "failure", 3), ("2.0", "blocked", 7),
        )):
            ingest_verification_report(self.db, {
                "runId": f"profile-{index}",
                "profile": {"id": "synthetic", "version": version},
                "status": status,
                "recordCounts": {"quarantined": count},
            })

        rows = run_analytical_queries(self.db)["profile_comparison"]
        self.assertEqual([
            (r["profile_version"], r["runs"], r["passing_runs"], r["average_quarantined_records"])
            for r in rows
        ], [("1.0", 2, 1, 1.5), ("2.0", 1, 0, 7.0)])

    def test_benchmark_scaling_groups_sizes_but_slowest_runs_keep_individual_timings(self) -> None:
        from tools.analytics.analytics import import_benchmarks

        cases = [("engine", 100, 2), ("engine", 100, 4), ("engine", 500, 20), ("parser", 100, 1)]
        import_benchmarks(self.db, {"results": [
            {"name": name, "sampleCount": size, "durationMs": duration,
             "throughputPerSecond": 1000 * size / duration}
            for name, size, duration in cases
        ]})

        report = run_analytical_queries(self.db)
        self.assertEqual([
            (row["benchmark_name"], row["sample_count"], row["measurements"],
             row["average_duration_ms"], row["average_throughput_per_second"])
            for row in report["benchmark_scaling"]
        ], [
            ("engine", 100, 2, 3, 37500),
            ("engine", 500, 1, 20, 25000),
            ("parser", 100, 1, 1, 100000),
        ])
        self.assertEqual([r["duration_ms"] for r in report["slowest_benchmarks"]], [20, 4, 2, 1])
