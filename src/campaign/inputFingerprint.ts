import { sha256Hex } from '../core/hash';
import type { TemporalScenario } from '../temporal/types';
import { stableCampaignStringify } from './serialization';
import temporalGenerator from './temporalGenerator.json';
import type { CampaignInputFingerprint } from './types';

export async function fingerprintTemporalInput(
  input: TemporalScenario,
): Promise<CampaignInputFingerprint> {
  return {
    schemaVersion: 'temporal-input.v1',
    generatorSha256: temporalGenerator.sha256,
    sha256: await sha256Hex(stableCampaignStringify(input)),
  };
}
