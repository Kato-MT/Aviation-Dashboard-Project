import { expect, it } from 'vitest';

import {
  CAMPAIGN_SCHEMA_VERSION,
  runCampaign,
  verifyCampaignResultIntegrity,
  type CampaignSpec,
} from '../../src/campaign';

function spec(seeds = [11, 12]): CampaignSpec {
  return {
    schemaVersion: CAMPAIGN_SCHEMA_VERSION,
    campaignId: 'synthetic-replay',
    createdAt: '2026-07-17T12:00:00.000Z',
    profiles: [{ profileId: 'synthetic', profileVersion: '1' }],
    scenarios: [
      {
        scenarioId: 'drift',
        label: 'Synthetic drift',
        phase: 'detection',
        expectedDetections: [{ ruleId: 'drift', episodeStartMs: 100 }],
        negativeRuleIds: ['noise', 'dropout'],
        syntheticDurationMs: 1_000,
      },
    ],
    seeds,
    bootstrap: { iterations: 16, confidenceLevel: 0.95, seed: 99 },
    metadata: { synthetic: true, dataClassification: 'SYNTHETIC_UNCLASSIFIED' },
  };
}

it('keeps run identity stable across key order but binds it to the bootstrap settings', async () => {
  const original = spec();
  const evaluator = {
    buildScenario: () => ({ input: null }),
    evaluateScenario: () => ({ detections: [], calibration: [] }),
  };
  const first = await runCampaign(original, evaluator);
  const reordered = await runCampaign(
    {
      ...original,
      bootstrap: { seed: 99, iterations: 16, confidenceLevel: 0.95 },
    },
    evaluator,
  );
  expect(reordered.runId).toBe(first.runId);
  expect(reordered.replayManifest).toEqual(first.replayManifest);

  const changed = await runCampaign(
    {
      ...original,
      bootstrap: { ...original.bootstrap, seed: 100 },
    },
    evaluator,
  );
  expect(changed.replayManifest.cases).toEqual(first.replayManifest.cases);
  expect(changed.runId).not.toBe(first.runId);
  await verifyCampaignResultIntegrity(changed);
});

it('keeps the original plan when a progress consumer edits the next run', async () => {
  const plan = spec();
  const result = await runCampaign(
    plan,
    {
      buildScenario: ({ seed }) => ({ input: seed }),
      evaluateScenario: () => ({
        detections: [{ ruleId: 'drift', detectedAtMs: 125 }],
        calibration: [],
      }),
    },
    {
      onProgress: ({ completedCases }) => {
        if (completedCases !== 1) return;
        plan.seeds[1] = 42;
        plan.scenarios[0]!.expectedDetections[0]!.episodeStartMs = 200;
      },
    },
  );

  expect(result.spec).toEqual(spec());
  expect(result.cases.map(({ seed }) => seed)).toEqual([11, 12]);
  expect(result.cases[1]!.matchedDetections[0]!.timeToDetectionMs).toBe(25);
  await verifyCampaignResultIntegrity(result);
});

it('counts untimed matches without assigning zero delay to missing timestamps', async () => {
  const result = await runCampaign(spec([11, 12, 13]), {
    buildScenario: ({ seed }) => ({ input: seed }),
    evaluateScenario: ({ input }) => ({
      detections: [
        input === 11
          ? { ruleId: 'drift' }
          : {
              ruleId: 'drift',
              detectedAtMs: input === 12 ? 100 : 150,
            },
      ],
      calibration: [],
    }),
  });

  expect(result.metrics.confusion.truePositives).toBe(3);
  expect(result.cases[0]!.matchedDetections[0]).not.toHaveProperty('timeToDetectionMs');
  expect(result.metrics.timeToDetection).toMatchObject({
    count: 2,
    minimum: 0,
    maximum: 50,
    mean: 25,
  });
  await verifyCampaignResultIntegrity(result);
});

it('retains each false alarm while consuming only one negative opportunity per rule', async () => {
  const result = await runCampaign(spec([11]), {
    buildScenario: () => ({ input: null }),
    evaluateScenario: () => ({
      detections: [
        { ruleId: 'noise', detectedAtMs: 10 },
        { ruleId: 'noise', detectedAtMs: 20 },
        { ruleId: 'unlisted', detectedAtMs: 30 },
      ],
      calibration: [],
    }),
  });

  const outcome = result.cases[0]!;
  expect(outcome.unexpectedDetections).toEqual(outcome.detections);
  expect(outcome.confusion).toEqual({
    truePositives: 0,
    falsePositives: 3,
    trueNegatives: 1,
    falseNegatives: 1,
  });
  await verifyCampaignResultIntegrity(result);
});

it('isolates invalid calibration without leaking detections into the next case', async () => {
  const result = await runCampaign(spec(), {
    buildScenario: ({ seed }) => ({ input: seed }),
    evaluateScenario: ({ input }) => ({
      detections: [{ ruleId: 'drift', detectedAtMs: 120 }],
      calibration: [{ confidence: input === 11 ? Number.NaN : 1, correct: true, abstained: false }],
    }),
  });

  expect(result.status).toBe('completed-with-errors');
  expect(result.cases[0]).toMatchObject({
    status: 'failed',
    error: { message: expect.stringContaining('Calibration observation 0') },
    detections: [],
    matchedDetections: [],
    calibration: [],
  });
  expect(result.cases[1]!.status).toBe('completed');
  expect(result.metrics.confusion).toMatchObject({ truePositives: 1, falseNegatives: 0 });
  expect(result.metrics.calibration.observations).toBe(1);
  await verifyCampaignResultIntegrity(result);
});

it('preserves prior outcomes when cancellation interrupts the next scenario build', async () => {
  const controller = new AbortController();
  const evaluated: number[] = [];
  const result = await runCampaign(
    spec([11, 12, 13, 14]),
    {
      buildScenario: ({ seed }) => {
        if (seed === 12) throw new Error('Synthetic scenario unavailable');
        if (seed === 13) controller.abort();
        return { input: seed };
      },
      evaluateScenario: ({ input }) => {
        evaluated.push(input);
        return { detections: [], calibration: [] };
      },
    },
    { signal: controller.signal },
  );

  expect(evaluated).toEqual([11]);
  expect(result.status).toBe('cancelled');
  expect(result.cases.map(({ status }) => status)).toEqual(['completed', 'failed']);
  expect(result.summary).toEqual({
    plannedCases: 4,
    attemptedCases: 2,
    completedCases: 1,
    failedCases: 1,
    remainingCases: 2,
  });
  expect(result.replayManifest.cases.slice(2).map(({ seed }) => seed)).toEqual([13, 14]);
  await verifyCampaignResultIntegrity(result);
});
