import { expect, it } from 'vitest';

import { KinematicFusionEstimator } from '../../src/temporal/estimator';

it('TC-FUS-004 leaves the prediction and uncertainty untouched after a rejected sample', () => {
  const clean = new KinematicFusionEstimator();
  const retry = new KinematicFusionEstimator();
  const first = {
    sourceId: 'synthetic',
    sampleIndex: 0,
    timestampMs: 0,
    measurements: { gpsAltitude: 100, inertialVerticalRate: 5 },
  };
  clean.update(first);
  retry.update(first);
  const corrected = {
    sourceId: first.sourceId,
    sampleIndex: 1,
    timestampMs: 1_500,
    measurements: { barometricAltitude: 108, gpsAltitude: null, barometricVerticalRate: 6 },
  };

  // A bad last channel must not let an earlier outlier influence the retry.
  expect(() =>
    retry.update({
      ...corrected,
      measurements: { barometricAltitude: 9_000, barometricVerticalRate: Number.NaN },
    }),
  ).toThrow('barometricVerticalRate must be finite');
  expect(retry.update(corrected)).toEqual(clean.update(corrected));
});
