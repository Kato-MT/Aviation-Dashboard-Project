import { attributeEpisodeTiming, summarizeEpisodeTiming } from '../campaign/episodeTiming';
import type { CampaignCaseResult, CampaignResult } from '../campaign/types';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function firstTime(time: number | null) {
  return time === null ? 'none confirmed' : time + ' ms';
}

export function caseTiming(attempt: CampaignCaseResult | undefined) {
  const panel = element('div');
  if (!attempt || attempt.status !== 'completed' || !attempt.episodeTiming) {
    const reason = !attempt
      ? 'Case unattempted.'
      : attempt.status === 'failed'
        ? 'Case failed.'
        : 'This completed case has no recorded episode timing.';
    panel.append(element('p', 'Episode timing unavailable. ' + reason));
    return panel;
  }
  const timing = attempt.episodeTiming;
  const { episodes, events } = attributeEpisodeTiming(timing);
  if (!episodes.length) panel.append(element('p', 'No bounded expected episodes.'));
  if (timing.unboundedRuleIds.length)
    panel.append(
      element(
        'p',
        'Expected rules with unavailable bounds · ' + timing.unboundedRuleIds.join(', '),
      ),
    );
  for (const e of episodes) {
    const row = element('article');
    row.append(
      element('strong', e.episodeId + ' · ' + e.outcome),
      element(
        'p',
        e.ruleId +
          ' · onset ' +
          e.onsetMs +
          ' ms · active end ' +
          e.activeEndMs +
          ' ms · recovery end ' +
          e.recoveryEndMs +
          ' ms',
      ),
      element(
        'p',
        'First active · ' +
          firstTime(e.firstActiveMs) +
          ' · First recovery · ' +
          firstTime(e.firstRecoveryMs),
      ),
    );
    if (e.uncertain)
      row.append(
        element(
          'p',
          e.activeUncertain
            ? 'Unresolved observations could fall in the active window.'
            : 'Observations could match more than one recovery window.',
        ),
      );
    panel.append(row);
  }
  panel.append(eventList('Observed events', events, attempt));
  return panel;
}

export type TimingEvent = ReturnType<typeof attributeEpisodeTiming>['events'][number];

export function ruleLabel(rule: string, ...attempts: (CampaignCaseResult | undefined)[]) {
  for (const attempt of attempts) {
    const label = attempt?.detections.find(
      (d) => d.ruleId === rule && typeof d.details?.label === 'string' && d.details.label.trim(),
    )?.details?.label;
    if (typeof label === 'string') return label;
  }
  if (!/[._-]/.test(rule) || /\s/.test(rule)) return rule;
  const tokens = rule
    .split(/[._-]+/)
    .filter(Boolean)
    .map((word) => (/^(gps|imu|utc|gnss)$/i.test(word) ? word.toUpperCase() : word));
  const name = tokens.join(' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function elapsed(time: number | null) {
  return time === null ? 'time unknown' : time / 1000 + ' s';
}

export function eventList(title: string, events: TimingEvent[], attempt?: CampaignCaseResult) {
  if (!events.length) return element('p', 'No observed events recorded.');
  const disclosure = element('details');
  disclosure.append(element('summary', title + ' (' + events.length + ')'));
  let page = 0;
  const content = element('div'),
    pageSize = 40;
  const label = element('p');
  label.setAttribute('aria-live', 'polite');
  const previous = element('button', 'Previous events'),
    next = element('button', 'Next events');
  previous.type = next.type = 'button';
  previous.className = next.className = 'button secondary';
  const list = element('ul');
  const renderPage = () => {
    const start = page * pageSize;
    label.textContent =
      'Events ' +
      (start + 1) +
      '–' +
      Math.min(start + pageSize, events.length) +
      ' of ' +
      events.length;
    list.replaceChildren(
      ...events.slice(start, start + pageSize).map((e) => {
        const row = element('li');
        const exact = element('details');
        exact.append(
          element(
            'summary',
            ruleLabel(e.ruleId, attempt) + ' · ' + e.position + ' · ' + elapsed(e.timeMs),
          ),
          element(
            'p',
            (e.timeMs === null ? 'Time unknown' : e.timeMs + ' ms') +
              ' · ' +
              e.position +
              ' · ' +
              e.ruleId +
              ' · series ' +
              e.seriesId +
              ' · occurrence ' +
              e.occurrence +
              ' · eligible episodes ' +
              (e.episodeIds.join(', ') || 'none'),
          ),
        );
        row.append(exact);
        return row;
      }),
    );
    previous.disabled = page === 0;
    next.disabled = start + pageSize >= events.length;
  };
  previous.addEventListener('click', () => {
    page--;
    renderPage();
  });
  next.addEventListener('click', () => {
    page++;
    renderPage();
  });
  content.append(label, list);
  if (events.length > pageSize) content.append(previous, next);
  disclosure.addEventListener('toggle', () => {
    if (disclosure.open) renderPage();
  });
  disclosure.append(content);
  return disclosure;
}

export function campaignTiming(result: CampaignResult) {
  const summary = summarizeEpisodeTiming(result);
  const section = element('section');
  section.id = 'campaign-episode-timing';
  section.setAttribute('aria-labelledby', 'campaign-timing-title');
  const heading = element('h4', 'Supplemental episode timing');
  heading.id = 'campaign-timing-title';
  section.append(
    heading,
    element(
      'p',
      summary.active +
        ' / ' +
        summary.boundedEpisodes +
        ' bounded episodes with a confirmed active observation. ' +
        summary.recoveryOnly +
        ' recovery-only, ' +
        summary.indeterminate +
        ' indeterminate, ' +
        summary.noWindowHit +
        ' without a window hit.',
    ),
    element(
      'p',
      summary.timedCases +
        ' / ' +
        summary.plannedCases +
        ' planned cases with timing. ' +
        summary.legacyCompleted +
        ' completed without timing, ' +
        summary.failedCases +
        ' failed, ' +
        summary.unattemptedCases +
        ' unattempted. ' +
        summary.unboundedRules +
        ' expected rules have unavailable bounds.',
    ),
    element(
      'p',
      'Observed events · ' +
        Object.entries(summary.observations)
          .map(([position, count]) => position + ' ' + count)
          .join(' · '),
    ),
    element(
      'p',
      'Active includes onset and active end. Recovery starts after active end and includes recovery end. Times are relative to the synthetic mission start. Before, between and after describe time only. Overlapping windows and unknown times receive no credit.',
    ),
  );
  const select = element('select');
  select.id = 'campaign-timing-case';
  const label = element('label', 'Inspect timing for case');
  label.htmlFor = select.id;
  for (const plan of result.replayManifest.cases) {
    const option = element(
      'option',
      '#' + plan.caseIndex + ' · ' + plan.scenarioId + ' · seed ' + plan.seed + ' · ' + plan.phase,
    );
    option.value = String(plan.caseIndex);
    select.append(option);
  }
  const detail = element('div');
  detail.id = 'campaign-timing-detail';
  const renderCase = () => detail.replaceChildren(caseTiming(result.cases[Number(select.value)]));
  select.addEventListener('change', renderCase);
  renderCase();
  section.append(label, select, detail);
  return section;
}
