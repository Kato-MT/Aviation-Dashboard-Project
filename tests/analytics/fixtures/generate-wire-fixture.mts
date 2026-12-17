import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import {
  serializeCampaignResult,
  verifyCampaignResultIntegrity,
} from '../../../src/campaign/serialization';
import type { CampaignSpec } from '../../../src/campaign/types';
import { executeTemporalCampaign } from '../../../src/workers/temporalCampaign.worker';

// This deliberately unsupported synthetic profile yields a small, nonempty case
// record. The production worker creates the cancelled report and both digests.
const spec: CampaignSpec = {
  schemaVersion: 'campaign.v1',
  campaignId: 'wire-fixture',
  createdAt: '2001-01-01T00:00:00.000Z',
  profiles: [{ profileId: 'fictional-unsupported', profileVersion: '1.0.0' }],
  scenarios: [
    {
      scenarioId: 'nominal',
      label: 'Fictional nominal case',
      phase: 'all',
      expectedDetections: [],
      negativeRuleIds: [],
      syntheticDurationMs: 1e20,
    },
  ],
  seeds: [41701, 41702],
  bootstrap: { iterations: 2, confidenceLevel: 0.95, seed: 1 },
  metadata: {
    synthetic: true,
    dataClassification: 'SYNTHETIC_UNCLASSIFIED',
    micro: 1e-6,
    submicro: 1e-7,
    large: 1000000000000000100,
    bounds: [Number.MIN_VALUE, Number.MAX_VALUE, 1e20, 1e21, -0],
    names: {
      '10': 'index',
      '2': 'index',
      '01': 'ordinary',
      '4294967294': 'last index',
      '4294967295': 'ordinary',
      '\uE000': 'private use',
      '🚀': 'astral',
      '\ud800': '\udfff',
    },
  },
};
const stop = new AbortController();
const result = await executeTemporalCampaign(spec, stop.signal, (progress) => {
  if (progress.completedCases === 1) stop.abort();
});
assert.equal(result.cases.length, 1);
assert.equal(result.status, 'cancelled');
assert.equal(result.cases[0]?.status, 'failed');
await verifyCampaignResultIntegrity(result);
await writeFile(new URL('wire-checkpoint.json', import.meta.url), serializeCampaignResult(result));
