import { beforeAll, describe, expect, it } from 'vitest';
import { compareCampaigns } from '../../src/campaign/compare';
import { runCampaign } from '../../src/campaign/runner';
import {
  readCampaignResultFile,
  serializeCampaignResult,
  stableCampaignStringify,
} from '../../src/campaign/serialization';
import { buildDefaultTemporalCampaignSpec } from '../../src/campaign/defaultTemporalCampaign';
import { executeTemporalCampaign } from '../../src/workers/temporalCampaign.worker';
import { sha256Hex } from '../../src/core/hash';
import type { CampaignCaseContext, CampaignResult, CampaignSpec } from '../../src/campaign/types';

const runtime = 'a'.repeat(64);
const start = '2020-01-01T00:00:00Z';
const fault = {
  scenarioId: 'fault',
  label: 'Fictional fault',
  phase: 'cruise',
  syntheticDurationMs: 2000,
  expectedDetections: [
    { ruleId: 'A', episodeStartMs: 20 },
    { ruleId: 'B', episodeStartMs: 25 },
  ],
  negativeRuleIds: ['other'],
};
const nominal = {
  ...fault,
  scenarioId: 'nominal',
  expectedDetections: [],
  negativeRuleIds: ['other'],
};

async function report(candidate: boolean) {
  const spec: CampaignSpec = {
    schemaVersion: 'campaign.v1',
    campaignId: candidate ? 'after' : 'before',
    createdAt: start,
    profiles: [{ profileId: 'fictional', profileVersion: '1' }],
    scenarios: candidate ? [nominal, fault] : [fault, nominal],
    seeds: candidate ? [4, 3, 2, 1] : [1, 2, 3, 5],
    bootstrap: { iterations: 2, confidenceLevel: 0.95, seed: 1 },
    metadata: {
      synthetic: true,
      dataClassification: 'SYNTHETIC_UNCLASSIFIED',
      sampleCount: 3,
      cadenceMs: 1000,
      temporalRuntimeSha256: runtime,
    },
  };
  const input = (c: CampaignCaseContext) => [c.scenario.scenarioId, c.seed];
  const deps = {
    buildScenario: (c: CampaignCaseContext) => ({ input: input(c) }),
    evaluateScenario: (_s: unknown, c: CampaignCaseContext) => {
      const detections =
        c.scenario.scenarioId === 'nominal'
          ? c.seed === (candidate ? 2 : 1)
            ? ['other', 'other']
            : []
          : c.seed === 1
            ? [candidate ? 'B' : 'A']
            : c.seed === 2
              ? candidate
                ? ['A', 'B']
                : ['A']
              : candidate
                ? []
                : ['A'];
      return {
        detections: detections.map((ruleId) => ({ ruleId, detectedAtMs: 50 })),
        calibration: [],
      };
    },
  };
  const planned = await runCampaign(spec, deps, { runtimeSha256: runtime });
  const caseInputSha256 = Object.fromEntries(
    await Promise.all(
      planned.replayManifest.cases.map(async (c) => [
        c.caseId,
        await sha256Hex(JSON.stringify([c.scenarioId, c.seed])),
      ]),
    ),
  );
  spec.metadata.comparisonEvidence = {
    caseInputSha256,
    evaluatorPolicy: candidate ? 'after' : 'before',
  };
  const result = await runCampaign(spec, deps, { runtimeSha256: runtime });
  return (await readCampaignResultFile(new Blob([serializeCampaignResult(result)]))).result;
}

