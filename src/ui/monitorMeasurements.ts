import { profileMeasurement } from '../core/measurement';
import type { DetectionProfile, TelemetrySample } from '../core/types';
import { byId, formatNumber, setText } from './dom';

export const monitorChannels = ['altitude', 'speed', 'fuel'] as const;
export type MonitorChannel = (typeof monitorChannels)[number];

export function monitorDefinition(profile: DetectionProfile, channel: MonitorChannel) {
  return channel === 'speed'
    ? (profile.channels.speed ?? profile.channels.airspeed)!
    : profile.channels[channel]!;
}

export function displayUnit(unit: string): string {
  return unit === 'kts' ? 'kt' : unit;
}

export function renderMonitorReading(
  sample: TelemetrySample | undefined,
  profile: DetectionProfile,
  channel: MonitorChannel,
): void {
  const definition = monitorDefinition(profile, channel);
  const reading = sample && profileMeasurement(sample, definition);
  const available = reading?.status === 'available';
  const numeric = reading && 'value' in reading;
  const value = numeric
    ? formatNumber(reading.value, channel === 'altitude' ? 0 : 1)
    : reading?.status === 'invalid'
      ? 'Invalid'
      : sample
        ? 'Missing'
        : '---';
  const unit = numeric && reading.unit ? displayUnit(reading.unit) : '';
  const note =
    reading?.status === 'unit-mismatch'
      ? `Unit mismatch · requires ${definition.unit}. Diagnostics may still evaluate the raw number.`
      : reading?.status === 'unit-missing'
        ? 'Unit missing'
        : '';
  setText(`reading-${channel}`, value);
  setText(`reading-${channel}-unit`, unit);
  const status = byId(`reading-${channel}-note`);
  status.textContent = note;
  status.hidden = !note;
  const label = [value, unit].filter(Boolean).join(' ');
  const caption = byId(`chart-${channel}-value`);
  caption.textContent = note ? `${label} · ${note}` : label;
  const meter = byId<HTMLMeterElement>(`meter-${channel}`);
  meter.hidden = !available;
  if (available) {
    meter.min = definition.minimum ?? 0;
    meter.max = definition.maximum ?? 100;
    meter.value = reading.value;
    meter.setAttribute('aria-valuetext', label);
  } else {
    meter.removeAttribute('value');
    meter.removeAttribute('aria-valuetext');
  }
}
