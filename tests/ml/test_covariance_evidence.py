"""Analytical checks for pointwise scoring and held-out evaluation."""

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
