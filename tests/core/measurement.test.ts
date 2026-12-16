import { describe, expect, it } from 'vitest';
import { VersionedJsonAdapter } from '../../src/adapters/versioned-json';
import { profileMeasurement, quarantineBreaks } from '../../src/core/measurement';
import { includedBaselineProfile } from '../../src/profiles/included-baseline';

const speed = includedBaselineProfile.channels.speed!;

describe('TC-RULE-024 profile measurement eligibility and continuity', () => {
  it('keeps zero, raw numbers and exact unit spelling; requires an own measurement with the exact channel key', () => {
    const input = {
      measurements: { speed: 0, airspeed: 500 },
      units: { speed: 'kts', airspeed: 'kts' },
    };
    expect(profileMeasurement(input, speed)).toEqual({
      status: 'available',
      value: 0,
      unit: 'kts',
    });
    for (const unit of ['kt', 'KTS', 'kts ']) {
      expect(profileMeasurement({ ...input, units: { speed: unit } }, speed)).toEqual({
        status: 'unit-mismatch',
        value: 0,
        unit,
      });
    }
    expect(profileMeasurement({ ...input, units: {} }, speed)).toEqual({
      status: 'unit-missing',
      value: 0,
      unit: undefined,
    });
    expect(profileMeasurement({ ...input, units: { speed: ' ' } }, speed)).toEqual({
      status: 'unit-missing',
      value: 0,
      unit: ' ',
    });
    expect(profileMeasurement({ ...input, measurements: { airspeed: 500 } }, speed)).toEqual({
      status: 'missing',
    });
    expect(profileMeasurement(input, { ...speed, channel: 'constructor' })).toEqual({
      status: 'missing',
    });
    expect(profileMeasurement({ ...input, measurements: { speed: Infinity } }, speed)).toEqual({
      status: 'invalid',
    });
  });

  it('breaks the trace at a source quarantine or unattributed row and keeps unaffected sources continuous', async () => {
    const row = (sourceId: string, second: number, value: number, unit = 'kts') => ({
      sourceId,
      timestamp: new Date(second * 1000).toISOString(),
      sequence: second / 10,
      measurements: { speed: value },
      units: { speed: unit },
    });
    const run = await new VersionedJsonAdapter().parse({
      schemaVersion: 'telemetry.v1',
      sources: ['a', 'b'].map((sourceId) => ({ sourceId, units: { speed: 'kts' } })),
      samples: [
        row('a', 0, 90),
        row('b', 0, 90),
        row('a', 10, -10, ''),
        row('b', 20, 0),
        row('a', 20, 0),
        null,
        row('b', 30, 90),
        row('a', 30, 90),
        row('b', 40, 0),
        row('a', 40, 0),
      ],
    });
    expect(run.quarantinedRows.map((r) => [r.rowNumber, r.sourceId])).toEqual([
      [3, 'a'],
      [6, undefined],
    ]);
    expect([...quarantineBreaks(run)]).toEqual([3, 4, 5]);
  });
});
