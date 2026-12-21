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
