"""Decision-level examples for the integrated temporal detector."""

import unittest

from tools.ml import train_temporal_integration_model as integration


class InferenceDecisionTests(unittest.TestCase):
    def test_nominal_support_can_override_an_exact_fault_class_match(self) -> None:
        prototypes = {label: [[10.0]] for label in integration.LABELS}
        prototypes["sensor-lag"] = [[2.0]]
        result = integration._predict(
            features=[14.0],
            center=[10.0],
            scale=[2.0],
            class_prototypes=prototypes,
            radii=dict.fromkeys(integration.LABELS, 1.0),
            relative_score_threshold=0.0,
            similarity_temperature=1.0,
            anomaly_margin_threshold=0.0,
            nominal_prototypes=[[8.0], [2.5]],
            anomaly_distance_threshold=1.0,
        )

        # Standardized input 2.0 lies in the nominal bank despite matching sensor lag.
        self.assertEqual(result["hypotheses"][0]["faultType"], "sensor-lag")
        self.assertEqual(result["distance"], 0.25)
        self.assertEqual(result["predictedLabel"], "nominal")
        self.assertFalse(result["abstained"])
        self.assertFalse(result["anomalous"])
