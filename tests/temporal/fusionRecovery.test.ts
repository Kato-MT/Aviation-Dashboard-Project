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

it('uses rate-only evidence to correct altitude and carry correlation into the next prediction', () => {
  const estimator = new KinematicFusionEstimator({
    initialAltitude: 100,
    initialAltitudeVariance: 4,
    initialVerticalRateVariance: 1,
    processNoiseAltitude: 0,
    processNoiseVerticalRate: 0,
    defaultDeltaSeconds: 2,
    measurementVariance: { inertialVerticalRate: 1 },
  });
  const correction = estimator.update({
    sourceId: 'synthetic',
    sampleIndex: 0,
    timestampMs: 0,
    measurements: { inertialVerticalRate: 6 },
  });

  // Two seconds of coasting give covariance [[8, 2], [2, 1]].
  // An equally precise rate observation halves the rate variance.
  expect(correction.evidence.observed).toEqual({ altitude: null, verticalRate: 6 });
  expect(correction.innovations[0]?.kalmanGain).toEqual([1, 0.5]);
  expect(correction.estimated).toEqual({ altitude: 106, verticalRate: 3 });
  expect(correction.uncertainty.verticalRateStandardDeviation ** 2).toBeCloseTo(0.5, 10);

  const next = estimator.update({
    sourceId: 'synthetic',
    sampleIndex: 1,
    timestampMs: 1_000,
    measurements: {},
  });
  expect(next.predicted).toEqual({ altitude: 109, verticalRate: 3 });
  // Remaining altitude variance 6, twice the covariance 2, rate variance 0.5.
  expect(next.uncertainty.altitudeStandardDeviation ** 2).toBeCloseTo(8.5, 10);
});

it('reacquires vertical motion from GPS alone after irregular gaps in all four channels', () => {
  const estimator = new KinematicFusionEstimator({
    initialAltitude: 100,
    initialVerticalRate: 2,
    initialAltitudeVariance: 1,
    initialVerticalRateVariance: 1,
    processNoiseAltitude: 0,
    processNoiseVerticalRate: 0,
    measurementVariance: { gpsAltitude: 2 },
  });
  const sourceId = 'synthetic';
  estimator.update({ sourceId, sampleIndex: 0, timestampMs: 0, measurements: {} });
  estimator.update({ sourceId, sampleIndex: 1, timestampMs: 500, measurements: {} });
  const recovered = estimator.update({
    sourceId,
    sampleIndex: 2,
    timestampMs: 2_000,
    measurements: { gpsAltitude: 94 },
  });

  // Three seconds since the initial state give Pxx = 10 and Pxv = 3.
  // The -12 GPS residual corrects both components without a rate observation.
  expect(recovered.predicted).toEqual({ altitude: 106, verticalRate: 2 });
  expect(recovered.evidence.observed).toEqual({ altitude: 94, verticalRate: null });
  expect(recovered.innovations).toMatchObject([
    { sensorId: 'gpsAltitude', innovation: -12, innovationVariance: 12 },
  ]);
  expect(recovered.estimated).toEqual({ altitude: 96, verticalRate: -1 });
  expect(recovered.uncertainty.verticalRate95[0]).toBeCloseTo(-1.98, 10);
  expect(recovered.uncertainty.verticalRate95[1]).toBeCloseTo(-0.02, 10);
});

it.each([-1, 1])('keeps an exact three-sigma residual inside the boundary for sign %i', (sign) => {
  function observe(offset: number) {
    // Prediction variance 1 + 1 and GPS variance 2 give an innovation sigma of 2.
    const estimator = new KinematicFusionEstimator({
      initialAltitude: 100,
      initialAltitudeVariance: 1,
      initialVerticalRateVariance: 1,
      processNoiseAltitude: 0,
      measurementVariance: { gpsAltitude: 2 },
    });
    return estimator.update({
      sourceId: 'synthetic',
      sampleIndex: 0,
      timestampMs: 0,
      measurements: { gpsAltitude: 100 + sign * offset },
    }).evidence;
  }
  const boundary = observe(6);
  expect(boundary.innovations[0]?.normalizedInnovation).toBe(sign * 3);
  expect(boundary.maximumAbsoluteNormalizedInnovation).toBe(3);
  expect(boundary.message).toContain('within');
  const beyond = observe(6.02);
  expect(beyond.maximumAbsoluteNormalizedInnovation).toBeCloseTo(3.01, 10);
  expect(beyond.message).toContain('exceeded');
});
