import Chart from 'chart.js/auto';
import type { ChartDataset, Plugin } from 'chart.js';
import { profileMeasurement, quarantineBreaks } from '../core/measurement';
import type { DetectionProfile, Finding, TelemetryRun, TelemetrySample } from '../core/types';
import {
  displayUnit,
  monitorChannels,
  monitorDefinition,
  type MonitorChannel,
} from './monitorMeasurements';

import {
  elapsedAxis,
  intervalLimit,
  monitorPoints,
  sourceClock,
  type MonitorAxis,
  type SourceClock,
  type TracePoint,
} from './monitorTrace';
import { byId, setText } from './dom';
import { addIntervalComparison } from './intervalMeasurements';

export { monitorPoints } from './monitorTrace';

interface SourceTrace {
  samples: TelemetrySample[];
  findingIndices: Map<string, Set<number>>;
  series: Partial<Record<MonitorAxis, Map<MonitorChannel, ReturnType<typeof monitorPoints>>>>;
  clock?: SourceClock;
}

const COLORS = { altitude: '#78b69a', speed: '#76add5', fuel: '#d7ac5d' };
const seconds = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });

function displayTimestamp(sample: TelemetrySample): string {
  return sample.originalTimestamp ?? sample.timestamp;
}

export class TelemetryCharts {
  private readonly charts = new Map<MonitorChannel, Chart<'line', TracePoint[]>>();
  private readonly sources = new Map<string, SourceTrace>();
  private samples: readonly TelemetrySample[] = [];
  private positions: number[] = [];
  private breaks = new Set<number>();
  private profile?: DetectionProfile;
  private source: SourceTrace | undefined;
  private intervalSource: SourceTrace | undefined;
  private canSaveBookmark = false;
  private position = 0;
  private index = 0;
  private axis: MonitorAxis = 'order';

  constructor() {
    for (const channel of monitorChannels) this.create(channel);
    const disclosure = byId<HTMLDetailsElement>('monitor-intervals');
    const summary = disclosure.querySelector('summary')!;
    // Native toggle is asynchronous. Prepare the buttons before an immediate Tab.
    const prepareIntervals = () => this.renderIntervals();
    summary.addEventListener('focus', prepareIntervals);
    summary.addEventListener('click', prepareIntervals);
    disclosure.addEventListener('toggle', () => {
      if (disclosure.open) this.renderIntervals();
    });
    const control = byId<HTMLSelectElement>('monitor-axis');
    control.addEventListener('change', () => {
      this.useAxis(control.value === 'elapsed' ? 'elapsed' : 'order');
      this.setCursor(this.index);
    });
  }

  get axisMode(): MonitorAxis {
    return this.axis;
  }

  /** Select the axis before drawing the requested original record. */
  useAxis(axis: MonitorAxis): void {
    if (this.axis !== axis) this.source = undefined;
    this.axis = axis;
    byId<HTMLSelectElement>('monitor-axis').value = axis;
  }

  setRun(
    run: TelemetryRun,
    findings: readonly Finding[],
    profile: DetectionProfile,
    canSaveBookmark: boolean,
  ): void {
    this.clear();
    this.canSaveBookmark = canSaveBookmark;
    this.profile = profile;
    this.samples = run.samples;
    this.breaks = quarantineBreaks(run);
    for (const sample of run.samples) {
      const source = this.sources.get(sample.sourceId) ?? {
        samples: [],
        findingIndices: new Map<string, Set<number>>(),
        series: {},
      };
      this.positions.push(source.samples.length);
      source.samples.push(sample);
      this.sources.set(sample.sourceId, source);
    }
    const ruleChannels = new Map(
      profile.rules.filter((rule) => rule.enabled).map((rule) => [rule.id, rule.channel]),
    );
    for (const finding of findings) {
      if (
        finding.origin !== 'rule-engine' ||
        finding.sampleIndex === undefined ||
        !finding.channel ||
        ruleChannels.get(finding.ruleId) !== finding.channel
      )
        continue;
      const source = this.sources.get(finding.sourceId);
      if (!source) continue;
      const indices = source.findingIndices.get(finding.channel) ?? new Set<number>();
      indices.add(finding.sampleIndex);
      source.findingIndices.set(finding.channel, indices);
    }
    byId<HTMLSelectElement>('monitor-axis').disabled = run.samples.length === 0;
  }