describe('TC-CAM-018 paired recorded case evidence', () => {
  let left: CampaignResult, right: CampaignResult;
  beforeAll(async () => {
    [left, right] = await Promise.all([report(false), report(true)]);
  });
  it('pairs independent IDs, seed and scenario order; counts exclusive cases, rules and nominal controls', () => {
    const result = compareCampaigns(left, right);
    expect(result).toMatchObject({
      shared: 6,
      bothCompleted: 6,
      measured: 6,
      opportunities: 6,
      gained: 2,
      lost: 2,
      bothDetected: 1,
      bothMissed: 1,
      caseChanges: { mixed: 1, gainsOnly: 1, lossesOnly: 1, unchanged: 0 },
      positiveCases: 3,
      otherZeroExpected: 0,
      nominal: {
        pairs: 3,
        baselineCases: 1,
        candidateCases: 1,
        baselineAlarms: 2,
        candidateAlarms: 2,
        introduced: 1,
        removed: 1,
        both: 0,
        quiet: 1,
      },
    });
    expect(result.rows).toHaveLength(10);
    const identical = compareCampaigns(left, left);
    expect(identical.caseChanges).toEqual({ mixed: 0, gainsOnly: 0, lossesOnly: 0, unchanged: 4 });
    expect(identical.nominal.both).toBe(1);
  });
  it('retains failed and unattempted plans outside outcome denominators', () => {
    const edited = structuredClone(right);
    edited.cases = edited.cases.slice(0, 6);
    edited.cases[1]!.status = 'failed';
    const result = compareCampaigns(left, edited);
    expect(result.rows.some((r) => r.reason === 'Missing an attempted case')).toBe(true);
    expect(result.rows.some((r) => r.reason === 'Contained case failure')).toBe(true);
    expect(result.measured).toBe(3);
  });
  it('withholds comparisons without material identity and on incompatible clocks and sampling', () => {
    const checks: [string, (r: CampaignResult) => void][] = [
      ['Missing executor', (r) => delete r.spec.metadata.temporalRuntimeSha256],
      ['Different executor', (r) => (r.spec.metadata.temporalRuntimeSha256 = 'b'.repeat(64))],
      ['start instants', (r) => (r.spec.createdAt = '2021-01-01T00:00:00Z')],
      ['cadence', (r) => (r.spec.metadata.cadenceMs = 500)],
      ['evaluator policy', (r) => (r.spec.metadata.comparisonEvidence = {})],
      [
        'input hashes',
        (r) =>
          (r.spec.metadata.comparisonEvidence = { evaluatorPolicy: 'after', caseInputSha256: {} }),
      ],
    ];
    for (const [reason, edit] of checks) {
      const r = structuredClone(right);
      edit(r);
      const actual = compareCampaigns(left, r);
      expect(actual.measured).toBe(0);
      expect(actual.rows.some((v) => v.reason?.includes(reason))).toBe(true);
    }
  });
  it('checks declared and realized duration, opportunities, negative rules, variation and crossed matches per case', () => {
    const changes: [string, (r: CampaignResult) => void][] = [
      [
        'declared measurement',
        (r) => (r.spec.scenarios.find((s) => s.scenarioId === 'fault')!.negativeRuleIds = []),
      ],
      [
        'recorded measurement',
        (r) => r.cases.find((c) => c.scenarioId === 'fault' && c.seed === 1)!.syntheticDurationMs++,
      ],
      [
        'recorded measurement',
        (r) =>
          r.cases.find((c) => c.scenarioId === 'fault' && c.seed === 1)!.expectedDetections[0]!
            .episodeStartMs++,
      ],
      [
        'variation',
        (r) =>
          (r.replayManifest.cases.find((c) => c.scenarioId === 'fault' && c.seed === 1)!.variation =
            {
              variationId: 'v',
              generatorScenarioId: 'fault',
              severityScale: 1,
              durationScale: 1,
              onsetPhase: 'all',
            }),
      ],
      [
        'different rule ID',
        (r) =>
          (r.cases.find(
            (c) => c.scenarioId === 'fault' && c.seed === 1,
          )!.matchedDetections[0]!.detection.ruleId = 'wrong'),
      ],
    ];
    for (const [reason, edit] of changes) {
      const r = structuredClone(right);
      edit(r);
      const actual = compareCampaigns(left, r);
      expect(actual.rows.some((v) => v.reason?.includes(reason))).toBe(true);
      expect(actual.measured).toBeLessThan(6);
      expect(actual.nominal.pairs).toBe(3);
    }
  });
  it('withholds an onset or observation beyond the case, and a miss contradicted by the recorded detections', () => {
    for (const field of ['onset', 'observation', 'match']) {
      const r = structuredClone(left);
      const row = r.cases[0]!;
      if (field === 'onset')
        row.expectedDetections[0]!.episodeStartMs = row.syntheticDurationMs + 1;
      if (field === 'observation') row.detections[0]!.detectedAtMs = row.syntheticDurationMs + 1;
      if (field === 'match') row.matchedDetections = [];
      expect(compareCampaigns(r, r).rows[0]!.reason).toContain(
        field === 'match' ? 'eligible' : 'duration',
      );
    }
  });
  it('reports zero-opportunity non-nominal cases outside the control count', () => {
    const a = structuredClone(left);
    for (const c of a.cases) if (c.scenarioId === 'fault') c.expectedDetections = [];
    expect(compareCampaigns(a, a)).toMatchObject({
      otherZeroExpected: 4,
      opportunities: 0,
      nominal: { pairs: 4 },
    });
  });
  it('recognizes only the verified Workbench closure for relative clocks and identifies conflicting recorded observations', async () => {
    async function genuine(when: string) {
      const spec = buildDefaultTemporalCampaignSpec([28], when);
      spec.scenarios = spec.scenarios.slice(0, 2);
      return executeTemporalCampaign(spec, new AbortController().signal, () => {});
    }
    const a = await genuine(start),
      b = await genuine('2022-04-05T05:52:59.987Z');
    expect(compareCampaigns(a, b)).toMatchObject({
      measured: 2,
      relativeClock: true,
      discrepancies: 0,
    });
    const impossible = structuredClone(a);
    impossible.replayManifest.cases[0]!.scenarioId = 'unsupported-fictional';
    impossible.spec.scenarios[0]!.scenarioId = 'unsupported-fictional';
    impossible.cases[0]!.scenarioId = 'unsupported-fictional';
    expect(compareCampaigns(impossible, impossible).rows[0]!.reason).toContain(
      'Unsupported Workbench generator',
    );
    const badVariation = structuredClone(a);
    badVariation.replayManifest.cases[1]!.variation!.severityScale = 3;
    expect(compareCampaigns(badVariation, badVariation).rows[1]!.reason).toContain(
      'Unsupported Workbench fault variation',
    );
    const changedRules = structuredClone(a);
    changedRules.cases[0]!.negativeRuleIds = [];
    expect(compareCampaigns(changedRules, changedRules).rows[0]!.reason).toContain('specification');
    if (!b.cases[0]!.detections.length) b.cases[0]!.detections.push({ ruleId: 'extra' });
    else b.cases[0]!.detections = [];
    expect(compareCampaigns(a, b).discrepancies).toBe(1);
    const sameClock = structuredClone(a);
    a.spec.metadata.comparisonEvidence = {
      caseInputSha256: { [a.cases[0]!.caseId]: '1'.repeat(64) },
    };
    sameClock.spec.metadata.comparisonEvidence = {
      caseInputSha256: { [a.cases[0]!.caseId]: '2'.repeat(64) },
    };
    expect(compareCampaigns(a, sameClock).rows[0]!.reason).toContain('Different reported hashes');
    const incompatible = structuredClone(b);
    a.spec.metadata.sampleCount = incompatible.spec.metadata.sampleCount = 100;
    expect(compareCampaigns(a, incompatible).problem).toContain('Sampling');
    a.spec.metadata.sampleCount = b.spec.metadata.sampleCount = 180;
    a.cases[0]!.syntheticDurationMs = b.cases[0]!.syntheticDurationMs = 100;
    expect(compareCampaigns(a, b).rows[0]!.reason).toContain('duration');
    expect(stableCampaignStringify(a.replayManifest)).not.toEqual(
      stableCampaignStringify(b.replayManifest),
    );
  });
});
