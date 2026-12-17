import { stableCampaignStringify } from './serialization';
import {
  DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS,
  DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT,
  SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE,
} from './defaultTemporalCampaign';
import {
  getTemporalFaultDefinition,
  MAX_TEMPORAL_SEED,
  TEMPORAL_DURATION_SCALE_RANGE,
  TEMPORAL_SEVERITY_SCALE_RANGE,
} from '../temporal/generator';
import type {
  CampaignCaseResult,
  CampaignExpectedDetection,
  CampaignReplayCase,
  CampaignResult,
  CampaignScenarioSpec,
} from './types';

// Only recorded builds with verified relative-time equivalence belong here.
// A future build must establish its own relative-time equivalence.
const relativeClockRuntimes = new Set([
  '3b3ab19d669ddcbe1093091b231767388dd226bc960edf15f8825d9d47375c73',
  '5b80dcbabfb84ce94630b44222fab7fbc6009853d349259b2bdffdd6f0424f6c',
  'a29db0af014b887d1579b0340a5d31d699482ec6b687cff27899931693407dcc',
  '1fbac1d9a7a3ccde995880815e89e5ad59993f3fcb67a0432599b77f0f606cce',
  '5bde20fd6a7d12e2b15b7a70e8b1ec81bece48d0832f99da0b9c178ad2d177c3',
  'a8ded70501d96c8832a9f2b6eef28b4e1b5e6b9eef0131bd1682782593c0f06c',
]);
export const knownRuntime = (value: unknown) =>
  typeof value === 'string' && relativeClockRuntimes.has(value);

export interface PlannedCase {
  plan: CampaignReplayCase;
  scenario: CampaignScenarioSpec;
  attempt: CampaignCaseResult | undefined;
  inputSha256: string | undefined;
}

export type DetectionChange = 'Gained' | 'Lost' | 'Detected in both' | 'Missed in both';
export interface CaseComparison {
  baseline: PlannedCase | undefined;
  candidate: PlannedCase | undefined;
  reason: string | undefined;
  episodes: { expected: CampaignExpectedDetection; change: DetectionChange }[];
  nominal: boolean;
  discrepancy: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

export function evaluatorPolicy(report: CampaignResult): string | undefined {
  const evidence = report.spec.metadata.comparisonEvidence;
  return record(evidence) &&
    typeof evidence.evaluatorPolicy === 'string' &&
    evidence.evaluatorPolicy.trim()
    ? evidence.evaluatorPolicy
    : undefined;
}

function indexPlans(report: CampaignResult) {
  const scenarios = new Map(report.spec.scenarios.map((s) => [s.scenarioId, s]));
  const evidence = report.spec.metadata.comparisonEvidence;
  const hashes =
    record(evidence) && record(evidence.caseInputSha256) ? evidence.caseInputSha256 : {};
  const plans = new Map<string, PlannedCase>();
  for (const [i, plan] of report.replayManifest.cases.entries()) {
    // Each local caseId includes its campaign ID; indexes depend on matrix ordering.
    const key = JSON.stringify([
      plan.profile.profileId,
      plan.profile.profileVersion,
      plan.scenarioId,
      plan.phase,
      plan.seed,
    ]);
    const hash = hashes[plan.caseId];
    plans.set(key, {
      plan,
      scenario: scenarios.get(plan.scenarioId)!,
      attempt: report.cases[i],
      inputSha256: digest(hash) ? hash : undefined,
    });
  }
  return plans;
}

function same(left: unknown, right: unknown) {
  return stableCampaignStringify(left) === stableCampaignStringify(right);
}

function provenanceProblem(
  baseline: CampaignResult,
  candidate: CampaignResult,
): string | undefined {
  const left = baseline.spec.metadata,
    right = candidate.spec.metadata;
  if (!digest(left.temporalRuntimeSha256) || !digest(right.temporalRuntimeSha256))
    return 'Missing executor identity';
  if (left.temporalRuntimeSha256 !== right.temporalRuntimeSha256)
    return 'Different executor identities';
  if (
    !knownRuntime(left.temporalRuntimeSha256) &&
    Date.parse(baseline.spec.createdAt) !== Date.parse(candidate.spec.createdAt)
  )
    return 'Different generator start instants';
  for (const key of ['sampleCount', 'cadenceMs']) {
    const value = left[key];
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value <= 0 ||
      value !== right[key]
    )
      return 'Different or missing sample count or cadence';
  }
  if (knownRuntime(left.temporalRuntimeSha256)) {
    if (
      left.sampleCount !== DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT ||
      left.cadenceMs !== DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS
    )
      return 'Sampling does not match the recorded Workbench executor';
  } else if (!evaluatorPolicy(baseline) || !evaluatorPolicy(candidate)) {
    return 'Missing evaluator policy for a custom executor';
  }
  return undefined;
}

