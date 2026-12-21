import { expect, it } from 'vitest';
import { versionedJsonAdapter } from '../../src/adapters';
import { analyzeTelemetryRun, TELEMETRY_SCHEMA_VERSION } from '../../src/core';
import { includedBaselineProfile } from '../../src/profiles';

const units = { altitude: 'ft', speed: 'kts', fuel: '%' };
const source = { sourceId: 'alpha', units };

function sample(index: number, sourceId = 'alpha') {
  return {
    sourceId,
    timestamp: new Date(index * 10000).toISOString(),
    measurements: { altitude: 1000 + index, speed: 200 + index, fuel: 90 - index },
  };
}

function parse(samples: unknown[], maxSamples = samples.length) {
  return versionedJsonAdapter.parse(
    {
      schemaVersion: TELEMETRY_SCHEMA_VERSION,
      sources: [source, { sourceId: 'bravo', units }],
      samples,
    },
    { limits: { maxSamples } },
  );
}

it('isolates sequence gaps across interleaved sources sharing timestamps and sequence numbers', async () => {
  const run = await parse([
    { ...sample(0), sequence: 0 },
    { ...sample(0, 'bravo'), sequence: 0 },
    { ...sample(1), sequence: 1 },
    { ...sample(1, 'bravo'), sequence: 3 },
  ]);
  const analysis = analyzeTelemetryRun(run, includedBaselineProfile);
  expect(analysis.analyzedRecords).toBe(4);
  expect(analysis.findings).toMatchObject([
    {
      ruleId: 'sequence.value.gap',
      sourceId: 'bravo',
      sampleIndex: 3,
      rowNumber: 4,
      evidence: { previousSequence: 0, missingCount: 2 },
    },
  ]);
});

it('quarantines a blank unit but analyzes a mismatched unit without changing later samples', async () => {
  const run = await parse([
    { ...sample(0), units: { speed: '  ' } },
    { ...sample(1), units: { speed: ' m/s ' } },
    sample(2),
  ]);
  expect(run.quarantinedRows).toMatchObject([
    { rowNumber: 1, issues: [{ code: 'MISSING_UNIT', channel: 'speed' }] },
  ]);
  expect(run.samples.map((entry) => entry.units)).toEqual([{ ...units, speed: 'm/s' }, units]);
  const analysis = analyzeTelemetryRun(run, includedBaselineProfile);
  expect(analysis.analyzedRecords).toBe(2);
  expect(analysis.findings).toMatchObject([
    { ruleId: 'schema.unit.missing', rowNumber: 1, channel: 'speed' },
    { ruleId: 'profile.unit.mismatch', rowNumber: 2, channel: 'speed', observedValue: 'm/s' },
  ]);
});
