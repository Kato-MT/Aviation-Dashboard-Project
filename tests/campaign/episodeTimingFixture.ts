import { buildDefaultTemporalCampaignSpec } from '../../src/campaign/defaultTemporalCampaign';
import { runCampaign } from '../../src/campaign/runner';
import type { CampaignEpisodeTiming } from '../../src/campaign/episodeTiming';

export function timingFixture(): CampaignEpisodeTiming {
  return {
    schemaVersion: 'campaign-episode-timing.v1',
    episodes: [
      { episodeId: 'early', ruleId: 'fictional', onsetMs: 10, activeEndMs: 15, recoveryEndMs: 20 },
      { episodeId: 'late', ruleId: 'fictional', onsetMs: 30, activeEndMs: 35, recoveryEndMs: 40 },
    ],
    unboundedRuleIds: [],
    observations: [
      { seriesId: 'left', ruleId: 'fictional', timesMs: [41, 40, 21, 20, 15, 15, 10, 9, null] },
    ],
  };
}

export function timedCampaignFixture() {
  const spec = buildDefaultTemporalCampaignSpec([17, 18], '2026-12-02T12:00:00.000Z');
  spec.scenarios = [
    {
      label: 'Hand-labelled timing fixture',
      scenarioId: 'timing-example',
      phase: 'test',
      expectedDetections: [{ ruleId: 'fictional', episodeStartMs: 10 }],
      negativeRuleIds: [],
      syntheticDurationMs: 100,
    },
  ];
  return runCampaign(spec, {
    buildScenario: (context) => ({ input: context.seed }),
    evaluateScenario: ({ input }) => ({
      detections: [{ ruleId: 'fictional', detectedAtMs: 41 }],
      calibration: [],
      ...(input === 17 ? { episodeTiming: timingFixture() } : {}),
    }),
  });
}
