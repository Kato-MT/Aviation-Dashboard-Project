import type { CampaignDetection, CampaignExpectedDetection, CampaignResult } from './types';

export interface CampaignTimingEpisode {
  episodeId: string;
  ruleId: string;
  onsetMs: number;
  activeEndMs: number;
  recoveryEndMs: number;
}
export interface CampaignEpisodeTiming {
  schemaVersion: 'campaign-episode-timing.v1';
  episodes: CampaignTimingEpisode[];
  unboundedRuleIds: string[];
  observations: { seriesId: string; ruleId: string; timesMs: (number | null)[] }[];
}
// Keep the generator's frozen type-source closure independent of optional evaluator evidence.
declare module './types' {
  interface CampaignCaseResult {
    episodeTiming?: CampaignEpisodeTiming;
  }
  interface CampaignEvaluation {
    episodeTiming?: CampaignEpisodeTiming;
  }
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function identifier(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= 512;
}
function time(v: unknown, duration: number): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= duration;
}
function invalid(message: string): never {
  throw new Error('Campaign episode timing: ' + message);
}
const ordinal = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function assertEpisodeTiming(
  value: unknown,
  duration: number,
  expected: CampaignExpectedDetection[],
  retained: CampaignDetection[],
): asserts value is CampaignEpisodeTiming {
  if (
    !record(value) ||
    value.schemaVersion !== 'campaign-episode-timing.v1' ||
    !Array.isArray(value.episodes) ||
    value.episodes.length > 128 ||
    !Array.isArray(value.observations) ||
    value.observations.length > 128 ||
    !Array.isArray(value.unboundedRuleIds) ||
    value.unboundedRuleIds.length > 128
  )
    invalid('unsupported version, invalid collections or case limit exceeded.');
  const rules = new Map(expected.map((e) => [e.ruleId, e.episodeStartMs]));
  const ids = new Set<string>(),
    bounded = new Map<string, number>();
  for (const e of value.episodes) {
    if (
      !record(e) ||
      !identifier(e.episodeId) ||
      !identifier(e.ruleId) ||
      ids.has(e.episodeId) ||
      !rules.has(e.ruleId) ||
      !time(e.onsetMs, duration) ||
      !time(e.activeEndMs, duration) ||
      !time(e.recoveryEndMs, duration) ||
      e.onsetMs > e.activeEndMs ||
      e.activeEndMs > e.recoveryEndMs
    )
      invalid('invalid or duplicate episode identity, rule or endpoints.');
    ids.add(e.episodeId);
    bounded.set(e.ruleId, Math.min(bounded.get(e.ruleId) ?? Infinity, e.onsetMs));
  }
  const unbounded = new Set(value.unboundedRuleIds);
  if (
    unbounded.size !== value.unboundedRuleIds.length ||
    value.unboundedRuleIds.some((id) => !identifier(id) || !rules.has(id) || bounded.has(id))
  )
    invalid('invalid unbounded rule coverage.');
  for (const [id, onset] of rules)
    if (!unbounded.has(id) && bounded.get(id) !== onset)
      invalid('expected rule has no matching earliest onset or unavailable-boundary declaration.');
  const series = new Set<string>(),
    available = new Map<string, number>();
  let count = 0;
  for (const stream of value.observations) {
    if (
      !record(stream) ||
      !identifier(stream.seriesId) ||
      !identifier(stream.ruleId) ||
      !Array.isArray(stream.timesMs) ||
      !stream.timesMs.length
    )
      invalid('invalid observation series.');
    const key = JSON.stringify([stream.ruleId, stream.seriesId]);
    if (series.has(key)) invalid('duplicate observation series.');
    series.add(key);
    count += stream.timesMs.length;
    if (count > 4096) invalid('more than 4096 observations per case.');
    for (const t of stream.timesMs) {
      if (t !== null && !time(t, duration)) invalid('invalid observation time.');
      const obs = JSON.stringify([stream.ruleId, t]);
      available.set(obs, (available.get(obs) ?? 0) + 1);
    }
  }
  for (const d of retained) {
    const key = JSON.stringify([d.ruleId, d.detectedAtMs ?? null]),
      n = available.get(key) ?? 0;
    if (!n) invalid('retained legacy observation is absent from the complete timing evidence.');
    available.set(key, n - 1);
  }
}

