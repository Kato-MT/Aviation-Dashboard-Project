import Chart from 'chart.js/auto';
import { caseSignalProblem, reproduceCaseSignal } from '../campaign/reproduce';
import type { PlannedCase, CaseComparison } from '../campaign/compare';
import type { CampaignDetection, CampaignResult } from '../campaign/types';
import { getTemporalFaultDefinition } from '../temporal/generator';
import type { TemporalScenario, TemporalSensorId } from '../temporal/types';
import { byId, setText } from './dom';

interface Source {
  name: string;
  fileSha256: string;
  result: CampaignResult;
}
const channels: Record<TemporalSensorId, [string, string]> = {
  indicatedAirspeed: ['Indicated airspeed', 'kt'],
  gpsGroundSpeed: ['GPS ground speed', 'kt'],
  barometricAltitude: ['Barometric altitude', 'ft'],
  gpsAltitude: ['GPS altitude', 'ft'],
  inertialVerticalRate: ['Inertial vertical rate', 'ft/min'],
  barometricVerticalRate: ['Barometric vertical rate', 'ft/min'],
  fuelQuantity: ['Fuel quantity', '%'],
  fuelFlow: ['Fuel flow', 'generator units'],
  vibration: ['Vibration', 'g'],
};

function paragraph(text: string) {
  const node = document.createElement('p');
  node.textContent = text;
  return node;
}

function recordedEvents(
  attempt: NonNullable<PlannedCase['attempt']>,
  input: TemporalScenario,
  seek: (index: number) => void,
) {
  const container = byId('campaign-signal-events');
  container.replaceChildren();
  function add(text: string, time?: number, detection?: CampaignDetection) {
    const item = document.createElement('li');
    item.append(
      document.createTextNode(
        text + (time === undefined ? ' · time unavailable' : ' · ' + time + ' ms'),
      ),
    );
    if (time !== undefined && time <= (input.samples.length - 1) * input.cadenceMs) {
      const index = Math.round(time / input.cadenceMs);
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.className = 'button quiet';
      jump.textContent = (time === index * input.cadenceMs ? 'Sample ' : 'Nearest sample ') + index;
      jump.addEventListener('click', () => seek(index));
      item.append(jump);
    } else if (time !== undefined) item.append(' · outside the input window');
    if (detection?.details || detection?.confidence !== undefined) {
      const details = document.createElement('details'),
        summary = document.createElement('summary');
      summary.textContent = 'Saved observation details';
      details.append(summary);
      details.addEventListener('toggle', () => {
        if (details.open && details.childElementCount === 1) {
          const pre = document.createElement('pre');
          pre.textContent = JSON.stringify(detection, null, 2);
          details.append(pre);
        }
      });
      item.append(details);
    }
    container.append(item);
  }
  for (const match of attempt.matchedDetections)
    add(
      'Matched ' +
        match.detection.ruleId +
        ' · expected onset ' +
        match.expected.episodeStartMs +
        ' ms',
      match.detection.detectedAtMs,
      match.detection,
    );
  for (const d of attempt.unexpectedDetections) add('Unexpected ' + d.ruleId, d.detectedAtMs, d);
  for (const e of attempt.missingDetections)
    add('Missed ' + e.ruleId + ' · expected onset', e.episodeStartMs);
  if (!container.childElementCount) {
    const item = document.createElement('li');
    item.textContent = 'No detector events or missed expected rules in the saved case.';
    container.append(item);
  }
}

