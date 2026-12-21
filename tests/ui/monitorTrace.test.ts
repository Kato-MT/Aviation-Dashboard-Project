import { describe, expect, it } from 'vitest';
import { includedBaselineProfile } from '../../src/profiles/included-baseline';
import { elapsedAxis, monitorPoints, sourceClock } from '../../src/ui/monitorTrace';
import { makeSample } from '../core/helpers';

const speed = includedBaselineProfile.channels.speed!;
const series = (values: number[]) =>
  values.map((value, i) => makeSample(i, { measurements: { speed: value } }));

describe('TC-UI-022 observed intervals', () => {
  it('retains the first ties at the cutoff and counts nonpositive adjacent pairs separately', () => {
    const deltas = [0, -22000, 1, ...Array<number>(13).fill(11000), 11001];
    let time = 25000;
    const samples = [makeSample(0, { timestampMs: time })];
    for (const delta of deltas) {
      time += delta;
      samples.push(makeSample(samples.length * 2, { timestampMs: time }));
    }
    const clock = sourceClock(samples, includedBaselineProfile, new Set([8]));
    expect(clock.equalSteps).toBe(1);
    expect(clock.backwardSteps).toBe(1);
    expect(clock.longSteps).toBe(1);
    expect(clock.largestIntervals).toEqual([
      { endPosition: 17, durationMs: 11001 },
      ...Array.from({ length: 9 }, (_, i) => ({ endPosition: i + 4, durationMs: 11000 })),
    ]);
  });

  it('counts one millisecond as a forward interval even across a quarantined row', () => {
    const samples = [makeSample(0, { timestampMs: 420 }), makeSample(1, { timestampMs: 421 })];
    expect(sourceClock(samples.slice(0, 1), includedBaselineProfile).largestIntervals).toEqual([]);
    const clock = sourceClock(samples, includedBaselineProfile, new Set([1]));
    expect(clock.largestIntervals).toEqual([{ endPosition: 1, durationMs: 1 }]);
    expect(clock.breaks.has(1)).toBe(true);
  });
});

describe('TC-UI-019 bounded Monitor overview', () => {
  it.each([1000, 1001])(
    'retains a one-sample peak at source position %s and a separate observed low',
    (peak) => {
      const values = Array.from({ length: 2501 }, (_, i) => 140 + (i % 3));
      values[peak] = 600;
      values[2473] = 0;
      const overview = monitorPoints(series(values), speed, new Set(), 2000, new Set([peak, 1169]));
      expect(overview).toMatchObject({
        available: 2501,
        shown: 2000,
        segments: 1,
        shownSegments: 1,
        findingPoints: 2,
        shownFindingPoints: 2,
      });
      expect(overview.points).toContainEqual({ x: peak, y: 600, finding: true });
      expect(overview.points).toContainEqual({ x: 1169, y: values[1169], finding: true });
      expect(overview.points).toContainEqual({ x: 2473, y: 0, finding: false });
      expect(overview.points[0]?.x).toBe(0);
      expect(overview.points.at(-1)?.x).toBe(2500);
    },
  );

  it('retains original short positions, restarts across unit errors and quarantines and keeps observed zero', () => {
    const samples = series([20, 9999, 0, 30]);
    samples[1]!.units.speed = 'm/s';
    const overview = monitorPoints(samples, speed, new Set([3]), 4, new Set([1, 2]));
    expect(overview.points.map((p) => [p.x, p.y])).toEqual([
      [0, 20],
      [1.5, null],
      [2, 0],
      [2.5, null],
      [3, 30],
    ]);
    expect(overview).toMatchObject({
      available: 3,
      shown: 3,
      segments: 3,
      shownSegments: 3,
      findingPoints: 1,
      shownFindingPoints: 1,
    });
  });

  it('counts omitted dense finding positions and segments without joining separate evidence', () => {
    const samples = series(Array.from({ length: 900 }, (_, i) => (i * 19) % 101));
    const everySample = new Set(samples.map((s) => s.sampleIndex));
    const result = monitorPoints(samples, speed, everySample, 64, everySample);
    expect(result).toMatchObject({
      available: 900,
      shown: 64,
      findingPoints: 900,
      shownFindingPoints: 64,
      segments: 900,
      shownSegments: 64,
    });
    expect(result.points).toHaveLength(127);
    const kept = result.points.filter((p) => p.y !== null);
    for (let i = 0; i < result.points.length; i++) {
      expect(result.points[i]!.y === null).toBe(i % 2 !== 0);
      if (i) expect(result.points[i]!.x).toBeGreaterThan(result.points[i - 1]!.x);
    }
    // At a bound of 64, there are 15 equal replay-position buckets of 60 samples each.
    for (let x = 0; x < samples.length; x += 60) {
      const values = samples.slice(x, x + 60).map((s) => s.measurements.speed!);
      const shown = kept.filter((p) => p.x >= x && p.x < x + 60).map((p) => p.y);
      expect(shown).toContain(Math.min(...values));
      expect(shown).toContain(Math.max(...values));
    }
  });
});