export const timingPositions = [
  'active',
  'recovery',
  'before',
  'between',
  'after',
  'unrelated',
  'unknown',
  'ambiguous',
  'unbounded',
] as const;
type Position = (typeof timingPositions)[number];
type Outcome = 'active' | 'recovery-only' | 'no-window-hit' | 'indeterminate';
type TimedEpisode = CampaignTimingEpisode & {
  firstActiveMs: number | null;
  firstRecoveryMs: number | null;
  uncertain: boolean;
  activeUncertain: boolean;
  outcome: Outcome;
};
type TimedEvent = {
  seriesId: string;
  ruleId: string;
  timeMs: number | null;
  occurrence: number;
  position: Position;
  episodeIds: string[];
};
function orderTime(a: number | null, b: number | null) {
  return a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;
}

export function attributeEpisodeTiming(timing: CampaignEpisodeTiming) {
  const episodes: TimedEpisode[] = timing.episodes
    .map((e) => ({
      ...e,
      firstActiveMs: null,
      firstRecoveryMs: null,
      uncertain: false,
      activeUncertain: false,
      outcome: 'no-window-hit' as Outcome,
    }))
    .sort(
      (a, b) =>
        ordinal(a.ruleId, b.ruleId) || a.onsetMs - b.onsetMs || ordinal(a.episodeId, b.episodeId),
    );
  const events: TimedEvent[] = [];
  const unbounded = new Set(timing.unboundedRuleIds);
  for (const series of timing.observations) {
    const targets = episodes.filter((e) => e.ruleId === series.ruleId);
    const duplicate = new Map<number | null, number>();
    for (const t of series.timesMs) {
      const occurrence = (duplicate.get(t) ?? 0) + 1;
      duplicate.set(t, occurrence);
      const eligible =
        t === null ? targets : targets.filter((e) => t >= e.onsetMs && t <= e.recoveryEndMs);
      let position: Position;
      if (t === null || eligible.length > 1) {
        position = t === null ? 'unknown' : 'ambiguous';
        for (const e of eligible) {
          e.uncertain = true;
          if (t === null || t <= e.activeEndMs) e.activeUncertain = true;
        }
      } else if (eligible.length) {
        const e = eligible[0]!;
        if (t <= e.activeEndMs) {
          position = 'active';
          e.firstActiveMs = Math.min(e.firstActiveMs ?? Infinity, t);
        } else {
          position = 'recovery';
          e.firstRecoveryMs = Math.min(e.firstRecoveryMs ?? Infinity, t);
        }
      } else if (unbounded.has(series.ruleId)) position = 'unbounded';
      else if (!targets.length) position = 'unrelated';
      else if (t < targets[0]!.onsetMs) position = 'before';
      else if (targets.every((e) => e.recoveryEndMs < t)) position = 'after';
      else position = 'between';
      events.push({
        seriesId: series.seriesId,
        ruleId: series.ruleId,
        timeMs: t,
        occurrence,
        position,
        episodeIds: eligible.map((e) => e.episodeId),
      });
    }
  }
  for (const e of episodes)
    e.outcome =
      e.firstActiveMs !== null
        ? 'active'
        : e.activeUncertain
          ? 'indeterminate'
          : e.firstRecoveryMs !== null
            ? 'recovery-only'
            : e.uncertain
              ? 'indeterminate'
              : 'no-window-hit';
  events.sort(
    (a, b) =>
      orderTime(a.timeMs, b.timeMs) ||
      ordinal(a.ruleId, b.ruleId) ||
      ordinal(a.seriesId, b.seriesId) ||
      a.occurrence - b.occurrence,
  );
  return { episodes, events };
}
export function summarizeEpisodeTiming(result: CampaignResult) {
  const summary = {
    plannedCases: result.summary.plannedCases,
    timedCases: 0,
    legacyCompleted: 0,
    failedCases: result.summary.failedCases,
    unattemptedCases: result.summary.remainingCases,
    unboundedRules: 0,
    boundedEpisodes: 0,
    active: 0,
    recoveryOnly: 0,
    indeterminate: 0,
    noWindowHit: 0,
    observations: {
      active: 0,
      recovery: 0,
      before: 0,
      between: 0,
      after: 0,
      unrelated: 0,
      unknown: 0,
      ambiguous: 0,
      unbounded: 0,
    },
  };
  for (const c of result.cases) {
    if (c.status !== 'completed') continue;
    if (!c.episodeTiming) {
      summary.legacyCompleted++;
      continue;
    }
    summary.timedCases++;
    summary.unboundedRules += c.episodeTiming.unboundedRuleIds.length;
    const { episodes, events } = attributeEpisodeTiming(c.episodeTiming);
    summary.boundedEpisodes += episodes.length;
    for (const e of episodes) {
      if (e.outcome === 'active') summary.active++;
      else if (e.outcome === 'recovery-only') summary.recoveryOnly++;
      else if (e.outcome === 'indeterminate') summary.indeterminate++;
      else summary.noWindowHit++;
    }
    for (const e of events) summary.observations[e.position]++;
  }
  return summary;
}
