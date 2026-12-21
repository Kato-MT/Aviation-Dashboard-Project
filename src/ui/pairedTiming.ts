import { attributeEpisodeTiming } from '../campaign/episodeTiming';
import {
  evaluatorPolicy,
  knownRuntime,
  type CaseComparison,
  type PlannedCase,
} from '../campaign/compare';
import type {
  ActiveCase,
  ActiveWindow,
  compareActiveTiming,
} from '../campaign/compareActiveTiming';
import type { CampaignResult } from '../campaign/types';
import { elapsed, eventList, ruleLabel, type TimingEvent } from './episodeTiming';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderActiveSummary(
  container: HTMLElement,
  s: ReturnType<typeof compareActiveTiming>['summary'],
) {
  const counts = element('dl');
  counts.className = 'comparison-facts';
  const metrics = [
    ['Gained', s.gained],
    ['Lost', s.lost],
    ['Active in both', s.both],
    ['No active hit in either', s.neither],
    ['Baseline active', s.lost + s.both + ' / ' + s.determinate],
    ['Candidate active', s.gained + s.both + ' / ' + s.determinate],
  ] as const;
  for (const [name, n] of metrics) {
    const item = element('div');
    item.append(element('dt', name), element('dd', String(n)));
    counts.append(item);
  }
  const sideCoverage = (name: string, side: typeof s.baseline) =>
    element(
      'p',
      name +
        ' · ' +
        side.planned +
        ' planned cases, ' +
        side.failed +
        ' failed, ' +
        side.unattempted +
        ' unattempted, ' +
        side.withoutTiming +
        ' completed without timing. ' +
        side.bounded +
        ' bounded episodes, ' +
        side.unbounded +
        ' unbounded expected rules.',
    );
  container.replaceChildren(
    element(
      'p',
      s.determinate +
        ' determinate paired episodes · ' +
        s.uniquePairs +
        ' unique window pairs, ' +
        s.withheldPairs +
        ' withheld. Each paired window contributes once.',
    ),
    counts,
    element(
      'p',
      s.duplicateGroups +
        ' groups with repeated rule and window bounds, and ' +
        s.oneSidedGroups +
        ' one-sided window groups outside the paired denominator.',
    ),
    element(
      'p',
      s.compatible +
        ' compatible cases / ' +
        s.plans +
        ' distinct plans · ' +
        s.sharedCompleted +
        ' completed on both sides · ' +
        s.nominal +
        ' compatible nominal controls · ' +
        s.otherZeroExpected +
        ' other compatible cases with no expected rules.',
    ),
    sideCoverage('Baseline', s.baseline),
    sideCoverage('Candidate', s.candidate),
    element(
      'p',
      'Changes describe recorded active observations only for determinate paired episodes. Recovery and after-window observations receive no active credit.',
    ),
  );
  if (s.nominal && s.nominal === s.compatible)
    container.append(element('p', 'Nominal-only comparable coverage. No paired active episodes.'));
  for (const [reason, count] of s.caseReasons)
    container.append(element('p', count + ' case(s) withheld · ' + reason));
  for (const [reason, count] of s.windowReasons)
    container.append(element('p', count + ' unique window pair(s) withheld · ' + reason));
}

function identity(label: string, report: CampaignResult, side: PlannedCase | undefined) {
  const runtime = report.spec.metadata.temporalRuntimeSha256,
    fingerprint = side?.attempt?.inputFingerprint;
  const policy = knownRuntime(runtime)
    ? 'Workbench deterministic rules'
    : (evaluatorPolicy(report) ?? 'unavailable');
  const box = element('div');
  box.append(
    element('strong', label + ' · ' + policy),
    element('p', 'Executor SHA-256 · ' + (typeof runtime === 'string' ? runtime : 'unavailable')),
    element('p', 'Generator SHA-256 · ' + (fingerprint?.generatorSha256 ?? 'unavailable')),
    element(
      'p',
      'Full input (' +
        (fingerprint?.schemaVersion ?? 'unavailable') +
        ') · ' +
        (fingerprint?.sha256 ?? 'unavailable'),
    ),
    element('p', 'Mission start · ' + report.spec.createdAt),
  );
  if (side?.inputSha256)
    box.append(element('p', 'Additional reported input SHA-256 · ' + side.inputSha256));
  return box;
}