export function bindCampaignSignals() {
  const dialog = byId<HTMLDialogElement>('campaign-signal-view');
  const body = byId('campaign-signal-content'),
    back = byId<HTMLButtonElement>('campaign-signal-return');
  const sample = byId<HTMLInputElement>('campaign-signal-sample'),
    sensor = byId<HTMLSelectElement>('campaign-signal-sensor');
  let generation = 0,
    chart: Chart<'line', (number | null)[], number> | undefined;
  for (const [id, [name, unit]] of Object.entries(channels)) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = `${name} (${unit})`;
    sensor.append(option);
  }

  function clear() {
    generation++;
    body.hidden = true;
    chart?.destroy();
    chart = undefined;
    sample.oninput = null;
    sensor.onchange = null;
    byId('campaign-signal-events').replaceChildren();
    byId('campaign-signal-provenance').replaceChildren();
    for (const id of ['case', 'reading', 'timeline', 'detector'])
      setText('campaign-signal-' + id, '');
  }
  back.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (!dialog.open) clear();
  });

  function render(input: TemporalScenario, side: PlannedCase, source: Source) {
    const attempt = side.attempt!,
      certificate = attempt.inputFingerprint!,
      v = side.scenario.variation;
    sensor.value =
      getTemporalFaultDefinition(input.scenarioId)?.targetSensors[0] ?? 'barometricAltitude';
    sample.max = String(input.samples.length - 1);
    sample.value = '0';
    setText(
      'campaign-signal-case',
      `${side.plan.scenarioId} · ${side.plan.phase} · seed ${input.seed} · ${side.plan.profile.profileId}@${side.plan.profile.profileVersion}`,
    );
    const timeline = input.faultTimeline;
    setText(
      'campaign-signal-timeline',
      timeline
        ? `Generated fault timeline · onset index ${timeline.onsetIndex} · active through ${timeline.activeEndIndex} · recovery through ${timeline.recoveryEndIndex}.`
        : 'Nominal input · no generated fault timeline.',
    );
    setText(
      'campaign-signal-detector',
      'Observations saved in ' + source.name + '. No detectors were rerun.',
    );
    const runtime = source.result.spec.metadata.temporalRuntimeSha256;
    const provenance = [
      'Local file · ' + source.name,
      'File SHA-256 · ' + source.fileSha256,
      'Run ID · ' + source.result.runId,
      'Case ID · ' + attempt.caseId,
      'Spec SHA-256 · ' + source.result.replayManifest.specSha256,
      'Recorded detector executor SHA-256 · ' +
        (typeof runtime === 'string' ? runtime : 'not recorded'),
      'Generator SHA-256 · ' + certificate.generatorSha256,
      'Verified input SHA-256 · ' + certificate.sha256,
      'Input fingerprint format · ' + certificate.schemaVersion,
      'Start instant · ' + input.startedAt,
      `Sampling · ${input.samples.length} samples · ${input.cadenceMs} ms cadence · ${attempt.syntheticDurationMs} ms duration`,
      'Generator scenario · ' + input.scenarioId,
      v
        ? `Variation · ${v.variationId} · severity ×${v.severityScale} · duration ×${v.durationScale} · onset ${v.onsetPhase}`
        : 'Variation · none recorded',
    ];
    byId('campaign-signal-provenance').replaceChildren(...provenance.map(paragraph));
    function seek(index: number) {
      sample.value = String(index);
      const point = input.samples[index]!,
        key = sensor.value as TemporalSensorId,
        [name, unit] = channels[key],
        reading = point.measurements[key];
      const faults =
        point.faultLabels.map((l) => l.faultId + ' ' + l.lifecycle).join(', ') || 'none';
      setText(
        'campaign-signal-reading',
        `Sample index ${index} / ${input.samples.length - 1} · ${point.timestamp} · elapsed ${index * input.cadenceMs} ms · ${name} ${reading === null ? 'missing' : reading + ' ' + unit} · quality ${point.quality[key]} · phase ${point.phaseTruth} · fault labels ${faults}`,
      );
      chart?.draw();
    }
    function channel() {
      const key = sensor.value as TemporalSensorId,
        [name, unit] = channels[key];
      if (!chart) return;
      const series = chart.data.datasets[0]!;
      series.label = name + ' (' + unit + ')';
      series.data = input.samples.map((p) => p.measurements[key]);
      chart.update('none');
      seek(Number(sample.value));
    }
    body.hidden = false;
    const style = getComputedStyle(dialog);
    const tickColor = style.getPropertyValue('--muted').trim(),
      gridColor = style.getPropertyValue('--line').trim();
    chart = new Chart(byId<HTMLCanvasElement>('campaign-signal-chart'), {
      type: 'line',
      data: {
        labels: input.samples.map((p) => p.sampleIndex),
        datasets: [
          {
            label: '',
            data: [],
            borderColor: '#83bde3',
            borderWidth: 2,
            pointRadius: 0,
            spanGaps: false,
            tension: 0,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            title: { display: true, text: 'Sample index', color: tickColor },
            ticks: { maxTicksLimit: 9, color: tickColor },
            grid: { color: gridColor },
          },
          y: { ticks: { maxTicksLimit: 6, color: tickColor }, grid: { color: gridColor } },
        },
      },
      plugins: [
        {
          id: 'selectedSample',
          afterDatasetsDraw(c) {
            const x = c.scales.x!.getPixelForValue(Number(sample.value)),
              { ctx, chartArea } = c;
            ctx.save();
            ctx.strokeStyle = '#e7ebee';
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(x, chartArea.top);
            ctx.lineTo(x, chartArea.bottom);
            ctx.stroke();
            ctx.restore();
          },
        },
      ],
    });
    recordedEvents(attempt, input, seek);
    sample.oninput = () => seek(Number(sample.value));
    sensor.onchange = channel;
    channel();
  }
  async function open(label: string, source: Source, side: PlannedCase) {
    clear();
    const revision = generation;
    setText('campaign-signal-title', label + ' case signal');
    setText('campaign-signal-status', 'Regenerating the selected input and checking its SHA-256…');
    dialog.showModal();
    try {
      const input = await reproduceCaseSignal(source.result, side.plan);
      if (generation !== revision || !dialog.open) return;
      render(input, side, source);
      setText(
        'campaign-signal-status',
        'Regenerated signal verified against the saved input SHA-256.',
      );
    } catch (error) {
      if (generation !== revision || !dialog.open) return;
      clear();
      setText(
        'campaign-signal-status',
        'Signal unavailable. ' +
          (error instanceof Error ? error.message : 'The input could not be reproduced.'),
      );
    }
  }
  return (row: CaseComparison, baseline: Source, candidate: Source) => {
    if (dialog.open) dialog.close();
    clear();
    for (const [id, label, side, source] of [
      ['baseline', 'Baseline', row.baseline, baseline],
      ['candidate', 'Candidate', row.candidate, candidate],
    ] as const) {
      const button = byId<HTMLButtonElement>('campaign-signal-' + id);
      const reason = side
        ? caseSignalProblem(source.result, side.plan)
        : 'This case was not planned on this side.';
      button.disabled = Boolean(reason);
      setText('campaign-signal-' + id + '-reason', reason ?? '');
      button.onclick = side && !reason ? () => void open(label, source, side) : null;
    }
  };
}
