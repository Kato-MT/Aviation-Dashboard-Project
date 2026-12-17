import {
  builtinProblem,
  compareCampaigns,
  evaluatorPolicy,
  knownRuntime,
  measurement,
  observationProblem,
  type CaseComparison,
  type PlannedCase,
} from './compare';
import {
  attributeEpisodeTiming,
  type CampaignEpisodeTiming,
  type CampaignTimingEpisode,
} from './episodeTiming';
import { stableCampaignStringify } from './serialization';
import {
  DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS,
  DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT,
} from './defaultTemporalCampaign';
import type { CampaignCaseResult, CampaignResult } from './types';

type Episode = ReturnType<typeof attributeEpisodeTiming>['episodes'][number];
export type ActiveChange = 'Gained' | 'Lost' | 'Active in both' | 'No active hit in either';
export interface ActiveWindow {
  template: CampaignTimingEpisode;
  baseline: Episode[];
  candidate: Episode[];
  change?: ActiveChange;
  reason?: string;
}
export interface ActiveCase {
  windows: ActiveWindow[];
  reason?: string;
  nominal: boolean;
}

const equal = (a: unknown, b: unknown) => stableCampaignStringify(a) === stableCampaignStringify(b);
// First stock executor that captured v1 event times before deduplication.
const stockTimingGenerators = new Map([
  [
    '5bde20fd6a7d12e2b15b7a70e8b1ec81bece48d0832f99da0b9c178ad2d177c3',
    'd4ed9d4d4a3318edb8e6286c8770f3c91c54037b39ca444a9a5392b31ffb33e8',
  ],
]);
const tuple = (e: CampaignTimingEpisode) => [e.ruleId, e.onsetMs, e.activeEndMs, e.recoveryEndMs];

function producerProblem(report: CampaignResult) {
  const { temporalRuntimeSha256, sampleCount, cadenceMs } = report.spec.metadata;
  if (typeof temporalRuntimeSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(temporalRuntimeSha256))
    return 'Missing executor identity';
  if (!knownRuntime(temporalRuntimeSha256) && !evaluatorPolicy(report))
    return 'Missing custom evaluator policy';
  if (
    typeof sampleCount !== 'number' ||
    !Number.isSafeInteger(sampleCount) ||
    sampleCount < 1 ||
    typeof cadenceMs !== 'number' ||
    !Number.isSafeInteger(cadenceMs) ||
    cadenceMs < 1
  )
    return 'Missing or invalid sampling contract';
  if (
    knownRuntime(temporalRuntimeSha256) &&
    (sampleCount !== DEFAULT_TEMPORAL_CAMPAIGN_SAMPLE_COUNT ||
      cadenceMs !== DEFAULT_TEMPORAL_CAMPAIGN_CADENCE_MS)
  )
    return 'Sampling differs from the recorded Workbench executor';
}

function reportProblem(left: CampaignResult, right: CampaignResult) {
  const problem = producerProblem(left) ?? producerProblem(right);
  if (problem) return problem;
  if (Date.parse(left.spec.createdAt) !== Date.parse(right.spec.createdAt))
    return 'Different generator start instants';
  const a = left.spec.metadata,
    b = right.spec.metadata;
  if (a.sampleCount !== b.sampleCount || a.cadenceMs !== b.cadenceMs)
    return 'Different sample count or cadence';
  if (!equal(a.measurementDefinition ?? null, b.measurementDefinition ?? null))
    return 'Different declared measurement definition';
}

