import {
  compareCampaigns,
  evaluatorPolicy,
  type CaseComparison,
  type PlannedCase,
} from '../campaign/compare';
import { readCampaignResultFile } from '../campaign/serialization';
import { byId, setText } from './dom';
import { bindCampaignSignals } from './campaignSignal';
import { caseTiming } from './episodeTiming';
import { compareActiveTiming, type ActiveCase } from '../campaign/compareActiveTiming';
import { renderActiveCase, renderActiveSummary } from './pairedTiming';

type Source = Awaited<ReturnType<typeof readCampaignResultFile>> & { name: string };

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function status(side: PlannedCase | undefined) {
  return side ? (side.attempt?.status ?? 'unattempted') : 'not planned';
}

function evidenceSide(label: string, side: PlannedCase | undefined) {
  const box = element('div');
  box.append(element('h5', label + ' · ' + status(side)));
  if (!side) return box;
  const { plan, scenario, attempt } = side;
  box.append(element('p', 'Case ID · ' + plan.caseId));
  const variation = plan.variation;
  box.append(
    element(
      'p',
      variation
        ? `Generator ${variation.generatorScenarioId} · ${variation.variationId} · severity ×${variation.severityScale} · duration ×${variation.durationScale} · onset ${variation.onsetPhase}`
        : 'Generator scenario · ' + plan.scenarioId,
    ),
  );
  if (side.inputSha256) box.append(element('p', 'Reported input SHA-256 · ' + side.inputSha256));
  if (attempt?.inputFingerprint)
    box.append(element('p', 'Versioned input SHA-256 · ' + attempt.inputFingerprint.sha256));
  const expected = attempt?.expectedDetections ?? scenario.expectedDetections;
  box.append(
    element(
      'p',
      `Declared duration ${scenario.syntheticDurationMs} ms${attempt ? ' · recorded ' + attempt.syntheticDurationMs + ' ms' : ''}`,
    ),
  );
  if (expected.length)
    box.append(
      element(
        'p',
        'Expected · ' + expected.map((e) => `${e.ruleId} at ${e.episodeStartMs} ms`).join(', '),
      ),
    );
  const negatives = attempt?.negativeRuleIds ?? scenario.negativeRuleIds;
  box.append(element('p', 'Declared negatives · ' + (negatives.join(', ') || 'none')));
  box.append(element('h6', 'Supplemental episode timing'), caseTiming(attempt));
  if (!attempt) return box;
  if (attempt.error) {
    box.append(element('p', attempt.error.name + ' · ' + attempt.error.message));
    return box;
  }
  const observations = element('ul');
  for (const match of attempt.matchedDetections) {
    const detection = match.detection;
    observations.append(
      element(
        'li',
        `Matched ${detection.ruleId} · ${detection.detectedAtMs === undefined ? 'time unavailable' : detection.detectedAtMs + ' ms'}${match.timeToDetectionMs === undefined ? '' : ' · delay ' + match.timeToDetectionMs + ' ms'}`,
      ),
    );
  }
  for (const detection of attempt.unexpectedDetections) {
    observations.append(
      element(
        'li',
        `Unexpected ${detection.ruleId} · ${detection.detectedAtMs === undefined ? 'time unavailable' : detection.detectedAtMs + ' ms'}`,
      ),
    );
  }
  for (const missed of attempt.missingDetections)
    observations.append(
      element('li', `Missed ${missed.ruleId} · onset ${missed.episodeStartMs} ms`),
    );
  if (observations.childElementCount) box.append(observations);
  else box.append(element('p', 'No detections recorded.'));
  return box;
}

function caseLabel(row: CaseComparison) {
  const { plan } = (row.baseline ?? row.candidate)!;
  return `${plan.scenarioId} · ${plan.phase} · seed ${plan.seed} · ${plan.profile.profileId}@${plan.profile.profileVersion}`;
}

function renderCase(row: CaseComparison, active: ActiveCase, baseline: Source, candidate: Source) {
  const sides = element('div');
  sides.className = 'comparison-sides';
  sides.append(evidenceSide('Baseline', row.baseline), evidenceSide('Candidate', row.candidate));
  const panel = byId('campaign-compare-detail');
  panel.replaceChildren(element('h4', caseLabel(row)));
  if (row.discrepancy)
    panel.append(
      element('p', 'Recorded detections differ under the same deterministic Workbench executor.'),
    );
  if (row.reason) panel.append(element('p', 'Legacy first-onset outcome withheld · ' + row.reason));
  else {
    const changes = element('ul');
    for (const { expected, change } of row.episodes)
      changes.append(
        element('li', `${change} · ${expected.ruleId} · onset ${expected.episodeStartMs} ms`),
      );
    if (row.nominal)
      panel.append(
        element(
          'p',
          `Nominal unexpected detections · baseline ${row.baseline!.attempt!.unexpectedDetections.length} · candidate ${row.candidate!.attempt!.unexpectedDetections.length}`,
        ),
      );
    if (changes.childElementCount) panel.append(changes);
  }
  panel.append(renderActiveCase(active, row, baseline.result, candidate.result), sides);
}

