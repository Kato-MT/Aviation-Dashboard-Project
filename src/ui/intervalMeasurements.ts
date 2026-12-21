import { profileMeasurement, type ProfileMeasurement } from '../core/measurement';
import type { DetectionProfile, TelemetrySample } from '../core/types';
import {
  displayUnit,
  monitorChannels,
  monitorDefinition,
  type MonitorChannel,
} from './monitorMeasurements';

function endpointText(reading: ProfileMeasurement, requiredUnit: string): string {
  switch (reading.status) {
    case 'available':
      return `${reading.value} ${displayUnit(reading.unit)}`;
    case 'unit-mismatch':
      return `${reading.value} ${reading.unit} · Unit mismatch (requires ${requiredUnit})`;
    case 'unit-missing':
      return `${reading.value} · Unit missing (requires ${requiredUnit})`;
    case 'invalid':
      return 'Invalid';
    case 'missing':
      return 'Missing';
  }
}

const decimal = new Intl.NumberFormat('en-US', {
  maximumSignificantDigits: 12,
  signDisplay: 'exceptZero',
});
const scientific = new Intl.NumberFormat('en-US', {
  maximumSignificantDigits: 12,
  signDisplay: 'exceptZero',
  notation: 'scientific',
});

function differenceText(
  start: ProfileMeasurement,
  end: ProfileMeasurement,
  unit: string,
  channel: MonitorChannel,
): string {
  if (start.status !== 'available' || end.status !== 'available') {
    const sides = [
      start.status !== 'available' && 'start',
      end.status !== 'available' && 'end',
    ].filter(Boolean);
    return `Unavailable · check ${sides.join(' and ')}`;
  }
  const change = end.value - start.value;
  if (!Number.isFinite(change)) return 'Unavailable · difference exceeds numeric range';
  const magnitude = Math.abs(change);
  const formatter = (magnitude > 0 && magnitude < 0.001) || magnitude >= 1e9 ? scientific : decimal;
  const label =
    channel === 'fuel' && unit === '%'
      ? `percentage point${magnitude === 1 ? '' : 's'}`
      : displayUnit(unit);
  return `${formatter.format(change)} ${label}`;
}

export function intervalReadings(
  start: TelemetrySample,
  end: TelemetrySample,
  profile: DetectionProfile,
  channel: MonitorChannel,
) {
  const definition = monitorDefinition(profile, channel);
  const first = profileMeasurement(start, definition);
  const last = profileMeasurement(end, definition);
  return {
    label: definition.label,
    start: endpointText(first, definition.unit),
    end: endpointText(last, definition.unit),
    change: differenceText(first, last, definition.unit, channel),
  };
}

export function addIntervalComparison(
  row: HTMLLIElement,
  start: TelemetrySample,
  end: TelemetrySample,
  profile: DetectionProfile,
  canSaveBookmark: boolean,
): void {
  const context = `Source ${start.sourceId} · start record ${start.sampleIndex + 1}, end record ${end.sampleIndex + 1}`;
  const panel = document.createElement('section');
  panel.id = `interval-measurements-${end.sampleIndex}`;
  panel.dataset.intervalMeasurements = '';
  panel.hidden = true;
  const titleId = `${panel.id}-title`;
  panel.setAttribute('aria-labelledby', titleId);
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'button secondary interval-compare';
  button.dataset.intervalComparison = '';
  button.textContent = 'Compare endpoint readings';
  button.setAttribute('aria-label', `Compare endpoint readings. ${context}`);
  button.setAttribute('aria-controls', panel.id);
  button.setAttribute('aria-expanded', 'false');
  button.addEventListener('click', () => {
    if (!panel.firstChild) {
      const title = document.createElement('h3');
      title.id = titleId;
      title.textContent = context;
      panel.append(title);
      for (const channel of monitorChannels) {
        const readings = intervalReadings(start, end, profile, channel);
        const group = document.createElement('div');
        group.dataset.channel = channel;
        const heading = document.createElement('h4');
        heading.textContent = readings.label;
        const values = document.createElement('dl');
        for (const [key, label] of [
          ['start', 'Start'],
          ['end', 'End'],
          ['change', 'End minus start'],
        ] as const) {
          const column = document.createElement('div');
          const term = document.createElement('dt');
          term.textContent = label;
          const value = document.createElement('dd');
          value.dataset.measurement = key;
          value.textContent = readings[key];
          column.append(term, value);
          values.append(column);
        }
        group.append(heading, values);
        panel.append(group);
      }
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'button secondary interval-compare';
      save.textContent = 'Save interval bookmark';
      save.setAttribute('aria-label', `Save interval bookmark. ${context}`);
      save.setAttribute('aria-describedby', 'monitor-bookmark-status');
      save.dataset.intervalBookmarkSave = '';
      save.dataset.startIndex = String(start.sampleIndex);
      save.dataset.endIndex = String(end.sampleIndex);
      save.disabled = !canSaveBookmark;
      panel.append(save);
    }
    panel.hidden = !panel.hidden;
    button.setAttribute('aria-expanded', String(!panel.hidden));
  });
  row.append(button, panel);
}