function caseProblem(
  left: CampaignResult,
  right: CampaignResult,
  row: CaseComparison,
  globalProblem: string | undefined,
) {
  const a = row.baseline,
    b = row.candidate;
  if (!a || !b) return 'Planned on one side only';
  const x = a.attempt,
    y = b.attempt;
  if (!x || !y) return 'Unattempted case';
  if (x.status === 'failed' || y.status === 'failed') return 'Contained case failure';
  if (!x.episodeTiming || !y.episodeTiming) return 'Episode timing unavailable';
  if (globalProblem) return globalProblem;
  if (!equal(a.plan.variation ?? null, b.plan.variation ?? null))
    return 'Different generator or variation settings';
  if (
    a.scenario.syntheticDurationMs !== b.scenario.syntheticDurationMs ||
    x.syntheticDurationMs !== y.syntheticDurationMs
  )
    return 'Different case duration';
  const material = (report: CampaignResult, side: PlannedCase, attempt: CampaignCaseResult) => {
    if (knownRuntime(report.spec.metadata.temporalRuntimeSha256)) {
      const expectedGenerator = stockTimingGenerators.get(
        String(report.spec.metadata.temporalRuntimeSha256),
      );
      if (!expectedGenerator)
        return 'Recorded Workbench executor did not capture this timing contract';
      if (
        attempt.inputFingerprint &&
        attempt.inputFingerprint.generatorSha256 !== expectedGenerator
      )
        return 'Versioned generator differs from the recorded Workbench executor';
      const problem = builtinProblem(side, attempt);
      if (problem) return problem;
    }
    if (!equal(measurement(side.scenario), measurement(attempt)))
      return 'Recorded opportunities or duration differ from the case declaration';
    return observationProblem(attempt);
  };
  const problem = material(left, a, x) ?? material(right, b, y);
  if (problem) return problem;
  if (!x.inputFingerprint || !y.inputFingerprint) return 'Missing versioned full-input fingerprint';
  if (!equal(x.inputFingerprint, y.inputFingerprint))
    return 'Different versioned generator or input fingerprint';
  for (const [report, side] of [
    [left, a],
    [right, b],
  ] as const) {
    const evidence = report.spec.metadata.comparisonEvidence;
    if (typeof evidence !== 'object' || evidence === null || !('caseInputSha256' in evidence))
      continue;
    const hashes = evidence.caseInputSha256;
    if (typeof hashes !== 'object' || hashes === null || Array.isArray(hashes))
      return 'Invalid additional input commitment';
    if (Object.hasOwn(hashes, side.plan.caseId) && side.inputSha256 !== x.inputFingerprint.sha256)
      return 'Additional input commitment differs from the versioned full-input digest or uses an unverified encoding';
  }
  const sameRuntime =
    left.spec.metadata.temporalRuntimeSha256 === right.spec.metadata.temporalRuntimeSha256;
  const samePolicy =
    knownRuntime(left.spec.metadata.temporalRuntimeSha256) ||
    evaluatorPolicy(left) === evaluatorPolicy(right);
  if (sameRuntime && samePolicy) {
    const retainedDiffer =
      equal(measurement(x), measurement(y)) && !equal(sorted(x.detections), sorted(y.detections));
    if (
      retainedDiffer ||
      !equal(observedEvidence(x.episodeTiming), observedEvidence(y.episodeTiming))
    )
      return 'Recorded discrepancy for the same executor, policy and input';
  }
}

const sorted = (items: unknown[]) => items.map(stableCampaignStringify).sort();
// Local episode labels and declaration order do not identify observed events.
function observedEvidence(timing: CampaignEpisodeTiming) {
  return sorted(timing.observations.map((s) => [s.ruleId, s.seriesId, sorted(s.timesMs)]));
}

