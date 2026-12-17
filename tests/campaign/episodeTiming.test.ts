import { describe, it, expect } from 'vitest';
import {
  assertEpisodeTiming,
  attributeEpisodeTiming,
  summarizeEpisodeTiming,
} from '../../src/campaign/episodeTiming';
import { parseCampaignResult, serializeCampaignResult } from '../../src/campaign/serialization';
import { timingFixture, timedCampaignFixture } from './episodeTimingFixture';

describe('TC-CAM-020 supplemental episode timing', () => {
  it('preserves first-onset metrics and retains events on and outside inclusive endpoints', async () => {
    const report = await timedCampaignFixture();
    const reopened = parseCampaignResult(serializeCampaignResult(report));
    expect(reopened.metrics.timeToDetection.median).toBe(31);
    expect(reopened.metrics.confusion.truePositives).toBe(2);
    expect(summarizeEpisodeTiming(reopened)).toMatchObject({
      plannedCases: 2,
      timedCases: 1,
      legacyCompleted: 1,
      boundedEpisodes: 2,
      active: 1,
      indeterminate: 1,
      observations: { active: 3, recovery: 2, between: 1, after: 1, before: 1, unknown: 1 },
    });
    const evidence = timingFixture();
    const { episodes, events } = attributeEpisodeTiming(evidence);
    expect(episodes).toMatchObject([
      { episodeId: 'early', firstActiveMs: 10, firstRecoveryMs: 20, outcome: 'active' },
      {
        episodeId: 'late',
        firstActiveMs: null,
        firstRecoveryMs: 40,
        activeUncertain: true,
        outcome: 'indeterminate',
      },
    ]);
    expect(events.filter((e) => e.timeMs === 15).map((e) => e.occurrence)).toEqual([1, 2]);
    evidence.episodes.reverse();
    evidence.observations[0]!.timesMs.reverse();
    expect(attributeEpisodeTiming(evidence)).toEqual({ episodes, events });
  });

  it('withholds overlap eligibility including active versus recovery, using UTF-16 ordering for ties', () => {
    const evidence = timingFixture();
    evidence.episodes[1]!.onsetMs = 15;
    evidence.observations = ['\uE000', '\u{10000}'].map((seriesId) => ({
      seriesId,
      ruleId: 'fictional',
      timesMs: [16, 40],
    }));
    const { episodes, events } = attributeEpisodeTiming(evidence);
    expect(episodes.map((e) => [e.outcome, e.firstActiveMs, e.firstRecoveryMs])).toEqual([
      ['indeterminate', null, null],
      ['indeterminate', null, 40],
    ]);
    expect(events.slice(0, 2).map((e) => [e.seriesId, e.position, e.episodeIds])).toEqual([
      ['\u{10000}', 'ambiguous', ['early', 'late']],
      ['\uE000', 'ambiguous', ['early', 'late']],
    ]);
  });

  it('rejects malformed bounds, missing retained evidence, duplicate series and oversized cases', () => {
    const expected = [{ ruleId: 'fictional', episodeStartMs: 10 }];
    const check = (timing: ReturnType<typeof timingFixture>) =>
      assertEpisodeTiming(timing, 100, expected, [{ ruleId: 'fictional', detectedAtMs: 41 }]);
    const timing = timingFixture();
    expect(() => check(timing)).not.toThrow();
    const badEnd = structuredClone(timing);
    badEnd.episodes[0]!.activeEndMs = 21;
    expect(() => check(badEnd)).toThrow(/endpoints/);
    const missing = structuredClone(timing);
    missing.observations[0]!.timesMs = [10];
    expect(() => check(missing)).toThrow(/absent/);
    const extra = structuredClone(timing);
    extra.observations.push(extra.observations[0]!);
    expect(() => check(extra)).toThrow(/duplicate observation series/);
    timing.observations[0]!.timesMs = Array<number>(4097).fill(41);
    expect(() => check(timing)).toThrow(/4096/);
  });
});
