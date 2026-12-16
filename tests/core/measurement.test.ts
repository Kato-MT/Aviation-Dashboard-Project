import { describe, expect, it } from 'vitest';
import { VersionedJsonAdapter } from '../../src/adapters/versioned-json';
import { profileMeasurement, quarantineBreaks } from '../../src/core/measurement';
import { analyzeTelemetryRun } from '../../src/core/rule-engine';
import type { DetectionRule } from '../../src/core/types';
import { buildDiagnosticReport } from '../../src/export/reports';
import { includedBaselineProfile } from '../../src/profiles/included-baseline';
import { makeRun, makeSample, profileWith } from './helpers';

const speed = includedBaselineProfile.channels.speed!;
const base = {
  channel: 'speed',
  label: 'Synthetic speed',
  description: 'Test',
  enabled: true,
  severity: 'warning',
} as const;
const rules: DetectionRule[] = [
  { ...base, id: 'threshold', kind: 'threshold', operator: '<', threshold: 0 },
  { ...base, id: 'range', kind: 'range', minimum: 0, maximum: 95 },
  { ...base, id: 'rate', kind: 'rate', maximumAbsoluteRate: 0.5 },
  { ...base, id: 'decrease', kind: 'decrease-rate', maximumDecreaseRate: 0.5 },
  {
    ...base,
    id: 'window',
    kind: 'window-decrease',
    windowMs: 20_000,
    toleranceMs: 0,
    maximumDecrease: 5,
  },
  { ...base, id: 'frozen', kind: 'frozen', minimumDurationMs: 20_000, tolerance: 0 },
];
const profile = profileWith({ channels: { speed }, rules });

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

  it.each(['wrong unit', 'absent unit', 'absent measurement', 'invalid measurement'] as const)(
    'restarts every numeric rule after an observation with %s and retains its integrity evidence',
    (reason) => {
      const samples = [90, -10, 20, 0, 0, 0, -10].map((value, i) =>
        makeSample(i, { measurements: { speed: value } }),
      );
      const bad = samples[1]!;
      if (reason === 'wrong unit') bad.units.speed = 'm/s';
      if (reason === 'absent unit') delete bad.units.speed;
      if (reason === 'absent measurement') delete bad.measurements.speed;
      if (reason === 'invalid measurement') bad.measurements.speed = Number.NaN;
      const run = makeRun(samples);
      const snapshot = structuredClone(run.samples);
      const analysis = analyzeTelemetryRun(run, profile);
      const indices = (id: string) =>
        analysis.findings.filter((f) => f.ruleId === id).map((f) => f.evidence.sampleIndices);
      expect(indices('threshold')).toEqual([[6]]);
      expect(indices('range')).toEqual([[6]]);
      expect(indices('rate')).toEqual([
        [2, 3],
        [5, 6],
      ]);
      expect(indices('decrease')).toEqual([
        [2, 3],
        [5, 6],
      ]);
      expect(indices('window')).toEqual([
        [2, 4],
        [4, 6],
      ]);
      expect(indices('frozen')).toEqual([[3, 5]]);
      const integrityRule = {
        'wrong unit': 'profile.unit.mismatch',
        'absent unit': 'schema.unit.missing',
        'absent measurement': 'data.value.missing',
        'invalid measurement': 'data.value.nonfinite',
      }[reason];
      expect(indices(integrityRule)).toEqual([[1]]);
      expect(run.samples).toEqual(snapshot);
      expect(buildDiagnosticReport(run, analysis).analysis).toHaveProperty(
        'measurementPolicy',
        'profile-exact-unit.v1',
      );
    },
  );

  it('restarts a constant signal at its first usable reading while a separate valid channel keeps its frozen interval', () => {
    const samples = Array.from({ length: 5 }, (_, i) =>
      makeSample(i, { measurements: { speed: 20, fuel: 20 } }),
    );
    samples[1]!.units.speed = 'kt';
    const frozen = { ...base, kind: 'frozen', minimumDurationMs: 20_000, tolerance: 0 } as const;
    const runProfile = profileWith({
      channels: { speed, fuel: includedBaselineProfile.channels.fuel! },
      rules: [
        { ...frozen, id: 'frozen.speed' },
        { ...frozen, id: 'frozen.fuel', channel: 'fuel' },
      ],
    });
    const findings = analyzeTelemetryRun(makeRun(samples), runProfile).findings;
    expect(
      findings
        .filter((f) => f.ruleId.startsWith('frozen.'))
        .map((f) => [f.ruleId, f.evidence.sampleIndices]),
    ).toEqual([
      ['frozen.fuel', [0, 2]],
      ['frozen.speed', [2, 4]],
    ]);
  });

  it('keeps missing optional channels quiet and diagnoses present incompatible optional measurements', () => {
    const sample = makeSample(0, { measurements: { speed: -10 }, units: { speed: 'm/s' } });
    const optional = profileWith({ channels: { speed: { ...speed, required: false } }, rules });
    const run = makeRun([sample, makeSample(1, { measurements: { airspeed: -10 } })]);
    const report = analyzeTelemetryRun(run, optional);
    expect(report.findings.map((f) => [f.ruleId, f.sampleIndex])).toEqual([
      ['profile.unit.mismatch', 0],
    ]);
    const { measurementPolicy, ...historical } = report;
    expect(measurementPolicy).toBe('profile-exact-unit.v1');
    expect(buildDiagnosticReport(run, historical).analysis).not.toHaveProperty('measurementPolicy');
  });

  it('breaks history at a source quarantine or unattributed row, while retaining timing, sequence and other sources', async () => {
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
    const analysis = analyzeTelemetryRun(run, profile);
    const events = (id: string) =>
      analysis.findings
        .filter((f) => f.ruleId === id)
        .map((f) => [f.sourceId, f.sampleIndex, f.evidence.sampleIndices]);
    expect(events('window')).toEqual([['b', 2, [1, 2]]]);
    expect(events('rate')).toEqual([
      ['b', 2, [1, 2]],
      ['a', 7, [5, 7]],
      ['b', 6, [4, 6]],
    ]);
    expect(events('sequence.value.gap').map((e) => e.slice(0, 2))).toEqual([
      ['a', 3],
      ['b', 2],
    ]);
    expect(events('time.timestamp.gap').map((e) => e.slice(0, 2))).toEqual([
      ['a', 3],
      ['b', 2],
    ]);
  });
});