function description(episodes: ActiveWindow['baseline'], events: TimingEvent[], rule: string) {
  if (!episodes.length) return 'no bounded window';
  if (episodes.length > 1) return episodes.length + ' indistinguishable windows';
  const e = episodes[0]!;
  if (e.firstActiveMs !== null) return 'active at ' + elapsed(e.firstActiveMs);
  if (e.firstRecoveryMs !== null)
    return (
      'recovery at ' + elapsed(e.firstRecoveryMs) + (e.uncertain ? ' · unresolved attribution' : '')
    );
  if (e.uncertain) return 'unresolved observation';
  const after = events.find((v) => v.ruleId === rule && v.position === 'after');
  return after
    ? 'no window hit · same rule after at ' + elapsed(after.timeMs) + ' (unassigned)'
    : 'no window hit';
}

export function renderActiveCase(
  active: ActiveCase,
  row: CaseComparison,
  left: CampaignResult,
  right: CampaignResult,
) {
  const box = element('section');
  box.id = 'campaign-compare-active-detail';
  box.setAttribute('aria-label', 'Selected active-window evidence');
  box.append(element('h5', 'Active-window evidence'));
  if (active.reason) box.append(element('p', 'Case withheld · ' + active.reason));
  const ids = element('details');
  ids.append(
    element('summary', 'Input and evaluator identities'),
    identity('Baseline', left, row.baseline),
    identity('Candidate', right, row.candidate),
  );
  box.append(ids);
  const timed = (side: PlannedCase | undefined) =>
    side?.attempt?.episodeTiming ? attributeEpisodeTiming(side.attempt.episodeTiming).events : [];
  const baseline = timed(row.baseline),
    candidate = timed(row.candidate);
  if (!active.windows.length)
    box.append(
      element(
        'p',
        active.nominal
          ? 'Nominal control with no expected active windows.'
          : 'No bounded expected windows recorded for this pair.',
      ),
    );
  for (const w of active.windows) {
    const t = w.template;
    const label = ruleLabel(t.ruleId, row.baseline?.attempt, row.candidate?.attempt);
    const detail = element('details');
    detail.className = 'active-window';
    detail.append(
      element(
        'summary',
        (w.change ?? 'Withheld') +
          ' · ' +
          label +
          ' · ' +
          t.onsetMs / 1000 +
          '–' +
          elapsed(t.activeEndMs) +
          ' · baseline ' +
          description(w.baseline, baseline, t.ruleId) +
          ' · candidate ' +
          description(w.candidate, candidate, t.ruleId),
      ),
    );
    detail.addEventListener('toggle', () => {
      if (!detail.open || detail.childElementCount > 1) return;
      detail.append(
        element(
          'p',
          'Rule ' +
            t.ruleId +
            ' · onset ' +
            t.onsetMs +
            ' ms · active end ' +
            t.activeEndMs +
            ' ms · recovery end ' +
            t.recoveryEndMs +
            ' ms',
        ),
      );
      if (w.reason) detail.append(element('p', w.reason));
      for (const [name, episodes, events, side] of [
        ['Baseline', w.baseline, baseline, row.baseline],
        ['Candidate', w.candidate, candidate, row.candidate],
      ] as const) {
        for (const e of episodes) {
          const exact = (v: number | null) => (v === null ? 'none confirmed' : v + ' ms');
          detail.append(
            element(
              'p',
              name +
                ' · episode ' +
                e.episodeId +
                ' · ' +
                e.outcome +
                ' · first confirmed active ' +
                exact(e.firstActiveMs) +
                ' · first confirmed recovery ' +
                exact(e.firstRecoveryMs),
            ),
          );
          if (e.uncertain)
            detail.append(
              element(
                'p',
                'Unresolved eligible observations remain. First confirmed times use only uniquely assigned observations.',
              ),
            );
          const relevant = events.filter(
            (v) => v.ruleId === t.ruleId && v.episodeIds.includes(e.episodeId),
          );
          if (relevant.length)
            detail.append(eventList(name + ' eligible events', relevant, side?.attempt));
        }
      }
    });
    box.append(detail);
  }
  for (const [name, events, attempt] of [
    ['Baseline', baseline, row.baseline?.attempt],
    ['Candidate', candidate, row.candidate?.attempt],
  ] as const) {
    const outside = events.filter(
      (e) => e.position === 'before' || e.position === 'between' || e.position === 'after',
    );
    if (outside.length)
      box.append(
        eventList(name + ' events outside same-rule windows (unassigned)', outside, attempt),
      );
  }
  return box;
}
