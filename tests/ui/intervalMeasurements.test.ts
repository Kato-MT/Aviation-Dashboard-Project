import { describe, expect, it } from 'vitest';
import { includedBaselineProfile } from '../../src/profiles/included-baseline';
import { genericFixedWingProfile } from '../../src/profiles/generic-fixed-wing';
import { intervalReadings } from '../../src/ui/intervalMeasurements';
import { makeSample } from '../core/helpers';

describe('TC-UI-023 interval endpoint measurements', () => {
  it('subtracts raw compatible values, preserving signs, true zero and percentage-point units', () => {
    const start = makeSample(1, { measurements: { altitude: 432.0625, speed: 0, fuel: 12.5 } });
    const end = makeSample(4, { measurements: { altitude: 432.03125, speed: 0, fuel: 13.5 } });
    expect(intervalReadings(start, end, includedBaselineProfile, 'altitude')).toEqual({
      label: 'Altitude',
      start: '432.0625 ft',
      end: '432.03125 ft',
      change: '-0.03125 ft',
    });
    expect(intervalReadings(start, end, includedBaselineProfile, 'speed')).toMatchObject({
      start: '0 kt',
      end: '0 kt',
      change: '0 kt',
    });
    expect(intervalReadings(start, end, includedBaselineProfile, 'fuel').change).toBe(
      '+1 percentage point',
    );
    expect(intervalReadings(end, start, includedBaselineProfile, 'fuel').change).toBe(
      '-1 percentage point',
    );
  });

  it('keeps very small signed differences visible and withholds overflow between finite endpoints', () => {
    const start = makeSample(0, { measurements: { speed: 0, altitude: -1e308 } });
    const end = makeSample(1, { measurements: { speed: Number.MIN_VALUE, altitude: 1e308 } });
    expect(intervalReadings(start, end, includedBaselineProfile, 'speed').change).toBe(
      '+5E-324 kt',
    );
    expect(intervalReadings(end, start, includedBaselineProfile, 'speed').change).toBe(
      '-5E-324 kt',
    );
    expect(intervalReadings(start, end, includedBaselineProfile, 'altitude')).toMatchObject({
      start: '-1e+308 ft',
      end: '1e+308 ft',
      change: 'Unavailable · difference exceeds numeric range',
    });
  });

  it('preserves separate invalid, absent, missing-unit and wrong-unit readings on the declared channel', () => {
    const first = makeSample(0, {
      measurements: { speed: 750, altitude: NaN, fuel: 0 },
      units: { speed: 'kts', altitude: 'ft' },
    });
    const last = makeSample(2, {
      measurements: { airspeed: 0, altitude: 0, fuel: 3 },
      units: { airspeed: 'kt', altitude: 'ft', fuel: 'L' },
    });
    expect(intervalReadings(first, last, genericFixedWingProfile, 'speed')).toEqual({
      label: 'Airspeed',
      start: 'Missing',
      end: '0 kt · Unit mismatch (requires kts)',
      change: 'Unavailable · check start and end',
    });
    expect(intervalReadings(first, last, genericFixedWingProfile, 'altitude')).toMatchObject({
      start: 'Invalid',
      end: '0 ft',
      change: 'Unavailable · check start',
    });
    expect(intervalReadings(first, last, genericFixedWingProfile, 'fuel')).toMatchObject({
      start: '0 · Unit missing (requires %)',
      end: '3 L · Unit mismatch (requires %)',
      change: 'Unavailable · check start and end',
    });
  });
});
