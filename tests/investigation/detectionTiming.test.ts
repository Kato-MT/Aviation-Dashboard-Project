import { expect, it } from 'vitest';

import { analyzeTemporalScenario } from '../../src/investigation/analyze';
import { generateTemporalScenario } from '../../src/temporal/generator';

it('measures delay from onset to the first subsequent indication using the mission cadence', () => {
  const scenario = generateTemporalScenario({
    seed: 123,
    sampleCount: 60,
    cadenceMs: 250,
    scenarioId: 'intermittent-dropout',
  });
  const onset = scenario.faultTimeline!.onsetIndex;
  // Control every observation so that only these two interruptions can trigger a rule.
  for (const sample of scenario.samples) {
    sample.measurements = {
      indicatedAirspeed: 100,
      gpsGroundSpeed: 100,
      barometricAltitude: 0,
      gpsAltitude: 0,
      inertialVerticalRate: 0,
      barometricVerticalRate: 0,
      fuelQuantity: 100,
      fuelFlow: 0.5,
      vibration: 0,
    };
  }
  scenario.samples[onset - 1]!.measurements.gpsAltitude = null;
  scenario.samples[onset + 3]!.measurements.gpsAltitude = null;
  const result = analyzeTemporalScenario(scenario, { modelEnabled: false });

  expect(result.indications.map((entry) => entry.sampleIndex)).toEqual([onset - 1, onset + 3]);
  expect(result.detection).toMatchObject({
    deterministicIndex: onset + 3,
    deterministicDelaySamples: 3,
    deterministicDelayMs: 750,
    modelDelayMs: null,
  });
});
