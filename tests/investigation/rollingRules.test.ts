import { expect, it } from 'vitest';

import { analyzeTemporalScenario } from '../../src/investigation/analyze';
import { generateTemporalScenario } from '../../src/temporal/generator';

it('requires eight contiguous vibration readings after a dropout before reporting noise again', () => {
  const scenario = generateTemporalScenario({ seed: 17, scenarioId: 'nominal', sampleCount: 60 });
  for (const sample of scenario.samples) {
    sample.measurements.vibration = sample.sampleIndex % 2 === 0 ? 0 : 0.1;
  }
  scenario.samples[8]!.measurements.vibration = null;

  const { indications } = analyzeTemporalScenario(scenario, { modelEnabled: false });
  const noise = indications.filter(
    ({ ruleId }) => ruleId === 'investigation.vibration.rolling-noise',
  );
  expect(noise.slice(0, 2).map(({ sampleIndex }) => sampleIndex)).toEqual([7, 16]);
  expect(noise[1]!.observedValue).toBeCloseTo(0.05, 10);
  expect(indications).toContainEqual(
    expect.objectContaining({
      ruleId: 'investigation.sensor.missing',
      sampleIndex: 8,
      sensorIds: ['vibration'],
    }),
  );
});
