import { generateTemporalScenario, getTemporalFaultDefinition } from '../temporal/generator';
import type { MissionPhase, TemporalFaultId } from '../temporal/types';
import {
  DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS,
  DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT,
  SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE,
} from './temporalParameters';
import type { CampaignProfileSpec, CampaignScenarioSpec, CampaignScenarioVariation } from './types';

export class UnsupportedTemporalCampaignProfileError extends Error {
  constructor(profile: CampaignProfileSpec) {
    super(
      `Unsupported temporal campaign profile '${profile.profileId}@${profile.profileVersion}'. ` +
        `The synthetic temporal generator supports only '${SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileId}@${SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileVersion}'.`,
    );
    this.name = 'UnsupportedTemporalCampaignProfileError';
  }
}

function requireSupportedProfile(profile: CampaignProfileSpec): void {
  if (
    profile.profileId !== SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileId ||
    profile.profileVersion !== SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileVersion
  ) {
    throw new UnsupportedTemporalCampaignProfileError(profile);
  }
}

const SUPPORTED_ONSET_PHASES = new Set<MissionPhase>([
  'ground',
  'takeoff',
  'climb',
  'cruise',
  'descent',
  'landing',
]);

function variationOnsetPhase(variation: CampaignScenarioVariation): MissionPhase {
  if (!SUPPORTED_ONSET_PHASES.has(variation.onsetPhase as MissionPhase)) {
    throw new Error(
      `Unsupported temporal campaign onset phase '${variation.onsetPhase}' in variation '${variation.variationId}'.`,
    );
  }
  return variation.onsetPhase as MissionPhase;
}

function generatorScenarioId(
  scenarioId: string,
  variation?: CampaignScenarioVariation,
): TemporalFaultId | 'nominal' {
  const requestedId = variation?.generatorScenarioId ?? scenarioId;
  if (requestedId === 'nominal') return 'nominal';
  const normalized = requestedId === 'sensor-lag' ? 'lag' : requestedId;
  if (getTemporalFaultDefinition(normalized) === undefined) {
    throw new Error(`Unsupported temporal campaign scenario '${requestedId}'.`);
  }
  return normalized as TemporalFaultId;
}

/** The campaign worker and case reader must resolve identical generation parameters. */
export function generateCampaignInput(
  startedAt: string,
  profile: CampaignProfileSpec,
  scenario: CampaignScenarioSpec,
  seed: number,
) {
  requireSupportedProfile(profile);
  const variation = scenario.variation;
  return generateTemporalScenario({
    seed,
    scenarioId: generatorScenarioId(scenario.scenarioId, variation),
    sampleCount: DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT,
    cadenceMs: DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS,
    startedAt,
    ...(variation === undefined
      ? {}
      : {
          severityScale: variation.severityScale,
          durationScale: variation.durationScale,
          onsetPhase: variationOnsetPhase(variation),
        }),
  });
}
