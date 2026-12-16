import { profileMeasurement } from '../core/measurement';
import type { ChannelDefinition, DetectionProfile, TelemetrySample } from '../core/types';

export type MonitorAxis = 'order' | 'elapsed';
export const intervalLimit = 10;

interface SourceInterval {
  endPosition: number;
  durationMs: number;
}

export interface TracePoint {
  x: number;
  y: number | null;
  finding?: boolean;
  position?: number;
}

interface Reading {
  x: number;
  position: number;
  y: number;
  segment: number;
  finding: boolean;
}

/** Seconds since the source's first accepted record. Record positions stay in input order. */
export function sourceClock(
  samples: readonly TelemetrySample[],
  profile: DetectionProfile,
  quarantines?: ReadonlySet<number>,
) {
  const origin = samples[0]!.timestampMs;
  const maxStepMs =
    profile.expectedCadenceMs === undefined
      ? undefined
      : profile.expectedCadenceMs + (profile.cadenceToleranceMs ?? 0);
  const breaks = new Set<number>();
  const largestIntervals: SourceInterval[] = [];
  let min = 0,
    max = 0,
    equalSteps = 0,
    backwardSteps = 0,
    longSteps = 0;
  for (let i = 1; i < samples.length; i++) {
    const sample = samples[i]!;
    const offset = (sample.timestampMs - origin) / 1000;
    min = Math.min(min, offset);
    max = Math.max(max, offset);
    const step = sample.timestampMs - samples[i - 1]!.timestampMs;
    if (
      step > 0 &&
      (largestIntervals.length < intervalLimit ||
        step > largestIntervals[intervalLimit - 1]!.durationMs)
    ) {
      // Insert after existing ties, retaining the earliest pairs at the cutoff.
      const below = largestIntervals.findIndex((pair) => pair.durationMs < step);
      if (largestIntervals.length === intervalLimit) largestIntervals.pop();
      largestIntervals.splice(below < 0 ? largestIntervals.length : below, 0, {
        endPosition: i,
        durationMs: step,
      });
    }
    if (step === 0) equalSteps++;
    if (step < 0) backwardSteps++;
    if (maxStepMs !== undefined && step > maxStepMs) longSteps++;
    if (
      step <= 0 ||
      maxStepMs === undefined ||
      step > maxStepMs ||
      quarantines?.has(sample.sampleIndex)
    )
      breaks.add(sample.sampleIndex);
  }
  return {
    origin,
    min,
    max,
    breaks,
    maxStepMs,
    equalSteps,
    backwardSteps,
    longSteps,
    largestIntervals,
  };
}

export type SourceClock = ReturnType<typeof sourceClock>;

export function elapsedAxis(spanSeconds: number) {
  const [label, unitSeconds] =
    spanSeconds > 0 && spanSeconds < 1
      ? (['ms', 0.001] as const)
      : spanSeconds >= 7200
        ? (['h', 3600] as const)
        : spanSeconds >= 120
          ? (['min', 60] as const)
          : (['s', 1] as const);
  // Chart.js places up to six ticks in seconds. Show one extra digit beyond that spacing.
  const step = (spanSeconds || 1) / (5 * unitSeconds);
  const decimals = Math.min(3, Math.max(0, 1 - Math.floor(Math.log10(step))));
  const formatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: decimals });
  return {
    label,
    format: (seconds: number) => {
      const value = seconds / unitSeconds;
      return formatter.format(Math.abs(value) < 0.5 * 10 ** -decimals ? 0 : value);
    },
  };
}

/** Select from remaining ordered observations, including both ends when there is room. */
function takeSpaced(candidates: Reading[], selected: Set<Reading>, limit: number): void {
  const count = Math.min(candidates.length, limit - selected.size);
  for (let i = 0; i < count; i++) {
    const index =
      count === 1
        ? Math.floor(candidates.length / 2)
        : Math.round((i * (candidates.length - 1)) / (count - 1));
    selected.add(candidates[index]!);
  }
}

