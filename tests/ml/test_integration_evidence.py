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
