import { expect, it } from 'vitest';
import { legacyCsvAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core';
import { includedBaselineProfile } from '../../src/profiles';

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
