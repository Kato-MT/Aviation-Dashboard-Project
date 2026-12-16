import type { ChannelDefinition, TelemetryRun, TelemetrySample } from './types';

/** Identifies the input unit and continuity checks used by diagnostics and replay bookmarks. */
export const PROFILE_MEASUREMENT_POLICY = 'profile-exact-unit.v1' as const;

export type ProfileMeasurement =
  | { status: 'available'; value: number; unit: string }
  | { status: 'unit-mismatch' | 'unit-missing'; value: number; unit: string | undefined }
  | { status: 'missing' | 'invalid' };

/** Read the declared channel in its recorded unit without converting or substituting values. */
export function profileMeasurement(
  sample: Pick<TelemetrySample, 'measurements' | 'units'>,
  channel: ChannelDefinition,
): ProfileMeasurement {
  const key = channel.channel;
  const value = Object.hasOwn(sample.measurements, key) ? sample.measurements[key] : undefined;
  if (value === undefined || value === null) return { status: 'missing' };
  if (typeof value !== 'number' || !Number.isFinite(value)) return { status: 'invalid' };

  const unit = Object.hasOwn(sample.units, key) ? sample.units[key] : undefined;
  if (typeof unit !== 'string' || unit.trim() === '') {
    return { status: 'unit-missing', value, unit: typeof unit === 'string' ? unit : undefined };
  }
  return { status: unit === channel.unit ? 'available' : 'unit-mismatch', value, unit };
}

/** Check the open interval between two accepted source positions in a sorted list of rejected rows. */
function crossesRejectedRow(rows: number[] | undefined, a: number, b: number): boolean {
  if (!rows?.length) return false;
  const start = Math.min(a, b);
  let low = 0;
  let high = rows.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (rows[middle]! <= start) low = middle + 1;
    else high = middle;
  }
  return low < rows.length && rows[low]! < Math.max(a, b);
}

/** Indices where an accepted sample starts new history after a rejected source record. */
export function quarantineBreaks(
  run: Pick<TelemetryRun, 'samples' | 'quarantinedRows'>,
): Set<number> {
  const breaks = new Set<number>();
  if (run.quarantinedRows.length === 0) return breaks;
  const bySource = new Map<string | undefined, number[]>();
  for (const row of run.quarantinedRows) {
    const key = row.sourceId || undefined;
    const rows = bySource.get(key);
    if (rows) rows.push(row.rowNumber);
    else bySource.set(key, [row.rowNumber]);
  }
  for (const rows of bySource.values()) rows.sort((a, b) => a - b);
  const unattributed = bySource.get(undefined);
  const previousRow = new Map<string, number | null>();
  for (const sample of run.samples) {
    const attributed = bySource.get(sample.sourceId);
    if (!attributed && !unattributed) continue;
    const previous = previousRow.get(sample.sourceId);
    const current = sample.rowNumber;
    // Imported samples have source positions. For direct inputs with an unlocated endpoint,
    // an applicable rejected row prevents us from establishing continuity.
    if (
      current === undefined ||
      previous === null ||
      crossesRejectedRow(attributed, previous ?? 0, current) ||
      crossesRejectedRow(unattributed, previous ?? 0, current)
    ) {
      breaks.add(sample.sampleIndex);
    }
    previousRow.set(sample.sourceId, current ?? null);
  }
  return breaks;
}
