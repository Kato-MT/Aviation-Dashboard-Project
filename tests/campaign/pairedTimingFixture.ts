import { buildDefaultTemporalCampaignSpec } from '../../src/campaign/defaultTemporalCampaign';
import { generateCampaignInput } from '../../src/campaign/temporalInput';
import { readFile } from 'node:fs/promises';
import { runCampaign } from '../../src/campaign/runner';
import {
  readCampaignResultFile,
  serializeCampaignResult,
  stableCampaignStringify,
} from '../../src/campaign/serialization';
import { sha256Hex } from '../../src/core/hash';

// Scripted observers of the same generated input. Windows and times belong to this fixture.
export async function pairedTimingFixture(candidate: boolean, otherExecutor = false) {
  const spec = buildDefaultTemporalCampaignSpec([86], '2026-12-02T15:00:00.000Z');
  const scenario = spec.scenarios.find((s) => s.scenarioId === 'stuck-value--standard-cruise')!;
  spec.scenarios = [scenario];
  const ruleId = 'fixture.gps.pulse';
  scenario.expectedDetections = [{ ruleId, episodeStartMs: 10000 }];
  if (candidate) scenario.negativeRuleIds = ['fixture.control'];
  const runtime = await sha256Hex(
    otherExecutor ? 'fixture second executor' : 'fixture first executor',
  );
  spec.metadata.temporalRuntimeSha256 = runtime;
  spec.metadata.comparisonEvidence = {
    evaluatorPolicy: candidate ? 'scripted candidate' : 'scripted reference',
  };
  const input = generateCampaignInput(spec.createdAt, spec.profiles[0]!, scenario, 86);
  const generator = JSON.parse(await readFile('src/campaign/temporalGenerator.json', 'utf8')) as {
    sha256: string;
  };
  const inputFingerprint = {
    schemaVersion: 'temporal-input.v1' as const,
    generatorSha256: generator.sha256,
    sha256: await sha256Hex(stableCampaignStringify(input)),
  };
  const report = await runCampaign(
    spec,
    {
      buildScenario: () => ({ input, inputFingerprint }),
      evaluateScenario: () => {
        const timesMs = candidate ? [10000, 35000] : [15000, 30000];
        const episodes = [
          {
            episodeId: candidate ? 'B1' : 'A1',
            ruleId,
            onsetMs: 10000,
            activeEndMs: 12000,
            recoveryEndMs: 15000,
          },
          {
            episodeId: candidate ? 'B2' : 'A2',
            ruleId,
            onsetMs: 30000,
            activeEndMs: 33000,
            recoveryEndMs: 36000,
          },
        ];
        if (candidate) episodes.reverse();
        return {
          detections: [{ ruleId, detectedAtMs: timesMs[0]! }],
          calibration: [],
          episodeTiming: {
            schemaVersion: 'campaign-episode-timing.v1',
            episodes,
            unboundedRuleIds: [],
            observations: [{ ruleId, seriesId: 'gpsAltitude', timesMs }],
          },
        };
      },
    },
    { runtimeSha256: runtime },
  );
  return (await readCampaignResultFile(new Blob([serializeCampaignResult(report)]))).result;
}
