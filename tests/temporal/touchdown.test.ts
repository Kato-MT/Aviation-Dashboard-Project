import { expect, it } from 'vitest';

import { MissionPhaseDetector } from '../../src/temporal/phase';

it('requires fresh touchdown evidence after a bounce and rearms for a second takeoff', () => {
  const detector = new MissionPhaseDetector({ initialPhase: 'landing' });
  const steps = [
    { altitude: 40, speed: 30, verticalRate: -100 },
    { altitude: 55, speed: 35, verticalRate: 151 },
    { altitude: 55, speed: 35, verticalRate: 0 },
    { altitude: 25, speed: 20, verticalRate: 0 },
    { altitude: 20, speed: 15, verticalRate: 0 },
    { altitude: 35, speed: 70, verticalRate: 300 },
    { altitude: 45, speed: 80, verticalRate: 350 },
  ];
  const phases = steps.map((step, sampleIndex) =>
    detector.update({ ...step, sampleIndex, timestampMs: sampleIndex * 250 }),
  );

  expect(phases.map(({ candidatePhase }) => candidatePhase)).toEqual([
    'ground',
    null,
    null,
    'ground',
    null,
    'takeoff',
    null,
  ]);
  expect(detector.transitions).toMatchObject([
    { from: 'landing', to: 'ground', sampleIndex: 4, timestampMs: 1_000 },
    { from: 'ground', to: 'takeoff', sampleIndex: 6, timestampMs: 1_500 },
  ]);
});