function selectOverview(
  readings: Reading[],
  sourceLength: number,
  limit: number,
  clock?: SourceClock,
): Reading[] {
  if (readings.length <= limit) return readings;
  const selected = new Set([readings[0]!, readings.at(-1)!]);
  const bucketCount = Math.max(1, Math.floor((limit - 2) / 4));
  // A clock reversal can revisit a bucket later in replay. Compare across the whole bucket.
  const extrema = new Map<number, { low: Reading; high: Reading }>();
  for (const reading of readings) {
    const bucket = clock
      ? Math.min(
          bucketCount - 1,
          clock.max === clock.min
            ? 0
            : Math.floor(((reading.x - clock.min) / (clock.max - clock.min)) * bucketCount),
        )
      : Math.floor((reading.position * bucketCount) / sourceLength);
    const bounds = extrema.get(bucket);
    if (!bounds) {
      extrema.set(bucket, { low: reading, high: reading });
    } else {
      if (reading.y < bounds.low.y) bounds.low = reading;
      if (reading.y > bounds.high.y) bounds.high = reading;
    }
  }
  for (const { low, high } of extrema.values()) {
    selected.add(low);
    selected.add(high);
  }
  takeSpaced(
    readings.filter((p) => p.finding && !selected.has(p)),
    selected,
    limit,
  );

  // Use spare slots for otherwise invisible segments first, then their boundaries and interiors.
  if (selected.size < limit) {
    const represented = new Set(Array.from(selected, (p) => p.segment));
    takeSpaced(
      readings.filter(
        (p, i) => readings[i - 1]?.segment !== p.segment && !represented.has(p.segment),
      ),
      selected,
      limit,
    );
  }
  if (selected.size < limit) {
    takeSpaced(
      readings.filter(
        (p, i) =>
          !selected.has(p) &&
          (readings[i - 1]?.segment !== p.segment || readings[i + 1]?.segment !== p.segment),
      ),
      selected,
      limit,
    );
  }
  if (selected.size < limit)
    takeSpaced(
      readings.filter((p) => !selected.has(p)),
      selected,
      limit,
    );
  return Array.from(selected).sort((a, b) => a.position - b.position);
}

/** Build one source/channel overview once. Source replay positions and raw values remain exact. */
export function monitorPoints(
  samples: readonly TelemetrySample[],
  definition: ChannelDefinition,
  breaks: ReadonlySet<number>,
  targetPoints = 2_000,
  findingSampleIndices: ReadonlySet<number> = new Set(),
  clock?: SourceClock,
) {
  if (!Number.isSafeInteger(targetPoints) || targetPoints < 4)
    throw new Error('A Monitor overview requires a bound of at least four readings.');
  const readings: Reading[] = [];
  let segments = 0;
  let findingPoints = 0;
  for (let position = 0; position < samples.length; position++) {
    const sample = samples[position]!;
    const reading = profileMeasurement(sample, definition);
    if (reading.status !== 'available') continue;
    if (
      !readings.length ||
      readings.at(-1)!.position !== position - 1 ||
      breaks.has(sample.sampleIndex) ||
      clock?.breaks.has(sample.sampleIndex)
    )
      segments++;
    const finding = findingSampleIndices.has(sample.sampleIndex);
    if (finding) findingPoints++;
    const x = clock ? (sample.timestampMs - clock.origin) / 1000 : position;
    readings.push({ x, position, y: reading.value, segment: segments, finding });
  }
  const overview = selectOverview(readings, samples.length, targetPoints, clock);
  const points: TracePoint[] = [];
  let shownSegments = 0;
  let shownFindingPoints = 0;
  let lastSegment = 0;
  for (const reading of overview) {
    if (reading.segment !== lastSegment) {
      if (points.length) points.push({ x: clock ? reading.x : reading.x - 0.5, y: null });
      shownSegments++;
      lastSegment = reading.segment;
    }
    if (reading.finding) shownFindingPoints++;
    const point: TracePoint = { x: reading.x, y: reading.y, finding: reading.finding };
    if (clock) point.position = reading.position;
    points.push(point);
  }
  return {
    points,
    available: readings.length,
    shown: overview.length,
    segments,
    shownSegments,
    findingPoints,
    shownFindingPoints,
  };
}
