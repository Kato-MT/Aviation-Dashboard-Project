import { expect, it } from 'vitest';
import { versionedJsonAdapter } from '../../src/adapters';
import {
  analyzeTelemetryRun,
  TELEMETRY_SCHEMA_VERSION,
  type DetectionProfile,
} from '../../src/core';
import { genericFixedWingProfile, genericRotaryWingProfile } from '../../src/profiles';

interface Reading {
  ms: number;
  sequence: number;
  sourceId?: string;
  measurements: Record<string, number>;
}

async function analyze(profile: DetectionProfile, readings: Reading[]) {
  const units = Object.fromEntries(
    Object.values(profile.channels).map(({ channel, unit }) => [channel, unit]),
  );
  const samples = readings.map(({ ms, sourceId = 'alpha', sequence, measurements }) => ({
    timestamp: new Date(ms).toISOString(),
    sequence,
    sourceId,
    measurements,
  }));
  const sourceIds = new Set(samples.map((sample) => sample.sourceId));
  const run = await versionedJsonAdapter.parse({
    schemaVersion: TELEMETRY_SCHEMA_VERSION,
    profile: { id: profile.id, version: profile.version },
    sources: [...sourceIds].map((sourceId) => ({ sourceId, units })),
    samples,
  });
  const result = analyzeTelemetryRun(run, profile);
  expect(result.blocked).toBe(false);
  expect(result.analyzedRecords).toBe(readings.length);
  return result;
}

function rotary(sequence: number, rotorSpeed: number, ms = sequence * 500): Reading {
  return {
    ms,
    sequence,
    measurements: { altitude: 500, airspeed: 80, rotorSpeed, fuel: 90 },
  };
}

it('TC-RULE-010 uses actual subsecond intervals and preserves the sign of rotor speed changes', async () => {
  const result = await analyze(genericRotaryWingProfile, [
    rotary(0, 400),
    rotary(1, 440, 500),
    rotary(2, 400, 750),
    rotary(3, 450, 1250),
  ]);
  expect(result.findings).toMatchObject([
    {
      ruleId: 'rotary.rate.rotor-speed',
      observedValue: -160,
      evidence: { elapsedMs: 250, sampleIndices: [1, 2], previousValue: 440, currentValue: 400 },
    },
    {
      ruleId: 'rotary.rate.rotor-speed',
      observedValue: 100,
      evidence: { elapsedMs: 500, sampleIndices: [2, 3] },
    },
  ]);
});

it('TC-RULE-021 escalates a cadence gap only beyond the rotary stale boundary', async () => {
  const result = await analyze(genericRotaryWingProfile, [
    rotary(0, 400),
    rotary(1, 401, 625),
    rotary(2, 402, 1251),
    rotary(3, 403, 3751),
    rotary(4, 404, 6252),
    rotary(5, 405, 6752),
  ]);
  expect(result.findings).toMatchObject([
    { ruleId: 'time.timestamp.gap', sampleIndex: 2, observedValue: 626 },
    { ruleId: 'time.timestamp.gap', sampleIndex: 3, observedValue: 2500 },
    { ruleId: 'feed.source.stale', sampleIndex: 4, observedValue: 2501 },
    { ruleId: 'time.timestamp.gap', sampleIndex: 4, observedValue: 2501 },
  ]);
  expect(result.findingCounts).toEqual({ info: 0, warning: 3, error: 1, critical: 0 });
});

it('TC-RULE-018 reports each frozen rotor segment once despite sub-tolerance jitter', async () => {
  const readings = Array.from({ length: 25 }, (_, index) => {
    const center = index < 13 ? 400 : 400.02;
    return rotary(index, center + (index % 2) * 0.005);
  });
  const result = await analyze(genericRotaryWingProfile, readings);
  expect(result.findings).toMatchObject([
    {
      ruleId: 'rotary.frozen.rotor-speed',
      sampleIndex: 10,
      evidence: { elapsedMs: 5000, sampleIndices: [0, 10] },
    },
    {
      ruleId: 'rotary.frozen.rotor-speed',
      sampleIndex: 23,
      evidence: { elapsedMs: 5000, sampleIndices: [13, 23] },
    },
  ]);
});

it('TC-RULE-017 keeps simultaneous opposing rate changes separate across sources', async () => {
  const readings = [
    { ...rotary(0, 500), sourceId: 'bravo' },
    rotary(0, 100),
    { ...rotary(1, 450), sourceId: 'bravo' },
    rotary(1, 160),
  ];
  const result = await analyze(genericRotaryWingProfile, readings);
  expect(result.findings).toMatchObject([
    {
      sourceId: 'alpha',
      ruleId: 'rotary.rate.rotor-speed',
      observedValue: 120,
      evidence: { sampleIndices: [1, 3], elapsedMs: 500 },
    },
    {
      sourceId: 'bravo',
      ruleId: 'rotary.rate.rotor-speed',
      observedValue: -100,
      evidence: { sampleIndices: [0, 2], elapsedMs: 500 },
    },
  ]);
  expect(new Set(result.findings.map(({ fingerprint }) => fingerprint)).size).toBe(2);
});

function fixed(sequence: number, verticalRate: number): Reading {
  return {
    ms: sequence * 1000,
    sequence,
    measurements: { altitude: 2000, airspeed: 170, verticalRate, fuel: 70 },
  };
}

it('TC-RULE-007 keeps signed vertical-rate limits inclusive and reports excursions in ft/min', async () => {
  const readings = [-8001, -8000, 0, 8000, 8001].map((rate, index) => fixed(index, rate));
  const result = await analyze(genericFixedWingProfile, readings);
  expect(result.findings).toMatchObject([
    {
      ruleId: 'fixed.range.vertical-rate',
      severity: 'error',
      observedValue: -8001,
      sampleIndex: 0,
      expectedCondition: '-8000 <= verticalRate <= 8000 ft/min',
    },
    {
      ruleId: 'fixed.range.vertical-rate',
      observedValue: 8001,
      sampleIndex: 4,
      evidence: { minimum: -8000, maximum: 8000 },
    },
  ]);
});

it('TC-RULE-023 preserves independent rule evidence while airspeed is missing and recovers', async () => {
  const gap = fixed(1, 8100);
  delete gap.measurements.airspeed;
  const first = fixed(2, 0);
  first.measurements.airspeed = 300;
  const second = fixed(3, 0);
  second.measurements.airspeed = 260;
  const result = await analyze(genericFixedWingProfile, [fixed(0, 0), gap, first, second]);
  expect(result.findings).toMatchObject([
    {
      ruleId: 'data.value.missing',
      sampleIndex: 1,
      channel: 'airspeed',
      origin: 'adapter',
      evidence: { validationDisposition: 'recoverable' },
    },
    {
      ruleId: 'fixed.range.vertical-rate',
      sampleIndex: 1,
      channel: 'verticalRate',
      origin: 'rule-engine',
    },
    {
      ruleId: 'fixed.rate.airspeed',
      sampleIndex: 3,
      observedValue: -40,
      evidence: { sampleIndices: [2, 3] },
    },
  ]);
});