function provenance(label: string, source: Source) {
  const { result } = source,
    meta = result.spec.metadata;
  const box = element('div');
  box.append(element('h5', label + ' · ' + source.name));
  for (const [key, value] of [
    ['Run ID', result.runId],
    ['Campaign ID', result.campaignId],
    ['Status', result.status],
    ['Start instant', result.spec.createdAt],
    ['File SHA-256', source.fileSha256],
    ['Spec SHA-256', result.replayManifest.specSha256],
    ['Reported executor SHA-256', meta.temporalRuntimeSha256],
    ['Checkpoint SHA-256', result.checkpoint?.contentSha256],
    ['Samples', meta.sampleCount],
    ['Cadence (ms)', meta.cadenceMs],
    ['Reported evaluator policy', evaluatorPolicy(result)],
  ])
    box.append(
      element(
        'p',
        key +
          ' · ' +
          (typeof value === 'string' || typeof value === 'number' ? value : 'not recorded'),
      ),
    );
  return box;
}

function coverage(label: string, source: Source) {
  const { summary } = source.result;
  return element(
    'p',
    `${label} · ${source.name} · ${source.result.status} · ${summary.attemptedCases} / ${summary.plannedCases} attempted · ${summary.completedCases} completed · ${summary.failedCases} failed · ${summary.remainingCases} unattempted`,
  );
}

function facts(entries: [string, string | number][]) {
  const list = element('dl');
  list.className = 'comparison-facts';
  for (const [label, value] of entries) {
    const item = element('div');
    item.append(element('dt', label), element('dd', String(value)));
    list.append(item);
  }
  return list;
}

function renderPair(
  baseline: Source,
  candidate: Source,
  selectSignal: ReturnType<typeof bindCampaignSignals>,
) {
  const comparison = compareCampaigns(baseline.result, candidate.result);
  const active = compareActiveTiming(baseline.result, candidate.result, comparison.rows);
  renderActiveSummary(byId('campaign-compare-active'), active.summary);
  const { rows, shared, bothCompleted, measured, opportunities, nominal } = comparison;
  const reasons = new Map<string, number>();
  for (const { reason } of rows) if (reason) reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
  const summary = byId('campaign-compare-coverage');
  summary.replaceChildren(
    coverage('Baseline', baseline),
    coverage('Candidate', candidate),
    element(
      'p',
      'Gained, lost, detected and missed use the legacy first-onset match. Inspect each case for supplemental active and recovery timing.',
    ),
    element(
      'p',
      `${shared} shared plans / ${rows.length} distinct planned cases · ${bothCompleted} completed on both sides · ${measured} comparable completed pairs.`,
    ),
    element(
      'p',
      `Baseline-only plans ${baseline.result.summary.plannedCases - shared} · candidate-only plans ${candidate.result.summary.plannedCases - shared}.`,
    ),
  );
  if (comparison.problem)
    summary.append(
      element('p', 'Legacy first-onset outcome comparison withheld · ' + comparison.problem),
    );
  if (comparison.relativeClock)
    summary.append(
      element(
        'p',
        'Absolute start times differ. Cases use relative mission time under the recorded Workbench executor.',
      ),
    );
  if (comparison.discrepancies)
    summary.append(
      element(
        'p',
        `${comparison.discrepancies} paired cases have a recorded detection discrepancy under the same deterministic executor.`,
      ),
    );
  if (measured && measured < rows.length)
    summary.append(
      element('p', 'Partial coverage. Outcomes apply only to the comparable completed pairs.'),
    );
  if (measured && measured === nominal.pairs)
    summary.append(
      element('p', 'Nominal-only coverage. This pair measures false alarms on controls.'),
    );
  if (comparison.otherZeroExpected)
    summary.append(
      element(
        'p',
        `${comparison.otherZeroExpected} comparable non-nominal cases have no expected rules.`,
      ),
    );
  for (const [reason, count] of reasons) {
    if (reason !== comparison.problem && reason !== 'Planned on one side only')
      summary.append(element('p', `${reason} · ${count} / ${rows.length} planned cases`));
  }
  const episodes = byId('campaign-compare-episodes');
  if (!opportunities)
    episodes.replaceChildren(element('p', 'No comparable expected rule opportunities.'));
  else {
    const counts = comparison.caseChanges;
    episodes.replaceChildren(
      element('p', `${opportunities} paired expected rule opportunities`),
      facts([
        ['Gained', comparison.gained],
        ['Lost', comparison.lost],
        ['Detected in both', comparison.bothDetected],
        ['Missed in both', comparison.bothMissed],
        ['Baseline detections', `${comparison.bothDetected + comparison.lost} / ${opportunities}`],
        [
          'Candidate detections',
          `${comparison.bothDetected + comparison.gained} / ${opportunities}`,
        ],
      ]),
      element('p', `${comparison.positiveCases} paired cases with expected rules`),
      facts([
        ['Cases with gains only', counts.gainsOnly],
        ['Cases with losses only', counts.lossesOnly],
        ['Cases with both gains and losses', counts.mixed],
        ['Unchanged cases', counts.unchanged],
      ]),
    );
  }
  const controls = byId('campaign-compare-nominal');
  if (!nominal.pairs)
    controls.replaceChildren(element('p', 'No comparable completed nominal cases.'));
  else
    controls.replaceChildren(
      element('p', `Paired nominal cases · ${nominal.pairs}`),
      facts([
        ['Baseline cases with an alarm', `${nominal.baselineCases} / ${nominal.pairs}`],
        ['Candidate cases with an alarm', `${nominal.candidateCases} / ${nominal.pairs}`],
        ['Baseline unexpected detections', nominal.baselineAlarms],
        ['Candidate unexpected detections', nominal.candidateAlarms],
        ['Cases with an introduced alarm', nominal.introduced],
        ['Cases with a removed alarm', nominal.removed],
        ['Alarmed in both', nominal.both],
        ['Quiet in both', nominal.quiet],
      ]),
    );
  byId('campaign-compare-provenance').replaceChildren(
    provenance('Baseline', baseline),
    provenance('Candidate', candidate),
  );
  const select = byId<HTMLSelectElement>('campaign-compare-case');
  const groups = [
    'Changed expected detections',
    'Changed nominal alarms',
    'Other comparable cases',
    'Withheld or one-sided cases',
  ].map((label) => {
    const group = element('optgroup');
    group.label = label;
    return group;
  });
  for (const [i, row] of rows.entries()) {
    const outcomes = new Set(row.episodes.map((e) => e.change));
    const gained = outcomes.has('Gained'),
      lost = outcomes.has('Lost');
    const baselineAlarms = row.baseline?.attempt?.unexpectedDetections.length ?? 0;
    const candidateAlarms = row.candidate?.attempt?.unexpectedDetections.length ?? 0;
    let group = groups[2]!,
      label = row.nominal ? 'Nominal control' : [...outcomes].join(', ') || 'No expected rules';
    if (row.reason) {
      group = groups[3]!;
      label = `${row.reason} (baseline ${status(row.baseline)}, candidate ${status(row.candidate)})`;
    } else if (gained || lost) {
      group = groups[0]!;
      label = gained && lost ? 'Gained and lost' : gained ? 'Gained' : 'Lost';
    } else if (row.nominal && baselineAlarms !== candidateAlarms) {
      group = groups[1]!;
      label = `Alarms ${baselineAlarms} → ${candidateAlarms}`;
    }
    const changes = new Set(active.cases[i]!.windows.map((w) => w.change));
    const activeChange = changes.has('Gained') || changes.has('Lost');
    if (activeChange) {
      group = groups[0]!;
      label =
        'Active ' +
        [changes.has('Gained') ? 'gain' : '', changes.has('Lost') ? 'loss' : '']
          .filter(Boolean)
          .join(' and ') +
        ' · Legacy ' +
        label;
    }
    const option = element('option', label + ' · ' + caseLabel(row));
    option.value = String(i);
    group.append(option);
  }
  select.replaceChildren(...groups.filter((g) => g.childElementCount));
  const inspect = () => {
    const row = rows[Number(select.value)]!;
    renderCase(row, active.cases[Number(select.value)]!, baseline, candidate);
    selectSignal(row, baseline, candidate);
  };
  select.onchange = inspect;
  inspect();
  byId('campaign-compare-result').hidden = false;
}

