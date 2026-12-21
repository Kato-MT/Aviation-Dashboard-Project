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

it('checks the declared sample count before filtering malformed entries', async () => {
  const rows = [sample(0), null, sample(1)];
  const exact = await parse(rows, 3);
  expect(exact.provenance).toMatchObject({
    totalRows: 3,
    acceptedRecords: 2,
    quarantinedRecords: 1,
  });
  expect(analyzeTelemetryRun(exact, includedBaselineProfile)).toMatchObject({
    blocked: false,
    analyzedRecords: 2,
    findings: [{ ruleId: 'schema.document.mismatch', rowNumber: 2 }],
  });

  const over = await parse(rows, 2);
  expect(over.provenance).toMatchObject({
    totalRows: 3,
    acceptedRecords: 0,
    quarantinedRecords: 0,
  });
  expect(analyzeTelemetryRun(over, includedBaselineProfile)).toMatchObject({
    blocked: true,
    analyzedRecords: 0,
    findings: [{ ruleId: 'schema.input.sample-limit', observedValue: 3 }],
  });
});