type Measurement = Pick<
  CampaignScenarioSpec,
  'expectedDetections' | 'negativeRuleIds' | 'syntheticDurationMs'
>;
export function measurement(value: Measurement) {
  return [
    value.syntheticDurationMs,
    value.expectedDetections.map((e) => JSON.stringify([e.ruleId, e.episodeStartMs])).sort(),
    [...value.negativeRuleIds].sort(),
  ];
}

export function observationProblem(attempt: CampaignCaseResult) {
  if (
    attempt.expectedDetections.some((e) => e.episodeStartMs > attempt.syntheticDurationMs) ||
    attempt.detections.some(
      (d) => d.detectedAtMs !== undefined && d.detectedAtMs > attempt.syntheticDurationMs,
    )
  )
    return 'Expected onset or observed detection exceeds the recorded duration';
  if (attempt.matchedDetections.some((m) => m.expected.ruleId !== m.detection.ruleId))
    return 'Matched observation has a different rule ID';
  // The runner matches the first eligible observation for each unique expected rule.
  for (const expected of attempt.expectedDetections) {
    const observed = attempt.detections.find(
      (d) =>
        d.ruleId === expected.ruleId &&
        (d.detectedAtMs === undefined || d.detectedAtMs >= expected.episodeStartMs),
    );
    const reported = attempt.matchedDetections.find(
      (m) => m.expected.ruleId === expected.ruleId,
    )?.detection;
    if (!same(observed ?? null, reported ?? null))
      return 'Recorded match differs from eligible observations';
  }
  return undefined;
}

export function builtinProblem(side: PlannedCase, attempt: CampaignCaseResult) {
  const { plan, scenario } = side;
  if (
    plan.profile.profileId !== SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileId ||
    plan.profile.profileVersion !== SUPPORTED_TEMPORAL_CAMPAIGN_PROFILE.profileVersion ||
    attempt.syntheticDurationMs !==
      (DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT - 1) * DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS
  )
    return 'Profile or duration differs from the Workbench executor';
  const v = plan.variation,
    id = v?.generatorScenarioId ?? plan.scenarioId;
  if (
    plan.seed < 1 ||
    plan.seed > MAX_TEMPORAL_SEED ||
    (id === 'nominal'
      ? v !== undefined
      : !getTemporalFaultDefinition(id === 'sensor-lag' ? 'lag' : id))
  )
    return 'Unsupported Workbench generator scenario or seed';
  if (
    v &&
    (!['ground', 'takeoff', 'climb', 'cruise', 'descent', 'landing'].includes(v.onsetPhase) ||
      v.severityScale < TEMPORAL_SEVERITY_SCALE_RANGE[0] ||
      v.severityScale > TEMPORAL_SEVERITY_SCALE_RANGE[1] ||
      v.durationScale < TEMPORAL_DURATION_SCALE_RANGE[0] ||
      v.durationScale > TEMPORAL_DURATION_SCALE_RANGE[1])
  )
    return 'Unsupported Workbench fault variation';
  if (
    !same(
      measurement({ ...scenario, syntheticDurationMs: attempt.syntheticDurationMs }),
      measurement(attempt),
    )
  )
    return 'Recorded rule opportunities differ from the Workbench specification';
  return undefined;
}

