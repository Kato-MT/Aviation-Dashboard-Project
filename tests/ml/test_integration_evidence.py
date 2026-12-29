"""Small synthetic counterexamples for the temporal integration pipeline."""

import unittest
from unittest.mock import patch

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

    def test_tc_tml_022_rejects_boolean_features_in_every_split_before_fitting(self) -> None:
        splits = ("training", "calibration", "heldOut")
        valid = {"label": "nominal", "features": [0, 1.0]}
        for split in splits:
            for flag in (False, True):
                with self.subTest(split=split, flag=flag):
                    rows = {name: {"examples": [valid]} for name in splits}
                    rows[split]["examples"].append({"label": "nominal", "features": [0, flag]})
                    corpus = {"projection": {"featureNames": ["mean", "slope"]}, "splits": rows}
                    with patch.object(integration, "_fit_standardizer") as fit:
                        with self.assertRaisesRegex(ValueError, "finite numbers"):
                            integration.train_temporal_integration_model(corpus)
                        fit.assert_not_called()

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

    def test_detection_credit_does_not_imply_correct_classification(self) -> None:
        labels = [*integration.LABELS, "sensor-lag", "sensor-lag"]
        predicted = [*integration.LABELS, "oscillation", "unknown"]
        result = integration._selected_window_evaluation(
            [{"label": label} for label in labels],
            [
                {
                    "predictedLabel": label,
                    "anomalous": label not in ("nominal", "unknown"),
                    "abstained": label == "unknown",
                }
                for label in predicted
            ],
        )

        lag = result["byFault"]["sensor-lag"]
        self.assertEqual(lag["answered"], 2)
        self.assertEqual(lag["detected"], 2)
        self.assertEqual(lag["correctlyClassified"], 1)
        self.assertEqual(lag["abstained"], 1)
        self.assertAlmostEqual(lag["detectionRecall"], 2 / 3)
        self.assertAlmostEqual(result["minimumPerFaultClassificationRecall"], 1 / 3)
        self.assertEqual(result["selectedWindowMetrics"]["falseNegatives"], 1)
        # Sensor lag has F1 of 1/2, oscillation has 2/3 and the other eight are perfect.
        self.assertAlmostEqual(result["classificationMacroF1"], (0.5 + 2 / 3 + 8) / 10)

    def test_bootstrap_keeps_each_missions_fault_windows_together(self) -> None:
        # One mission detects every fault and the other misses all of them.
        # Drawing two missions with replacement should expose both extremes.
        examples = []
        predictions = []
        for label in integration.LABELS:
            for seed in (101, 202):
                examples.append({"seed": seed, "label": label})
                predicted = label if seed == 101 else "nominal"
                predictions.append({
                    "predictedLabel": predicted,
                    "anomalous": predicted != "nominal",
                    "abstained": False,
                })

        result = integration._selected_window_bootstrap(examples, predictions)
        for metric in ("recall", "classificationMacroF1", "minimumPerFaultClassificationRecall"):
            with self.subTest(metric=metric):
                self.assertEqual(result["intervals"][metric], {"lower95": 0.0, "upper95": 1.0})
