import { expect, it } from 'vitest';

import { createInvestigationModelProjector } from '../../src/investigation/modelProjection';
import { generateTemporalScenario } from '../../src/temporal/generator';

it('converts rate uncertainty to per-minute units without changing normalized innovations', () => {
  const scenario = generateTemporalScenario({ seed: 35, scenarioId: 'nominal' });
  const first = scenario.samples[0]!;
  first.measurements.inertialVerticalRate = 600;
  first.measurements.barometricVerticalRate = -300;
  const { rawFusion, fusion } = createInvestigationModelProjector(scenario)(first);

  expect(rawFusion.evidence.observed.verticalRate).toBeCloseTo(2.5);
  expect(fusion.observed.verticalRate).toBeCloseTo(150);
  expect(fusion.verticalRate95).toEqual(rawFusion.uncertainty.verticalRate95.map((v) => v * 60));
  for (const sensorId of ['inertialVerticalRate', 'barometricVerticalRate']) {
    const raw = rawFusion.innovations.find((entry) => entry.sensorId === sensorId)!;
    const displayed = fusion.evidence.innovations.find((entry) => entry.sensorId === sensorId)!;
    expect(displayed.innovation).toBeCloseTo(raw.innovation * 60);
    expect(displayed.innovation / Math.sqrt(displayed.innovationVariance)).toBeCloseTo(
      raw.normalizedInnovation,
      10,
    );
  }
});

it('keeps fusion available through partial dropout without inventing model inputs', () => {
  const scenario = generateTemporalScenario({ seed: 77, scenarioId: 'nominal' });
  const project = createInvestigationModelProjector(scenario);
  project(scenario.samples[0]!);

  const partial = scenario.samples[1]!;
  partial.measurements.gpsAltitude = null;
  partial.measurements.barometricVerticalRate = null;
  partial.measurements.gpsGroundSpeed = null;
  const { fusion, modelSample } = project(partial);

  expect(fusion.observed.altitude).toBe(partial.measurements.barometricAltitude);
  expect(fusion.observed.verticalRate).toBeCloseTo(partial.measurements.inertialVerticalRate!);
  expect(Number.isFinite(fusion.estimated.altitude)).toBe(true);
  expect(modelSample).toMatchObject({
    altitude: null,
    verticalRate: null,
    airspeed: partial.measurements.indicatedAirspeed,
  });

  const restored = project(scenario.samples[2]!);
  expect(restored.modelSample).toMatchObject(restored.fusion.estimated);
  expect(restored.fusion.missingSensors).toEqual([]);
});