  setCursor(index: number): void {
    const sample = this.samples[index];
    if (!sample || !this.profile) return;
    const source = this.sources.get(sample.sourceId)!;
    this.index = index;
    this.position = this.positions[index]!;
    const geometry = (source.clock ??= sourceClock(source.samples, this.profile, this.breaks));
    const clock = this.axis === 'elapsed' ? geometry : undefined;
    const positionText = byId('monitor-clock-position');
    positionText.hidden = !clock;
    if (clock) {
      const previous = source.samples[this.position - 1];
      const delta = previous ? (sample.timestampMs - previous.timestampMs) / 1000 : undefined;
      positionText.textContent =
        `Source observation ${this.position + 1} · ${seconds.format((sample.timestampMs - clock.origin) / 1000)} s from origin` +
        (delta === undefined ? '' : ` · previous interval ${seconds.format(delta)} s`);
    } else if (positionText.textContent) positionText.textContent = '';
    if (this.source !== source) {
      this.source = source;
      if (byId<HTMLDetailsElement>('monitor-intervals').open) this.renderIntervals();
      const series = (source.series[this.axis] ??= new Map(
        monitorChannels.map((channel) => {
          const definition = monitorDefinition(this.profile!, channel);
          return [
            channel,
            monitorPoints(
              source.samples,
              definition,
              geometry.breaks,
              undefined,
              source.findingIndices.get(definition.channel),
              clock,
            ),
          ];
        }),
      ));
      const unit = clock && elapsedAxis(clock.max - clock.min);
      setText(
        'monitor-clock-status',
        (clock
          ? `Source ${sample.sourceId} · origin ${displayTimestamp(source.samples[0]!)}. Offsets use normalized milliseconds. `
          : 'Each step is one accepted observation from the selected source. ') +
          (geometry.maxStepMs === undefined
            ? 'No profile cadence. Points only.'
            : `Line breaks above ${seconds.format(geometry.maxStepMs / 1000)} s: ${geometry.longSteps}.`) +
          (geometry.equalSteps
            ? ` Adjacent pairs at the same normalized millisecond: ${geometry.equalSteps}.` +
              (clock ? ' These observations share a position.' : '')
            : '') +
          (geometry.backwardSteps
            ? ` Backward steps: ${geometry.backwardSteps}.` +
              (clock ? ' Clock segments may overlap.' : '')
            : '') +
          (clock && clock.min === clock.max ? ' One position at millisecond resolution.' : ''),
      );
      for (const [channel, chart] of this.charts) {
        const definition = monitorDefinition(this.profile, channel);
        const dataset = chart.data.datasets[0]!;
        dataset.label = `${definition.label} (${displayUnit(definition.unit)})`;
        const {
          points,
          available,
          shown,
          segments,
          shownSegments,
          findingPoints,
          shownFindingPoints,
        } = series.get(channel)!;
        dataset.data = points;
        const scope = document.getElementById(`trace-${channel}-source`)!;
        scope.textContent =
          `Source · ${sample.sourceId}` +
          (shown < available
            ? ` · ${shown.toLocaleString()} of ${available.toLocaleString()} compatible points shown | ${shownFindingPoints.toLocaleString()} of ${findingPoints.toLocaleString()} channel finding points | ${shownSegments.toLocaleString()} of ${segments.toLocaleString()} segments`
            : !available
              ? ' · No compatible readings'
              : '');
        const scale = chart.options.scales!.x!;
        scale.min = clock ? (clock.min === clock.max ? -1 : clock.min) : 0;
        scale.max = clock
          ? clock.min === clock.max
            ? 1
            : clock.max
          : Math.max(1, source.samples.length - 1);
        if (scale.title)
          scale.title.text = unit ? `Elapsed time (${unit.label})` : 'Source replay order';
        // Chart.js's pre-parsed fast path assumes sorted x values. A reversal violates that assumption.
        dataset.parsing = clock?.backwardSteps ? { xAxisKey: 'x', yAxisKey: 'y' } : false;
        if (chart.options.interaction) chart.options.interaction.axis = clock ? 'xy' : 'x';
        if (scale.ticks) {
          Object.assign(scale.ticks, { precision: clock ? undefined : 0 });
          scale.ticks.callback =
            unit && clock
              ? (v) => (clock.min === clock.max && Number(v) !== 0 ? '' : unit.format(Number(v)))
              : (v) => {
                  const observation = source.samples[Number(v)];
                  return observation
                    ? displayTimestamp(observation).replace(/^.*T/, '').slice(0, 8)
                    : '';
                };
        }
        chart.canvas.setAttribute(
          'aria-label',
          `${definition.label} in ${displayUnit(definition.unit)}, source ${sample.sourceId}, ${unit ? `elapsed time (${unit.label})` : 'in replay order'}. Missing and incompatible readings are gaps.`,
        );
        chart.update('none');
      }
    } else {
      for (const chart of this.charts.values()) chart.draw();
    }
  }

