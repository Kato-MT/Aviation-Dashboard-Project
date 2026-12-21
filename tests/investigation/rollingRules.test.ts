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

it('uses independent GPS movement to distinguish a stuck barometer from level flight', () => {
  const scenario = generateTemporalScenario({ seed: 18, scenarioId: 'nominal', sampleCount: 60 });
  for (const [index, sample] of scenario.samples.entries()) {
    sample.measurements.barometricAltitude = 500;
    sample.measurements.gpsAltitude = index < 6 ? 500 : 508;
  }
  const { indications } = analyzeTemporalScenario(scenario, { modelEnabled: false });
  const stuck = indications.filter(
    ({ ruleId }) => ruleId === 'investigation.sensor.stuck-barometric-altitude',
  );

  // Only six-reading windows that straddle the GPS step show relative motion.
  expect(stuck.map(({ sampleIndex }) => sampleIndex)).toEqual([6, 7, 8, 9, 10]);
  expect(stuck[0]!.evidence).toMatchObject({ barometricRange: 0, gpsRange: 8 });
});

it.each([
  { loss: 0.5, flow: 1.2, detected: true },
  { loss: 0.5, flow: 0.5, detected: false },
  { loss: 0.1, flow: 1.2, detected: false },
])(
  'checks fuel quantity and flow together at loss $loss and flow $flow',
  ({ loss, flow, detected }) => {
    const scenario = generateTemporalScenario({ seed: 19, scenarioId: 'nominal', sampleCount: 60 });
    for (const [index, sample] of scenario.samples.entries()) {
      sample.measurements.fuelQuantity = 90 - index * loss;
      sample.measurements.fuelFlow = flow;
    }
    const { indications } = analyzeTemporalScenario(scenario, { modelEnabled: false });
    const fuel = indications.filter(
      ({ ruleId }) => ruleId === 'investigation.fuel.quantity-flow-relationship',
    );

    expect(fuel).toHaveLength(detected ? scenario.samples.length - 4 : 0);
    if (detected) {
      expect(fuel[0]).toMatchObject({
        sampleIndex: 4,
        evidence: { quantityDropPerSample: loss, averageFlow: flow },
      });
    }
  },
);