function compareWindows(row: CaseComparison, caseReason: string | undefined) {
  const groups = new Map<string, ActiveWindow>();
  for (const side of ['baseline', 'candidate'] as const) {
    const timing = row[side]?.attempt?.episodeTiming;
    if (!timing) continue;
    for (const episode of attributeEpisodeTiming(timing).episodes) {
      const key = JSON.stringify(tuple(episode));
      const group = groups.get(key) ?? { template: episode, baseline: [], candidate: [] };
      group[side].push(episode);
      groups.set(key, group);
    }
  }
  const windows = [...groups.values()].sort((a, b) => {
    const x = a.template,
      y = b.template;
    return x.ruleId < y.ruleId
      ? -1
      : x.ruleId > y.ruleId
        ? 1
        : x.onsetMs - y.onsetMs ||
          x.activeEndMs - y.activeEndMs ||
          x.recoveryEndMs - y.recoveryEndMs;
  });
  for (const w of windows) {
    const a = w.baseline[0],
      b = w.candidate[0];
    if (w.baseline.length > 1 || w.candidate.length > 1)
      w.reason = 'Duplicate rule and window bounds';
    else if (!a || !b) {
      const other = (a ? row.candidate : row.baseline)?.attempt?.episodeTiming;
      w.reason = other?.episodes.some((e) => e.ruleId === w.template.ruleId)
        ? 'Different bounds or missing window for the shared rule'
        : other?.unboundedRuleIds.includes(w.template.ruleId)
          ? 'Other side has unbounded rule'
          : 'Bounded rule recorded on one side only';
    } else if (caseReason) w.reason = caseReason;
    else if ((a.firstActiveMs === null && a.uncertain) || (b.firstActiveMs === null && b.uncertain))
      w.reason = 'Active outcome withheld for unresolved observations';
    else if (a.firstActiveMs !== null)
      w.change = b.firstActiveMs !== null ? 'Active in both' : 'Lost';
    else w.change = b.firstActiveMs !== null ? 'Gained' : 'No active hit in either';
  }
  return windows;
}

export function compareActiveTiming(
  left: CampaignResult,
  right: CampaignResult,
  aligned = compareCampaigns(left, right).rows,
) {
  const globalProblem = reportProblem(left, right);
  const sides = (report: CampaignResult) => ({
    planned: report.summary.plannedCases,
    failed: report.summary.failedCases,
    unattempted: report.summary.remainingCases,
    withoutTiming: report.cases.filter((c) => c.status === 'completed' && !c.episodeTiming).length,
    bounded: report.cases.reduce((n, c) => n + (c.episodeTiming?.episodes.length ?? 0), 0),
    unbounded: report.cases.reduce(
      (n, c) => n + (c.episodeTiming?.unboundedRuleIds.length ?? 0),
      0,
    ),
  });
  const summary = {
    baseline: sides(left),
    candidate: sides(right),
    plans: aligned.length,
    sharedCompleted: 0,
    compatible: 0,
    nominal: 0,
    otherZeroExpected: 0,
    uniquePairs: 0,
    determinate: 0,
    withheldPairs: 0,
    duplicateGroups: 0,
    oneSidedGroups: 0,
    gained: 0,
    lost: 0,
    both: 0,
    neither: 0,
    caseReasons: new Map<string, number>(),
    windowReasons: new Map<string, number>(),
  };
  const cases: ActiveCase[] = aligned.map((row) => {
    const reason = caseProblem(left, right, row, globalProblem);
    const windows = compareWindows(row, reason);
    const nominal =
      !reason &&
      (row.baseline!.plan.variation?.generatorScenarioId ?? row.baseline!.plan.scenarioId) ===
        'nominal' &&
      !row.baseline!.attempt!.expectedDetections.length;
    if (
      row.baseline?.attempt?.status === 'completed' &&
      row.candidate?.attempt?.status === 'completed'
    )
      summary.sharedCompleted++;
    if (reason) summary.caseReasons.set(reason, (summary.caseReasons.get(reason) ?? 0) + 1);
    else {
      summary.compatible++;
      if (nominal) summary.nominal++;
      else if (!row.baseline!.attempt!.expectedDetections.length) summary.otherZeroExpected++;
    }
    for (const w of windows) {
      if (w.baseline.length !== 1 || w.candidate.length !== 1) {
        if (w.baseline.length > 1 || w.candidate.length > 1) summary.duplicateGroups++;
        else summary.oneSidedGroups++;
        continue;
      }
      summary.uniquePairs++;
      if (!w.change) {
        summary.withheldPairs++;
        const reason = w.reason!;
        summary.windowReasons.set(reason, (summary.windowReasons.get(reason) ?? 0) + 1);
        continue;
      }
      summary.determinate++;
      if (w.change === 'Gained') summary.gained++;
      else if (w.change === 'Lost') summary.lost++;
      else if (w.change === 'Active in both') summary.both++;
      else summary.neither++;
    }
    return { ...(reason ? { reason } : {}), windows, nominal };
  });
  return { cases, summary };
}