  clear(): void {
    this.source = undefined;
    this.intervalSource = undefined;
    byId('monitor-interval-list').replaceChildren();
    setText('monitor-interval-summary', 'Load a run to inspect its intervals.');
    this.sources.clear();
    this.samples = [];
    this.positions = [];
    this.index = 0;
    byId<HTMLSelectElement>('monitor-axis').disabled = true;
    setText('monitor-clock-status', 'Load a run to inspect its chart axis.');
    byId('monitor-clock-position').hidden = true;
    setText('monitor-clock-position', '');
    this.breaks.clear();
    for (const [channel, chart] of this.charts) {
      chart.data.datasets[0]!.data = [];
      const scale = chart.options.scales!.x!;
      scale.min = 0;
      scale.max = 1;
      if (scale.title)
        scale.title.text = this.axis === 'elapsed' ? 'Elapsed time' : 'Source replay order';
      if (scale.ticks) scale.ticks.callback = () => '';
      document.getElementById(`trace-${channel}-source`)!.textContent = 'Selected source';
      chart.canvas.setAttribute('aria-label', `${channel} chart, no source selected`);
      chart.update('none');
    }
  }

  resize(): void {
    for (const chart of this.charts.values()) chart.resize();
  }

  hasRankedInterval(startIndex: number, endIndex: number): boolean {
    const end = this.samples[endIndex],
      position = this.positions[endIndex];
    const source = end && this.sources.get(end.sourceId);
    if (
      !this.profile ||
      !source ||
      position === undefined ||
      source.samples[position - 1]?.sampleIndex !== startIndex
    )
      return false;
    const clock = (source.clock ??= sourceClock(source.samples, this.profile, this.breaks));
    return clock.largestIntervals.some((interval) => interval.endPosition === position);
  }

  /** The caller verifies rank and selects the saved source before opening its comparison. */
  revealInterval(endIndex: number): void {
    byId<HTMLDetailsElement>('monitor-intervals').open = true;
    this.renderIntervals();
    const panelId = `interval-measurements-${endIndex}`;
    for (const toggle of byId('monitor-interval-list').querySelectorAll<HTMLButtonElement>(
      '[data-interval-comparison]',
    )) {
      const selected = toggle.getAttribute('aria-controls') === panelId;
      if (selected !== (toggle.getAttribute('aria-expanded') === 'true')) toggle.click();
      if (selected) toggle.focus();
    }
  }

  private renderIntervals(): void {
    const source = this.source;
    const profile = this.profile;
    if (!source?.clock || !profile || source === this.intervalSource) return;
    this.intervalSource = source;
    const { equalSteps, backwardSteps, largestIntervals } = source.clock;
    const pairs = source.samples.length - 1;
    const positive = pairs - equalSteps - backwardSteps;
    const coverage = pairs === 0 ? 'Only one accepted record. ' : '';
    setText(
      'monitor-interval-summary',
      `Source ${source.samples[0]!.sourceId}. ${coverage}Showing ${largestIntervals.length} of ${positive} positive interval${positive === 1 ? '' : 's'} (limit ${intervalLimit}). ` +
        `Across ${pairs} adjacent pair${pairs === 1 ? '' : 's'} in source order, ${equalSteps} equal at millisecond resolution and ${backwardSteps} backward. ` +
        'Durations use the accepted timestamps at the two endpoints. Equal durations appear in source order. Record numbers follow the full replay.',
    );
    const rows = largestIntervals.map(({ endPosition, durationMs }) => {
      const row = document.createElement('li');
      const duration = document.createElement('strong');
      duration.textContent = `${seconds.format(durationMs / 1000)} s`;
      const endpoints = document.createElement('div');
      endpoints.className = 'interval-endpoints';
      for (const endpoint of ['start', 'end'] as const) {
        const position = endpoint === 'start' ? endPosition - 1 : endPosition;
        const sample = source.samples[position]!;
        const group = document.createElement('div');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button secondary';
        button.dataset.intervalEndpoint = endpoint;
        button.dataset.sampleIndex = String(sample.sampleIndex);
        button.textContent = `${endpoint === 'start' ? 'Start' : 'End'} at record ${sample.sampleIndex + 1}`;
        const timestamp = document.createElement('time');
        timestamp.id = `interval-${endPosition}-${endpoint}-time`;
        timestamp.dateTime = sample.timestamp;
        timestamp.textContent = displayTimestamp(sample);
        button.setAttribute('aria-describedby', timestamp.id);
        group.append(button, timestamp);
        endpoints.append(group);
      }
      row.append(duration, endpoints);
      addIntervalComparison(
        row,
        source.samples[endPosition - 1]!,
        source.samples[endPosition]!,
        profile,
        this.canSaveBookmark,
      );
      return row;
    });
    byId('monitor-interval-list').replaceChildren(...rows);
  }

