import { buildDefaultTemporalCampaignSpec } from '../../src/campaign/defaultTemporalCampaign';
import { runCampaign } from '../../src/campaign/runner';

export const faultScenarioId = 'intermittent-dropout--high-long-descent';
// Independent whole-input SHA-256 values for seed 4971 at this exact absolute start.
export const signalHashes = {
  nominal: '6b9cda00c3b1dec0f3c0c9ad026743c9b1ca419608e7be406076bbccfc86371f',
  dropout: '3521009ce96dbf7833474e3a1739498afe384e117a20d95a0debfba74a4761ee',
};
export async function savedSignalFixture(generatorSha256: string) {
  const spec = buildDefaultTemporalCampaignSpec([4971], '2026-02-10T10:11:12.345Z');
  spec.scenarios = spec.scenarios.filter(
    (s) => s.scenarioId === 'nominal' || s.scenarioId === faultScenarioId,
  );
  // A fictional evaluator records one deliberately off-grid observation. It
  // produces no raw samples and runs neither the temporal generator nor a model.
  return runCampaign(spec, {
    buildScenario: (c) => ({
      input: c.scenario.scenarioId,
      inputFingerprint: {
        schemaVersion: 'temporal-input.v1',
        generatorSha256,
        sha256: c.scenario.scenarioId === 'nominal' ? signalHashes.nominal : signalHashes.dropout,
      },
    }),
    evaluateScenario: (built) => ({
      detections:
        built.input === 'nominal'
          ? []
          : [
              {
                ruleId: 'fictional.saved-observation',
                detectedAtMs: 111500,
                details: { source: 'scripted' },
              },
            ],
      calibration: [],
    }),
  });
}
