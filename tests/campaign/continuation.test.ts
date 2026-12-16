import { expect, it } from 'vitest';
import {
  assertCampaignResult,
  assertPreservedCampaignPrefix,
  campaignPrefixDigest,
  continuationProblem,
  parseCampaignResult,
  runCampaign,
  serializeCampaignResult,
  verifyCampaignResultIntegrity,
  type CampaignCaseContext,
  type CampaignResult,
  type CampaignSpec,
} from '../../src/campaign';
import runtime from '../../src/campaign/temporalRuntime.json';

function specification(): CampaignSpec {
  return {
    schemaVersion: 'campaign.v1',
    campaignId: 'fixture-continuation',
    createdAt: '2001-01-01T00:00:00.000Z',
    profiles: [{ profileId: 'fictional-profile', profileVersion: '1' }],
    seeds: [1, 2, 3, 4],
    scenarios: [
      {
        scenarioId: 'fictional',
        label: 'Fixture',
        phase: 'synthetic',
        expectedDetections: [],
        negativeRuleIds: [],
        syntheticDurationMs: 1000,
      },
    ],
    bootstrap: { iterations: 8, confidenceLevel: 0.95, seed: 12 },
    metadata: {
      synthetic: true,
      dataClassification: 'SYNTHETIC_UNCLASSIFIED',
      temporalRuntimeSha256: runtime.sha256,
    },
  };
}
async function runFixture(previous?: CampaignResult, stopAt?: number, spec = specification()) {
  const built: number[] = [],
    evaluated: number[] = [];
  const cancel = new AbortController();
  if (stopAt === previous?.cases.length && stopAt !== undefined) cancel.abort();
  const result = await runCampaign(
    spec,
    {
      buildScenario: (ctx: CampaignCaseContext) => {
        built.push(ctx.caseIndex);
        return { input: ctx.caseIndex };
      },
      evaluateScenario: (scenario) => {
        evaluated.push(scenario.input);
        if (scenario.input === 0) throw new Error('contained fixture failure');
        return { detections: [], calibration: [] };
      },
    },
    {
      runtimeSha256: runtime.sha256,
      ...(previous ? { previous } : {}),
      signal: cancel.signal,
      onProgress: (progress) => {
        if (progress.completedCases === stopAt) cancel.abort();
      },
    },
  );
  // Only the production temporal executor issues real Workbench checkpoints.
  if (result.status === 'cancelled')
    result.checkpoint = {
      schemaVersion: 'campaign-checkpoint.v1',
      contentSha256: await campaignPrefixDigest(result),
    };
  return { result, built, evaluated };
}

it('TC-CAM-016 runs only the suffix and keeps failed and completed rows across immediate and repeated cancellation', async () => {
  const first = await runFixture(undefined, 2);
  const snapshot = JSON.stringify(first.result);
  expect(first.result.summary).toMatchObject({
    attemptedCases: 2,
    completedCases: 1,
    failedCases: 1,
    remainingCases: 2,
  });
  const immediate = await runFixture(first.result, 2);
  expect(immediate.built).toEqual([]);
  expect(immediate.evaluated).toEqual([]);
  expect(JSON.stringify(immediate.result)).toBe(snapshot);
  const second = await runFixture(parseCampaignResult(serializeCampaignResult(first.result)), 3);
  expect(second.built).toEqual([2]);
  expect(second.evaluated).toEqual([2]);
  expect(JSON.stringify(second.result.cases.slice(0, 2))).toBe(JSON.stringify(first.result.cases));
  const final = await runFixture(second.result, 4);
  expect(final.built).toEqual([3]);
  expect(final.evaluated).toEqual([3]);
  expect(final.result.status).toBe('completed-with-errors');
  expect(JSON.stringify(final.result)).toBe(JSON.stringify((await runFixture()).result));
  expect(JSON.stringify(first.result)).toBe(snapshot);
  assertPreservedCampaignPrefix(first.result, final.result);
});

it('TC-CAM-017 rejects damaged, legacy, foreign-runtime and incompatible checkpoints before scheduling', async () => {
  const { result } = await runFixture(undefined, 2);
  const damaged = structuredClone(result);
  damaged.cases[0]!.error!.message = 'changed error details';
  assertCampaignResult(damaged); // The case still satisfies semantic and metric checks.
  await expect(verifyCampaignResultIntegrity(damaged)).rejects.toThrow('checkpoint checksum');
  const otherSpec = specification();
  otherSpec.seeds[3] = 7;
  await expect(runFixture(result, undefined, otherSpec)).rejects.toThrow('ordered replay matrix');
  const legacy = structuredClone(result);
  delete legacy.checkpoint;
  expect(continuationProblem(legacy, runtime.sha256)).toContain('lacks');
  await expect(verifyCampaignResultIntegrity(legacy)).resolves.toBeUndefined();
  await expect(runFixture(legacy)).rejects.toThrow('lacks');
  expect(continuationProblem(result, '0'.repeat(64))).toContain('differs');
  expect(continuationProblem((await runFixture()).result, runtime.sha256)).toContain(
    'Only cancelled',
  );
  const altered = structuredClone(result);
  altered.replayManifest.cases[3]!.caseId = 'a different unattempted case';
  altered.checkpoint!.contentSha256 = await campaignPrefixDigest(altered);
  await expect(runFixture(altered)).rejects.toThrow('ordered replay matrix');
  const other = structuredClone(result);
  other.checkpoint!.schemaVersion = 'future' as 'campaign-checkpoint.v1';
  expect(() => assertCampaignResult(other)).toThrow('Invalid cancelled campaign checkpoint');
  expect(() => assertPreservedCampaignPrefix(result, damaged)).toThrow('changed');
  expect(() => assertPreservedCampaignPrefix(result, altered)).toThrow('changed');
  const shrunk = structuredClone(result);
  shrunk.cases.pop();
  expect(() => assertPreservedCampaignPrefix(result, shrunk)).toThrow('changed');
});

it('TC-CAM-017 rejects missing or mismatched executor identities before any case runs', async () => {
  const spec = specification();
  const never = {
    buildScenario: () => {
      throw new Error('should not schedule');
    },
    evaluateScenario: () => {
      throw new Error('should not schedule');
    },
  };
  await expect(runCampaign(spec, never)).rejects.toThrow('different campaign executor');
  const otherRuntime = (runtime.sha256.startsWith('0') ? '1' : '0') + runtime.sha256.slice(1);
  await expect(runCampaign(spec, never, { runtimeSha256: otherRuntime })).rejects.toThrow(
    'different campaign executor',
  );
  delete spec.metadata.temporalRuntimeSha256;
  const controller = new AbortController();
  controller.abort();
  const result = await runCampaign(spec, never, { signal: controller.signal });
  expect(result.checkpoint).toBeUndefined();
  expect(result.spec.metadata.temporalRuntimeSha256).toBeUndefined();
  expect(continuationProblem(result, runtime.sha256)).toContain('lacks');
  await expect(runCampaign(spec, never, { previous: result })).rejects.toThrow('bound executor');
});
