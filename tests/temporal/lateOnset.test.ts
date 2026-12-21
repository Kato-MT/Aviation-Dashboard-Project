import { expect, it } from 'vitest';
import { generateTemporalScenario } from '../../src/temporal/generator';

it('shortens a maximum-duration landing fault to preserve recovery on the shortest mission', () => {
  const { samples, faultTimeline } = generateTemporalScenario({
    seed: 937,
    sampleCount: 60,
    scenarioId: 'gradual-drift',
    durationScale: 1.5,
    onsetPhase: 'landing',
  });
  const { onsetIndex, activeEndIndex, recoveryEndIndex, recoverySamples } = faultTimeline!;
  expect(samples).toHaveLength(60);
  expect(samples[onsetIndex]!.phaseTruth).toBe('landing');
  expect(samples[onsetIndex - 1]!.faultLabels).toEqual([]);
  expect(samples[activeEndIndex]!.faultLabels[0]!.lifecycle).toBe('active');
  expect(recoveryEndIndex).toBe(samples.length - 1);
  const recovery = samples.slice(activeEndIndex + 1);
  expect(recoverySamples).toBeGreaterThan(0);
  expect(recovery).toHaveLength(recoverySamples);
  expect(recovery.every((sample) => sample.faultLabels[0]?.lifecycle === 'recovering')).toBe(true);
});
