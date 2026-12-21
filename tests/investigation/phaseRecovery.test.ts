import { expect, it } from 'vitest';

import { analyzeTemporalScenario } from '../../src/investigation/analyze';
import { generateTemporalScenario } from '../../src/temporal/generator';

it('restarts takeoff confirmation after loss of both speed sources and accepts either on recovery', () => {
  const scenario = generateTemporalScenario({ seed: 213, sampleCount: 60, scenarioId: 'nominal' });
  // A constant climb isolates the phase decision from rate and altitude noise.
  const speeds = [
    [null, 65],
    [null, null],
    [70, null],
    [null, 55],
  ] as const;
  for (const [index, [indicatedAirspeed, gpsGroundSpeed]] of speeds.entries()) {
    const sample = scenario.samples[index]!;
    const altitude = ((sample.timestampMs - scenario.samples[0]!.timestampMs) / 1000) * 5;
    Object.assign(sample.measurements, {
      indicatedAirspeed,
      gpsGroundSpeed,
      barometricAltitude: altitude,
      gpsAltitude: altitude,
      inertialVerticalRate: 300,
      barometricVerticalRate: 300,
    });
  }

  const result = analyzeTemporalScenario(scenario, { modelEnabled: false });
  expect(
    result.points.slice(0, 4).map(({ phaseEvaluation }) => phaseEvaluation.candidateCount),
  ).toEqual([1, 0, 1, 0]);
  expect(result.phaseTransitions[0]).toMatchObject({
    from: 'ground',
    to: 'takeoff',
    sampleIndex: 3,
    timestampMs: scenario.samples[3]!.timestampMs,
    observed: { speed: 55 },
  });
  expect(result.points[1]!.phase).toBe('ground');
});
