import { expect, it } from 'vitest';
import { legacyCsvAdapter, versionedJsonAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core';
import { includedBaselineProfile } from '../../src/profiles';
import { versionedDocument } from '../core/helpers';

const header = 'timestamp,altitude_ft,speed_kts,fuel_pct';

it('TC-CSV-015 preserves row evidence and later finding locations after a multiline rejection', async () => {
  const csv = [
    header + ',note',
    '00:00,1000,200,90,first',
    '00:05,,999,NaN,"bad, sample\ninspect ""fuel"""',
    '00:10,1100,600,89,last',
  ].join('\r\n');
  const run = await legacyCsvAdapter.parse(csv, { sourceId: 'synthetic-a' });
  expect(run.provenance).toMatchObject({ totalRows: 3, acceptedRecords: 2, quarantinedRecords: 1 });
  expect(run.quarantinedRows).toMatchObject([
    {
      rowNumber: 3,
      sourceId: 'synthetic-a',
      raw: { note: 'bad, sample\ninspect "fuel"', speed_kts: '999' },
      issues: [
        { code: 'BLANK_VALUE', channel: 'altitude' },
        { code: 'NONFINITE_VALUE', channel: 'fuel' },
      ],
    },
  ]);
  const result = analyzeTelemetryRun(run, includedBaselineProfile);
  expect(result.findings.filter((item) => item.origin === 'rule-engine')).toMatchObject([
    { ruleId: 'baseline.overspeed', rowNumber: 4, sampleIndex: 1, observedValue: 600 },
    {
      ruleId: 'core.rate.speed',
      observedValue: 40,
      evidence: { sampleIndices: [0, 1], elapsedMs: 10000, previousValue: 200 },
    },
  ]);
});

it('TC-JSON-009 keeps explicit sequence mapping and diagnostics through JSON replay', async () => {
  const csv = [
    header + ',sequence,packet',
    '00:00,1000,200,90,100,0',
    '00:10,1100,201,89,101,',
    '00:20,1200,202,88,102,0',
  ].join('\n');
  const original = await legacyCsvAdapter.parse(csv, { fieldMappings: { sequence: 'packet' } });
  const replay = await versionedJsonAdapter.parse(JSON.stringify(versionedDocument(original)));

  for (const run of [original, replay]) {
    expect(run.samples.map((sample) => sample.sequence)).toEqual([0, undefined, 0]);
    expect(analyzeTelemetryRun(run, includedBaselineProfile).findings).toMatchObject([
      { ruleId: 'sequence.value.missing', sampleIndex: 1 },
      { ruleId: 'sequence.value.duplicate', sampleIndex: 2, observedValue: 0 },
    ]);
  }
});