  private create(channel: MonitorChannel): void {
    const cursor: Plugin<'line'> = {
      id: 'replay-cursor',
      afterDatasetsDraw: ({ ctx, chartArea, scales }) => {
        const sample = this.source?.samples[this.position];
        if (!sample || !this.profile) return;
        const value =
          this.axis === 'elapsed'
            ? (sample.timestampMs - this.source!.clock!.origin) / 1000
            : this.position;
        const x = scales.x!.getPixelForValue(value);
        ctx.save();
        ctx.strokeStyle = 'rgba(231, 235, 238, 0.72)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
        const definition = monitorDefinition(this.profile, channel);
        const reading = profileMeasurement(sample, definition);
        if (reading.status === 'available') {
          const y = scales.y!.getPixelForValue(reading.value);
          ctx.setLineDash([]);
          if (this.source!.findingIndices.get(definition.channel)?.has(sample.sampleIndex)) {
            ctx.beginPath();
            ctx.arc(x, y, 3, 0, Math.PI * 2);
            ctx.fillStyle = '#d5747b';
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(x, y, 4, 0, Math.PI * 2);
          ctx.lineWidth = 2;
          ctx.strokeStyle = '#ffffff';
          ctx.stroke();
        }
        ctx.restore();
      },
    };
    const canvas = document.getElementById(`chart-${channel}`);
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error(`Missing chart for ${channel}.`);
    const dataset: ChartDataset<'line', TracePoint[]> = {
      data: [],
      borderColor: COLORS[channel],
      backgroundColor: COLORS[channel],
      borderWidth: 1.6,
      fill: false,
      spanGaps: false,
      pointRadius: (context) => ((context.raw as TracePoint | undefined)?.finding ? 3 : 1.6),
      pointBackgroundColor: (context) =>
        (context.raw as TracePoint | undefined)?.finding ? '#d5747b' : COLORS[channel],
      pointHoverRadius: 4,
    };
    const chart = new Chart<'line', TracePoint[]>(canvas, {
      type: 'line',
      data: { datasets: [dataset] },
      plugins: [cursor],
      options: {
        parsing: false,
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { intersect: false, mode: 'nearest', axis: 'x' },
        scales: {
          x: {
            type: 'linear',
            min: 0,
            max: 1,
            title: { display: true, text: 'Source replay order', color: '#a0abb5' },
            ticks: {
              color: '#73808b',
              maxTicksLimit: 6,
              maxRotation: 0,
            },
            grid: { color: 'rgba(58, 74, 88, 0.22)' },
          },
          y: {
            ticks: { color: '#73808b' },
            grid: { color: 'rgba(58, 74, 88, 0.22)' },
            title: {
              display: true,
              text: { altitude: 'ft', speed: 'kt', fuel: '%' }[channel],
              color: '#a0abb5',
            },
          },
        },
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0d1319',
            borderColor: '#3a4a58',
            borderWidth: 1,
            displayColors: false,
            callbacks: {
              title: ([item]) => {
                const point = item?.raw as TracePoint | undefined;
                const position = point?.position ?? point?.x;
                const sample = this.source?.samples[position ?? -1];
                if (!sample) return '';
                return point?.position !== undefined && this.source?.clock
                  ? `Observation ${point.position + 1} · ${displayTimestamp(sample)} · ${seconds.format(point.x)} s`
                  : displayTimestamp(sample);
              },
            },
          },
        },
      },
    });
    this.charts.set(channel, chart);
  }
}
