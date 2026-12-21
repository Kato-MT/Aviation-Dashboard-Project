import { expect, it } from 'vitest';

import { KinematicFusionEstimator } from '../../src/temporal/estimator';

it('weights conflicting altitude measurements by precision while reporting the raw mean', () => {
  // After one second the prior altitude variance is 3 + 1 = 4.
  // The prior and barometer each have one quarter of the GPS precision.
  const estimator = new KinematicFusionEstimator({
    initialAltitude: 100,
    initialAltitudeVariance: 3,
    initialVerticalRateVariance: 1,
    processNoiseAltitude: 0,
    measurementVariance: { barometricAltitude: 4, gpsAltitude: 1 },
  });
  const estimate = estimator.update({
    sourceId: 'synthetic',
    sampleIndex: 0,
    timestampMs: 0,
    measurements: { barometricAltitude: 90, gpsAltitude: 110 },
  });

  expect(estimate.evidence.observed.altitude).toBe(100);
  expect(estimate.estimated.altitude).toBeCloseTo(105, 10);
  expect(estimate.uncertainty.altitudeStandardDeviation).toBeCloseTo(Math.sqrt(2 / 3), 10);
});

it('uses elapsed time for coasting and caps a long dropout without losing the next interval', () => {
  const estimator = new KinematicFusionEstimator({
    initialAltitude: 2_000,
    initialVerticalRate: -10,
    defaultDeltaSeconds: 0.5,
  });
  const predictions = [0, 1_250, 121_250, 122_250].map((timestampMs, sampleIndex) =>
    estimator.update({ sourceId: 'synthetic', sampleIndex, timestampMs, measurements: {} }),
  );

  // Only 60 seconds of the two-minute gap may be extrapolated.
  expect(predictions.map(({ estimated }) => estimated.altitude)).toEqual([
    1_995, 1_982.5, 1_382.5, 1_372.5,
  ]);
});
