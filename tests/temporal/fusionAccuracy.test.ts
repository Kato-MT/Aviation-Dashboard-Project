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
