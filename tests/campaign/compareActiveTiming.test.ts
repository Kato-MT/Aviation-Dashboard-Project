import { beforeAll, describe, expect, it } from 'vitest';
import { compareActiveTiming } from '../../src/campaign/compareActiveTiming';
import { compareCampaigns } from '../../src/campaign/compare';
import { pairedTimingFixture } from './pairedTimingFixture';

describe('TC-CAM-021 paired active-window outcomes', () => {
  let left: Awaited<ReturnType<typeof pairedTimingFixture>>, right: typeof left;
  beforeAll(async () => {
    [left, right] = await Promise.all([
      pairedTimingFixture(false),
      pairedTimingFixture(true, true),
    ]);
  });
  it('matches semantically identical windows under different identified executors and negative lists', () => {
    expect(compareCampaigns(left, right).measured).toBe(0);
    const comparison = compareActiveTiming(left, right);
    expect(comparison.summary).toMatchObject({
      uniquePairs: 2,
      determinate: 2,
      gained: 1,
      lost: 1,
      both: 0,
      neither: 0,
    });
    const first = comparison.cases[0]!.windows[0]!;
    expect(first.baseline[0]).toMatchObject({ episodeId: 'A1', firstRecoveryMs: 15000 });
    expect(first.candidate[0]).toMatchObject({ episodeId: 'B1', firstActiveMs: 10000 });
  });
  it('limits changed or repeated windows and unresolved observations to their affected opportunities', () => {
    const r = structuredClone(right);
    const timing = r.cases[0]!.episodeTiming!;
    const later = timing.episodes.find((e) => e.onsetMs === 30000)!;
    later.activeEndMs++;
    let out = compareActiveTiming(left, r);
    expect(out.summary).toMatchObject({ determinate: 1, oneSidedGroups: 2, gained: 1 });
    expect(out.cases[0]!.windows[1]!.reason).toMatch(/Different bounds/);
    later.activeEndMs--;
    timing.episodes.push({ ...later, episodeId: 'copy' });
    expect(compareActiveTiming(left, r).summary).toMatchObject({
      determinate: 1,
      duplicateGroups: 1,
    });
    timing.episodes.pop();
    timing.observations[0]!.timesMs.push(null);
    out = compareActiveTiming(left, r);
    expect(out.summary).toMatchObject({ determinate: 1, withheldPairs: 1, gained: 1 });
    const extra = { ruleId: 'fixture.extra', episodeStartMs: 50000 };
    r.spec.scenarios[0]!.expectedDetections.push(extra);
    r.cases[0]!.expectedDetections.push(extra);
    timing.episodes.push({
      episodeId: 'extra',
      ruleId: extra.ruleId,
      onsetMs: 50000,
      activeEndMs: 51000,
      recoveryEndMs: 53000,
    });
    expect(compareActiveTiming(left, r).summary).toMatchObject({
      determinate: 1,
      uniquePairs: 2,
      oneSidedGroups: 1,
    });
  });
  it('withholds conflicts in provenance and full observations while ignoring order and local IDs', () => {
    const r = structuredClone(left),
      c = r.cases[0]!;
    c.episodeTiming!.observations[0]!.timesMs.reverse();
    c.episodeTiming!.episodes.forEach((e) => (e.episodeId += ' local'));
    expect(compareActiveTiming(left, r).summary).toMatchObject({
      determinate: 2,
      both: 1,
      neither: 1,
    });
    c.episodeTiming!.observations[0]!.timesMs.push(15000);
    expect(compareActiveTiming(left, r).cases[0]!.reason).toMatch(
      /same executor, policy and input/,
    );
    r.spec.metadata.comparisonEvidence = {
      evaluatorPolicy: 'changed',
      caseInputSha256: { [c.caseId]: '0'.repeat(64) },
    };
    expect(compareActiveTiming(left, r).cases[0]!.reason).toMatch(/Additional input commitment/);
    delete c.inputFingerprint;
    expect(compareActiveTiming(left, r).cases[0]!.reason).toMatch(/Missing versioned/);
  });
});
