"""Small synthetic counterexamples for the temporal integration pipeline."""

import unittest

from tools.ml import train_temporal_integration_model as integration


class IntegrationEvidenceTests(unittest.TestCase):
    def test_invalid_corpus_rows_cannot_hide_behind_a_valid_first_row(self) -> None:
        valid = {"label": "nominal", "features": [1.0, 2.0]}
        for row, reason in (
            ({"label": "unsupported"}, "Unsupported corpus label"),
            ({"features": [1.0]}, "dimensions"),
            ({"features": [1.0, 2.0, 3.0]}, "dimensions"),
            ({"features": [float("nan"), 0]}, "finite"),
            ({"features": [0, float("inf")]}, "finite"),
            ({"features": [0, "2.0"]}, "finite"),
        ):
            with self.subTest(row=row):
                corpus = {
                    "projection": {"featureNames": ["mean", "slope"]},
                    "splits": {"training": {"examples": [valid, {**valid, **row}]}},
                }
                with self.assertRaisesRegex(ValueError, reason):
                    integration.train_temporal_integration_model(corpus)

    def test_prototypes_pool_only_matching_label_lifecycle_and_phase(self) -> None:
        examples = [
            {"label": label, "lifecycle": "active", "endPhase": "cruise"}
            for label in integration.LABELS
        ]
        rows = [[0.0, 2.0] for _ in examples]
        for lifecycle, phase, row in (
            ("recovery", "cruise", [8.0, 6.0]),
            ("active", "cruise", [4.0, 6.0]),
            ("active", "climb", [3.0, 7.0]),
        ):
            examples.append({"label": "sensor-lag", "lifecycle": lifecycle, "endPhase": phase})
            rows.append(row)

        prototypes, ids = integration._fit_class_prototypes(examples, rows)
        self.assertEqual(ids["sensor-lag"], ["active:climb", "active:cruise", "recovery:cruise"])
        self.assertEqual(prototypes["sensor-lag"], [[3, 7], [2, 4], [8, 6]])
        self.assertEqual(prototypes["nominal"], [[0, 2]])
        self.assertEqual(
            integration._fit_class_prototypes(examples[::-1], rows[::-1]), (prototypes, ids)
        )
