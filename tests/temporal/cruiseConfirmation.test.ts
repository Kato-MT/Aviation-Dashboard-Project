import { expect, it } from 'vitest';

import { MissionPhaseDetector } from '../../src/temporal/phase';

it('requires level flight in both directions before confirming cruise', () => {
  const detector = new MissionPhaseDetector({ initialPhase: 'climb' });
  const sequence = [-181, -180, -251, -250, 180, -250];
  const results = sequence.map((verticalRate, sampleIndex) =>
    detector.update({
      sampleIndex,
      timestampMs: sampleIndex * 1_000,
      altitude: 4_000,
      speed: 130,
      verticalRate,
    }),
  );

  // A failed hold cancels the candidate. The wider hold band cannot restart it.
  expect(results.map(({ candidateCount }) => candidateCount)).toEqual([0, 1, 0, 0, 1, 0]);
  expect(detector.transitions).toHaveLength(1);
  expect(detector.transitions[0]).toMatchObject({
    from: 'climb',
    to: 'cruise',
    sampleIndex: 5,
    observed: { verticalRate: -250 },
    conditionEvidence: expect.arrayContaining([
      expect.objectContaining({
        metric: 'absoluteVerticalRate',
        observedValue: 250,
        satisfied: true,
      }),
    ]),
  });
});