describe('TC-UI-020 source clocks and elapsed extrema', () => {
  it('labels long irregular ticks compactly and distinguishes a one-millisecond span', () => {
    const minutes = elapsedAxis(492.5);
    expect(minutes.label).toBe('min');
    expect([0, 100, 200, 400, 492.5].map(minutes.format)).toEqual([
      '0',
      '1.7',
      '3.3',
      '6.7',
      '8.2',
    ]);
    const ms = elapsedAxis(0.001);
    expect(ms.label).toBe('ms');
    expect([0, 0.0002, 0.001].map(ms.format)).toEqual(['0', '0.2', '1']);
    expect(elapsedAxis(86400).label).toBe('h');
  });
  it('uses original positions and signed seconds, breaking only above the profile limit or at nonpositive steps', () => {
    const samples = [2000, 13000, 24001, 24001, 1000, 2000].map((timestampMs, i) =>
      makeSample(i, { timestampMs, measurements: { speed: i } }),
    );
    const clock = sourceClock(samples, includedBaselineProfile);
    expect(clock).toMatchObject({
      origin: 2000,
      min: -1,
      max: 22.001,
      maxStepMs: 11000,
      equalSteps: 1,
      backwardSteps: 1,
      longSteps: 1,
    });
    expect([...clock.breaks]).toEqual([2, 3, 4]);
    const elapsed = monitorPoints(samples, speed, clock.breaks, 2000, new Set([4]), clock);
    expect(elapsed.points.filter((p) => p.y !== null).map((p) => [p.position, p.x, p.y])).toEqual([
      [0, 0, 0],
      [1, 11, 1],
      [2, 22.001, 2],
      [3, 22.001, 3],
      [4, -1, 4],
      [5, 0, 5],
    ]);
    expect(elapsed).toMatchObject({ segments: 4, findingPoints: 1 });
    const order = monitorPoints(samples, speed, clock.breaks);
    expect(order.points.filter((p) => p.y !== null).map((p) => p.x)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(order.segments).toBe(4);
  });

  it('keeps explicit zeroes, missing measurements and quarantines separate in time', () => {
    const samples = series([0, 400, 20, 300]);
    samples[1]!.units.speed = 'm/s';
    const clock = sourceClock(samples, includedBaselineProfile, new Set([3]));
    const elapsed = monitorPoints(samples, speed, clock.breaks, 2000, new Set(), clock);
    expect(elapsed.points.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [20, null],
      [20, 20],
      [30, null],
      [30, 300],
    ]);
    const pointsOnly = sourceClock(samples, {
      ...includedBaselineProfile,
      expectedCadenceMs: undefined,
    });
    expect(pointsOnly.maxStepMs).toBeUndefined();
    expect([...pointsOnly.breaks]).toEqual([1, 2, 3]);
    expect(monitorPoints(samples, speed, pointsOnly.breaks).segments).toBe(3);
  });

  it('retains the earliest true extrema across revisited elapsed buckets within the bound', () => {
    const samples = Array.from({ length: 1200 }, (_, i) =>
      makeSample(i, {
        timestampMs: 100 * (i % 200),
        measurements: { speed: i === 234 ? 800 : i === 635 ? 0 : 5 + (i % 11) },
      }),
    );
    const clock = sourceClock(samples, includedBaselineProfile);
    const trace = monitorPoints(samples, speed, clock.breaks, 64, new Set([234]), clock);
    expect(trace.shown).toBe(64);
    expect(trace.points.length).toBeLessThanOrEqual(127);
    const kept = trace.points.filter((p) => p.y !== null);
    expect(kept.map((p) => p.position)).toEqual(
      kept.map((p) => p.position).sort((a, b) => a! - b!),
    );
    for (let bucket = 0; bucket < 15; bucket++) {
      const group = samples.filter(
        (sample) => Math.min(14, Math.floor((sample.timestampMs * 15) / 19900)) === bucket,
      );
      const values = group.map((sample) => sample.measurements.speed!);
      for (const extremum of [Math.min(...values), Math.max(...values)]) {
        const first = group.find((sample) => sample.measurements.speed === extremum)!;
        expect(
          kept.some(
            (p) =>
              p.position === first.sampleIndex &&
              p.x === first.timestampMs / 1000 &&
              p.y === extremum,
          ),
        ).toBe(true);
      }
    }
    expect(kept.find((p) => p.position === 234)?.finding).toBe(true);
  });
});