async function source(label: string, file: File): Promise<Source> {
  try {
    return { ...(await readCampaignResultFile(file)), name: file.name };
  } catch (error) {
    throw new Error(
      `${label} file ${file.name} · ${error instanceof Error ? error.message : 'File could not be read.'}`,
      { cause: error },
    );
  }
}

export function bindCampaignComparison() {
  const selectSignal = bindCampaignSignals();
  const baseline = byId<HTMLInputElement>('campaign-compare-baseline');
  const candidate = byId<HTMLInputElement>('campaign-compare-candidate');
  const button = byId<HTMLButtonElement>('campaign-compare-run');
  let generation = 0;
  for (const input of [baseline, candidate])
    input.addEventListener('change', () => {
      generation++;
      button.disabled = !baseline.files?.[0] || !candidate.files?.[0];
      setText(
        'campaign-compare-status',
        button.disabled ? '' : 'Ready to compare the selected files.',
      );
    });
  button.addEventListener('click', async () => {
    const a = baseline.files?.[0],
      b = candidate.files?.[0];
    if (!a || !b) return;
    const request = ++generation;
    button.disabled = true;
    setText('campaign-compare-status', 'Checking both local reports…');
    try {
      const [left, right] = await Promise.all([source('Baseline', a), source('Candidate', b)]);
      if (request !== generation) return;
      renderPair(left, right, selectSignal);
      setText('campaign-compare-status', 'Opened both reports locally.');
    } catch (error) {
      if (request === generation)
        setText(
          'campaign-compare-status',
          'Could not compare reports. ' +
            (error instanceof Error ? error.message : 'Unknown error.'),
        );
    } finally {
      if (request === generation) button.disabled = false;
    }
  });
}
