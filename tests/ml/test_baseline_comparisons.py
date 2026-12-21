"""Focused comparisons for synthetic temporal baseline evaluation."""

import unittest
from dataclasses import replace

from tools.ml import train_temporal_model as temporal


class BaselineComparisonTests(unittest.TestCase):
    def test_covariance_counts_only_scorable_points_after_fault_onset(self) -> None:
        artifact, _ = temporal._load_robust_covariance_artifact()
        center = dict(zip(temporal.CHANNELS, artifact["center"], strict=True))
        spike = {**center, "airspeed": center["airspeed"] + 1000}
        missing = {**center, "altitude": None}
        invalid = {**center, "fuel": float("nan")}
        episode = temporal.generate_window(3101, "gain-error", "held-out")
        episodes = [
            replace(episode, onset=1, window=(spike, center, missing)),
            replace(episode, onset=1, window=(center, spike, center)),
            replace(episode, onset=1, window=(center, missing, invalid)),
        ]

        outcomes, eligible, excluded = temporal._evaluate_robust_covariance(episodes, artifact)
        self.assertEqual(outcomes, [False, True, None])
        self.assertEqual((eligible, excluded), (3, 3))
        metrics, counted = temporal._episode_metrics(episodes, outcomes)
        self.assertEqual(counted, 2)
        self.assertEqual(metrics["falseNegatives"], 1)
        recall = temporal._fault_recall(episodes, outcomes)["gain-error"]
        self.assertEqual(recall["episodes"], 3)
        self.assertEqual(recall["detectionRecall"], 0.5)

    def test_one_dropout_invalidates_only_residuals_that_depend_on_it(self) -> None:
        base = temporal.generate_window(1101, "nominal", "training")
        window = list(base.window)
        window[5] = {**window[5], "airspeed": None}
        dropout = replace(base, window=tuple(window), onset=5)
        for fit, affected in (
            (temporal._fit_persistence_prediction_baseline, 2),
            (temporal._fit_linear_prediction_baseline, 3),
        ):
            with self.subTest(baseline=fit.__name__):
                model = fit([base], [base])
                score, excluded = model["score"](dropout, True)
                self.assertEqual(excluded, affected)
                self.assertIsNotNone(score)
                recovered = replace(dropout, onset=5 + affected)
                self.assertEqual(
                    model["score"](recovered, True),
                    model["score"](replace(base, onset=recovered.onset), True),
                )

    def test_rolling_noise_requires_eight_complete_vibration_readings(self) -> None:
        base = temporal.generate_window(3101, "noise-growth", "held-out")
        noisy = tuple({**row, "vibration": float(i % 2)} for i, row in enumerate(base.window[:9]))
        gap = ({**noisy[0], "vibration": None}, *noisy[1:])
        episodes = [
            replace(base, window=noisy[:7], onset=0),
            replace(base, window=noisy[:8], onset=7),
            replace(base, window=gap[:8], onset=7),
            replace(base, window=gap, onset=7),
        ]

        outcomes, counts = temporal._evaluate_compatible_investigation_rules(episodes)
        self.assertEqual(outcomes, [False, True, False, True])
        self.assertEqual(counts["investigation.vibration.rolling-noise"], 2)
        self.assertEqual(counts["investigation.sensor.missing"], 0)

    def test_combination_coverage_counts_each_episode_once(self) -> None:
        nominal = temporal._generate_challenge_nominal(4101)
        faults = [
            temporal._generate_challenge_example(
                seed, "lag-plus-gain", ("sensor-lag", "gain-error"), 10, 20, 1.0
            )
            for seed in (4101, 4102, 4103)
        ]
        # One hit on both components, one hit at rank three, and one abstention.
        ranked = [
            ("nominal", []),
            ("gain-error", ["gain-error", "sensor-lag", "fuel-leak"]),
            ("noise-growth", ["noise-growth", "fuel-leak", "sensor-lag"]),
            ("unknown", ["fuel-leak", "stuck-value", "noise-growth"]),
        ]
        predictions = iter(ranked)

        def predict(_window):
            label, hypotheses = next(predictions)
            return {
                "anomalous": label not in ("unknown", "nominal"),
                "abstained": label == "unknown",
                "predictedLabel": label,
                "hypotheses": [{"faultType": item} for item in hypotheses],
            }

        summary = temporal._challenge_combination_summary([nominal], faults, predict)
        coverage = summary["componentHypothesisSummary"]
        self.assertEqual(coverage["episodes"], 3)
        self.assertAlmostEqual(coverage["topOneComponentRate"], 1 / 3)
        self.assertAlmostEqual(coverage["topThreeComponentCoverage"], 2 / 3)
        self.assertEqual(coverage["abstained"], 1)
        self.assertEqual(summary["episodeMetrics"]["trueNegatives"], 1)
