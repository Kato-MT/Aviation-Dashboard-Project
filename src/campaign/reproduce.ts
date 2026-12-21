import { fingerprintTemporalInput } from './inputFingerprint';
import { stableCampaignStringify } from './serialization';
import temporalGenerator from './temporalGenerator.json';
import { generateCampaignInput } from './temporalInput';
import {
  DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT,
  DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS,
  SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE,
} from './temporalParameters';
import type { CampaignReplayCase, CampaignResult } from './types';

/** The report passed readCampaignResultFile. Resolve the selection in its own manifest. */
export function caseSignalProblem(
  report: CampaignResult,
  plan: CampaignReplayCase,
): string | undefined {
  const recorded = report.replayManifest.cases[plan.caseIndex];
  if (!recorded || stableCampaignStringify(recorded) !== stableCampaignStringify(plan))
    return 'The selected case does not belong to this report.';
  const attempt = report.cases[plan.caseIndex];
  if (!attempt) return 'This case was not attempted.';
  if (attempt.status !== 'completed')
    return 'This case failed before a completed input was recorded.';
  if (attempt.caseId !== plan.caseId) return 'The recorded attempt does not match the replay plan.';
  const fingerprint = attempt.inputFingerprint;
  if (!fingerprint) return 'The saved case has no versioned input fingerprint.';
  if (
    fingerprint.schemaVersion !== 'temporal-input.v1' ||
    !/^[a-f0-9]{64}$/.test(fingerprint.sha256)
  )
    return 'The saved input fingerprint is unsupported or malformed.';
  if (fingerprint.generatorSha256 !== temporalGenerator.sha256)
    return 'The recorded generator does not match this Workbench.';
  if (
    plan.profile.profileId !== SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileId ||
    plan.profile.profileVersion !== SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileVersion
  )
    return 'The recorded profile is unsupported by this generator.';
  const { sampleCount, cadenceMs } = report.spec.metadata;
  if (
    sampleCount !== DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT ||
    cadenceMs !== DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS ||
    attempt.syntheticDurationMs !== (sampleCount - 1) * cadenceMs
  )
    return 'The saved sample count, cadence or duration does not match the generator.';
  const scenario = report.spec.scenarios.find((s) => s.scenarioId === plan.scenarioId);
  if (
    !scenario ||
    scenario.phase !== plan.phase ||
    stableCampaignStringify(scenario.variation ?? null) !==
      stableCampaignStringify(plan.variation ?? null)
  )
    return 'The saved scenario, phase or variation does not match the replay plan.';
  return undefined;
}

/** Return samples only after independently hashing the generated input. No detector is invoked. */
export async function reproduceCaseSignal(report: CampaignResult, plan: CampaignReplayCase) {
  const problem = caseSignalProblem(report, plan);
  if (problem) throw new Error(problem);
  const scenario = report.spec.scenarios.find((s) => s.scenarioId === plan.scenarioId)!;
  const input = generateCampaignInput(report.spec.createdAt, plan.profile, scenario, plan.seed);
  const actual = await fingerprintTemporalInput(input);
  if (actual.sha256 !== report.cases[plan.caseIndex]!.inputFingerprint!.sha256)
    throw new Error('Regenerated input SHA-256 differs from the saved input fingerprint.');
  return input;
}
