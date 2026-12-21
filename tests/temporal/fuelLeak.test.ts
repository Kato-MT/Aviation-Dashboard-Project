import { expect, it } from 'vitest';

import { generateTemporalScenario } from '../../src/temporal/generator';

it('keeps quantity loss aligned with ground truth and restores the original fuel signals', () => {
  const baseline = generateTemporalScenario({ seed: 54, scenarioId: 'nominal' });
  const leak = generateTemporalScenario({ seed: 54, scenarioId: 'fuel-leak' });
  const timeline = leak.faultTimeline!;
  const { onsetIndex, activeEndIndex, recoveryEndIndex } = timeline;

  const lossAt = (index: number) => {
    const nominal = baseline.samples[index]!;
    const injected = leak.samples[index]!;
    const loss = nominal.truth.fuel - injected.truth.fuel;
    expect(nominal.measurements.fuelQuantity! - injected.measurements.fuelQuantity!).toBeCloseTo(
      loss,
      5,
    );
    return loss;
  };

  expect(lossAt(onsetIndex - 1)).toBe(0);
  expect(lossAt(onsetIndex)).toBeGreaterThan(0);
  const peak = lossAt(activeEndIndex);
  expect(peak).toBeGreaterThan(lossAt(onsetIndex));
  expect(leak.samples[activeEndIndex]!.measurements.fuelFlow!).toBeGreaterThan(
    baseline.samples[activeEndIndex]!.measurements.fuelFlow!,
  );
  const recovering = lossAt(activeEndIndex + 1);
  expect(recovering).toBeGreaterThan(0);
  expect(recovering).toBeLessThan(peak);
  expect(lossAt(recoveryEndIndex)).toBe(0);
  expect(leak.samples[recoveryEndIndex]!.measurements).toEqual(
    baseline.samples[recoveryEndIndex]!.measurements,
  );
});
