"""Analytical checks for pointwise scoring and held-out evaluation."""

import statistics
import unittest

from tools.ml import train_model as baseline


class CovarianceEvidenceTests(unittest.TestCase):
    def test_regularization_preserves_channel_correlation_in_the_score(self) -> None:
        # Both channels move together, with different offsets and unit sample variance.
        points = [(9, 19), (10, 20), (11, 21)]
        with self.assertRaisesRegex(ValueError, "singular"):
            baseline.invert_matrix(baseline.covariance(points, regularization=0.0))

        covariance = baseline.covariance(points, regularization=0.5)
        self.assertEqual(covariance, [[1.5, 1.0], [1.0, 1.5]])
        inverse = baseline.invert_matrix(covariance)
        # Equal-length residuals along the common and opposing directions
        # have variances 2.5 and 0.5 respectively.
        self.assertAlmostEqual(baseline.mahalanobis_score([1, 1], inverse), 2 / 2.5)
        self.assertAlmostEqual(baseline.mahalanobis_score([1, -1], inverse), 2 / 0.5)

    def test_threshold_replays_from_the_declared_nominal_calibration_seeds(self) -> None:
        model = baseline.train_model(150, 100)
        calibration = model["calibration"]
        self.assertEqual(calibration["thresholdPercentile"], 0.99)
        scores = [
            baseline.mahalanobis_score(
                baseline.standardized(point, model["center"], model["scale"]),
                model["inverseCovariance"],
            )
            for seed in calibration["seeds"]
            for point in baseline.generate_nominal(seed, calibration["samplesPerSeed"])
        ]

        # Use an independent percentile calculation and allow for rounded model parameters.
        expected = statistics.quantiles(scores, n=100, method="inclusive")[-1]
        self.assertAlmostEqual(model["scoreThreshold"], expected, delta=1e-8)

    def test_changing_fault_observations_affects_evaluation_but_not_fitting(self) -> None:
        from unittest.mock import patch

        original = baseline.train_model(100, 3)
        center = tuple(original["center"])
        shifted = (center[0] + 1000, *center[1:])
        observations = [
            baseline.LabeledPoint(center, False),
            baseline.LabeledPoint(center, True, "airspeed-shift"),
            baseline.LabeledPoint(shifted, True, "airspeed-shift"),
        ]
        with patch.object(baseline, "inject_labeled_faults", return_value=observations):
            changed = baseline.train_model(100, 3)

        for field in ("center", "scale", "inverseCovariance", "scoreThreshold"):
            self.assertEqual(changed[field], original[field])
        fault = changed["evaluation"]["byFault"]["airspeed-shift"]
        self.assertEqual(fault["samples"], 2 * len(baseline.EVALUATION_SEEDS))
        self.assertEqual(fault["detected"], len(baseline.EVALUATION_SEEDS))
        self.assertEqual(fault["recall"], 0.5)
        self.assertFalse(changed["enabledByDefault"])