function compareCase(
  baseline: PlannedCase | undefined,
  candidate: PlannedCase | undefined,
  globalProblem: string | undefined,
  builtin: boolean,
  sameStart: boolean,
): CaseComparison {
  const row: CaseComparison = {
    baseline,
    candidate,
    reason: undefined,
    episodes: [],
    nominal: false,
    discrepancy: false,
  };
  const a = baseline?.attempt,
    b = candidate?.attempt;
  if (!baseline || !candidate) row.reason = 'Planned on one side only';
  else if (!a || !b) row.reason = 'Missing an attempted case';
  else if (a.status === 'failed' || b.status === 'failed') row.reason = 'Contained case failure';
  else if (globalProblem) row.reason = globalProblem;
  else if (!same(baseline.plan.variation ?? null, candidate.plan.variation ?? null))
    row.reason = 'Different generator or variation settings';
  else if (!same(measurement(baseline.scenario), measurement(candidate.scenario)))
    row.reason = 'Different declared measurement contract';
  else if (!same(measurement(a), measurement(b)))
    row.reason = 'Different recorded measurement contract';
  else if (!builtin && (!baseline.inputSha256 || baseline.inputSha256 !== candidate.inputSha256))
    row.reason = 'Different or missing generated input hashes';
  else if (
    sameStart &&
    ((baseline.inputSha256 &&
      candidate.inputSha256 &&
      baseline.inputSha256 !== candidate.inputSha256) ||
      (a.inputFingerprint &&
        b.inputFingerprint &&
        a.inputFingerprint.sha256 !== b.inputFingerprint.sha256))
  )
    row.reason = 'Different reported hashes for the same generated input';
  else {
    row.reason =
      (builtin ? (builtinProblem(baseline, a) ?? builtinProblem(candidate, b)) : undefined) ??
      observationProblem(a) ??
      observationProblem(b);
    if (row.reason) return row;
    row.discrepancy = builtin && !same(a.detections, b.detections);
    const left = new Set(a.matchedDetections.map((m) => m.expected.ruleId));
    const right = new Set(b.matchedDetections.map((m) => m.expected.ruleId));
    row.episodes = a.expectedDetections.map((expected) => {
      const before = left.has(expected.ruleId),
        after = right.has(expected.ruleId);
      const change = before
        ? after
          ? 'Detected in both'
          : 'Lost'
        : after
          ? 'Gained'
          : 'Missed in both';
      return { expected, change };
    });
    row.nominal =
      (baseline.plan.variation?.generatorScenarioId ?? baseline.plan.scenarioId) === 'nominal' &&
      a.expectedDetections.length === 0 &&
      baseline.scenario.expectedDetections.length === 0;
  }
  return row;
}

/** Compare two reports already checked by readCampaignResultFile. No executor runs. */
export function compareCampaigns(baseline: CampaignResult, candidate: CampaignResult) {
  const left = indexPlans(baseline),
    right = indexPlans(candidate);
  const problem = provenanceProblem(baseline, candidate);
  const builtin = knownRuntime(baseline.spec.metadata.temporalRuntimeSha256);
  const sameStart = Date.parse(baseline.spec.createdAt) === Date.parse(candidate.spec.createdAt);
  const rows = [...new Set([...left.keys(), ...right.keys()])].map((key) =>
    compareCase(left.get(key), right.get(key), problem, builtin, sameStart),
  );
  const measured = rows.filter((r) => !r.reason);
  const episodes = measured.flatMap((r) => r.episodes);
  const nominal = measured.filter((r) => r.nominal);
  const positive = measured.filter((r) => r.episodes.length > 0);
  const caseChanges = { gainsOnly: 0, lossesOnly: 0, mixed: 0, unchanged: 0 };
  for (const row of positive) {
    const gain = row.episodes.some((e) => e.change === 'Gained');
    const loss = row.episodes.some((e) => e.change === 'Lost');
    if (gain && loss) caseChanges.mixed++;
    else if (gain) caseChanges.gainsOnly++;
    else if (loss) caseChanges.lossesOnly++;
    else caseChanges.unchanged++;
  }
  const alarms = nominal.map(
    (r) =>
      [
        r.baseline!.attempt!.unexpectedDetections.length,
        r.candidate!.attempt!.unexpectedDetections.length,
      ] as const,
  );
  return {
    rows,
    problem,
    relativeClock: !problem && builtin && !sameStart,
    discrepancies: measured.filter((r) => r.discrepancy).length,
    measured: measured.length,
    positiveCases: positive.length,
    caseChanges,
    otherZeroExpected: measured.length - positive.length - nominal.length,
    shared: rows.filter((r) => r.baseline && r.candidate).length,
    bothCompleted: rows.filter(
      (r) =>
        r.baseline?.attempt?.status === 'completed' && r.candidate?.attempt?.status === 'completed',
    ).length,
    opportunities: episodes.length,
    gained: episodes.filter((e) => e.change === 'Gained').length,
    lost: episodes.filter((e) => e.change === 'Lost').length,
    bothDetected: episodes.filter((e) => e.change === 'Detected in both').length,
    bothMissed: episodes.filter((e) => e.change === 'Missed in both').length,
    nominal: {
      pairs: nominal.length,
      baselineCases: alarms.filter(([a]) => a > 0).length,
      candidateCases: alarms.filter(([, b]) => b > 0).length,
      baselineAlarms: alarms.reduce((n, [a]) => n + a, 0),
      candidateAlarms: alarms.reduce((n, [, b]) => n + b, 0),
      introduced: alarms.filter(([a, b]) => !a && b).length,
      removed: alarms.filter(([a, b]) => a && !b).length,
      both: alarms.filter(([a, b]) => a && b).length,
      quiet: alarms.filter(([a, b]) => !a && !b).length,
    },
  };
}
