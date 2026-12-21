"""Exercise the verification history CLI with isolated local evidence."""

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools.analytics import analytics


class HistoryReportTests(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.database = self.root / "history.db"
        self.queries = self.root / "queries.sql"
        shutil.copyfile(analytics.DEFAULT_QUERIES, self.queries)
        self.migrations = self.root / "migrations"
        shutil.copytree(analytics.DEFAULT_MIGRATIONS, self.migrations)

    def cli(self, *args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [
                sys.executable, str(Path(analytics.__file__)),
                "--database", str(self.database), "--queries", str(self.queries),
                "--migrations", str(self.migrations), *args,
            ],
            capture_output=True, text=True, timeout=15,
        )

    def test_report_cannot_overwrite_its_inputs(self) -> None:
        setup = self.cli("migrate")
        self.assertEqual(setup.returncode, 0, setup.stderr)
        for path in (self.database, self.queries, *self.migrations.glob("*.sql")):
            with self.subTest(path=path.name):
                before = path.read_bytes()
                result = self.cli("report", "--output", str(path))
                self.assertEqual(result.returncode, 1)
                self.assertIn("report output", result.stderr)
                self.assertEqual(path.read_bytes(), before)

    def test_database_sidecars_are_reserved_even_when_absent(self) -> None:
        for suffix in ("-wal", "-shm", "-journal"):
            with self.subTest(suffix=suffix):
                target = str(self.database) + suffix
                result = self.cli("report", "--output", target)
                self.assertEqual(result.returncode, 1)
                self.assertIn("report output", result.stderr)
                self.assertFalse(Path(target).exists())
        self.assertFalse(self.database.exists())

    def test_failed_replacement_retains_previous_report_and_removes_partial_file(self) -> None:
        target = self.root / "reports" / "history.json"
        args = ("report", "--format", "json", "--output", str(target))
        first = self.cli(*args)
        self.assertEqual(first.returncode, 0, first.stderr)
        previous = target.read_bytes()
        self.assertIn("recurring_faults", json.loads(previous))
        with patch.object(Path, "replace", side_effect=PermissionError("destination busy")):
            with self.assertRaisesRegex(PermissionError, "destination busy"):
                analytics._write_report(target, "next version")
        self.assertEqual(target.read_bytes(), previous)
        self.assertEqual(list(target.parent.iterdir()), [target])
        analytics._write_report(target, "next version")
        self.assertEqual(target.read_text(encoding="utf-8").strip(), "next version")

    def test_markdown_preserves_multiline_fields_as_literal_table_cells(self) -> None:
        value = "alpha\\|bravo\r\n<x> & [link](example)\rend"
        report = analytics.markdown_report({"sample": [{"run|id": value, "count": 0}]})
        rows = [line for line in report.splitlines() if line.startswith("|")]
        self.assertEqual(rows, [
            r"| run\|id | count |",
            "| --- | --- |",
            r"| alpha\\\|bravo &lt;x&gt; &amp; \[link\](example) end | 0 |",
        ])

    def test_invalid_query_catalog_cannot_silently_drop_a_report_section(self) -> None:
        catalog = self.queries.read_text(encoding="utf-8")
        for extra, reason in (
            ("-- name: recurring_faults\nSELECT 1;", "Duplicate analytical query name"),
            ("-- name:    \nSELECT 1;", "name cannot be blank"),
            ("-- name: unfinished\n", "Missing SQL"),
        ):
            with self.subTest(reason=reason):
                self.queries.write_text(catalog + "\n" + extra, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, reason):
                    analytics.load_named_queries(self.queries)

    def test_list_queries_reads_the_configured_catalog_without_creating_history(self) -> None:
        with self.queries.open("a", encoding="utf-8") as catalog:
            catalog.write("\n-- name: custom_summary\nSELECT 1 AS total;\n")
        result = self.cli("list-queries")
        self.assertEqual(result.returncode, 0, result.stderr)
        names = json.loads(result.stdout)["queries"]
        self.assertEqual(names, [*analytics.load_named_queries(), "custom_summary"])
        self.assertFalse(self.database.exists())

    def test_report_executes_only_requested_sections_once_in_argument_order(self) -> None:
        with self.queries.open("a", encoding="utf-8") as catalog:
            catalog.write("\n-- name: unavailable\nSELECT * FROM absent_table;\n")
        imported = self.cli("import-benchmarks", "benchmark/latest.json")
        self.assertEqual(imported.returncode, 0, imported.stderr)
        args = ("report", "--query", "benchmark_scaling", "--query", "recurring_faults",
                "--query", "benchmark_scaling")
        result = self.cli(*args, "--format", "json")
        self.assertEqual(result.returncode, 0, result.stderr)
        sections = json.loads(result.stdout)
        self.assertEqual(list(sections), ["benchmark_scaling", "recurring_faults"])
        self.assertTrue(sections["benchmark_scaling"])
        self.assertEqual(sections["recurring_faults"], [])

        rendered = self.cli(*args)
        self.assertEqual(rendered.returncode, 0, rendered.stderr)
        self.assertEqual(rendered.stdout.count("## "), 2)
        self.assertLess(rendered.stdout.index("Benchmark Scaling"), rendered.stdout.index("Recurring Faults"))

    def test_unknown_section_does_not_create_history_or_replace_output(self) -> None:
        output = self.root / "saved.json"
        output.write_text("previous", encoding="utf-8")
        result = self.cli("report", "--query", "recurring_faults", "--query", "typo",
                          "--output", str(output))
        self.assertEqual(result.returncode, 1)
        self.assertIn("typo", result.stderr)
        self.assertIn("list-queries", result.stderr)
        self.assertFalse(self.database.exists())
        self.assertEqual(output.read_text(encoding="utf-8"), "previous")
