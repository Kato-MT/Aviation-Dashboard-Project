import { describe, expect, it } from 'vitest';
import { parseCsv, recordsToObjects } from '../../src/adapters/csv-parser';
import { legacyCsvAdapter } from '../../src/adapters/legacy-csv';
import { analyzeTelemetryRun } from '../../src/core/rule-engine';
import { buildDiagnosticReport } from '../../src/export/reports';
import { includedBaselineProfile } from '../../src/profiles/included-baseline';

const header = 'timestamp,altitude_ft,speed_kts,fuel_pct,observer';

describe('TC-CSV-021 exact width and physical record locations', () => {
  it.each(['\n', '\r', '\r\n'])(
    'locates records across blank lines and quoted newlines using %j',
    async (newline) => {
      const text = [
        '',
        header,
        '00:00,90,80,65,"a',
        'b,c"',
        '  ',
        '00:10,75,91,81,64,private-cell',
        '00:20,92,82,63',
        '00:30,93,83,62,',
        '00:40,94,broken,61,""',
      ].join(newline);
      expect(parseCsv(text).recordStartLines).toEqual([2, 3, 6, 7, 8, 9]);
      expect(parseCsv(text).records[1]![4]).toBe('a' + newline + 'b,c');
      const run = await legacyCsvAdapter.parse(text);
      expect(run).toMatchObject({
        fatal: false,
        adapterVersion: '2.1.0',
        provenance: { totalRows: 5, acceptedRecords: 2, quarantinedRecords: 3 },
      });
      expect(
        run.samples.map((s) => [
          s.rowNumber,
          s.measurements.altitude,
          s.measurements.speed,
          s.measurements.fuel,
        ]),
      ).toEqual([
        [3, 90, 80, 65],
        [8, 93, 83, 62],
      ]);
      expect(run.quarantinedRows.map((r) => [r.rowNumber, r.issues.map((i) => i.code)])).toEqual([
        [6, ['MALFORMED_CSV']],
        [7, ['MALFORMED_CSV']],
        [9, ['NONNUMERIC_VALUE']],
      ]);
      expect(run.validationIssues[0]).toMatchObject({
        sourceId: 'synthetic-source-1',
        rowNumber: 6,
        observedValue: 6,
        expectedCondition: expect.stringContaining('5 CSV fields'),
      });
      const analysis = analyzeTelemetryRun(run, includedBaselineProfile);
      expect(JSON.stringify(buildDiagnosticReport(run, analysis))).not.toContain('private-cell');
      const report = buildDiagnosticReport(run, analysis, undefined, { includeSourceData: true });
      expect(report.run.quarantinedRows[0]?.raw).toEqual({
        cells: ['00:10', '75', '91', '81', '64', 'private-cell'],
      });
      expect(report.run.quarantinedRows[1]?.raw).toEqual({ cells: ['00:20', '92', '82', '63'] });
      expect(
        analysis.findings.some((f) => f.ruleId === 'schema.csv.malformed' && f.rowNumber === 6),
      ).toBe(true);
      expect(() => recordsToObjects(parseCsv(text).records)).toThrow(/fields/);
      expect(
        (await legacyCsvAdapter.parse(text, { limits: { maxSamples: 4 } })).validationIssues[0]
          ?.code,
      ).toBe('SAMPLE_LIMIT_EXCEEDED');
    },
  );

  it('accepts explicitly empty optional sequence in reordered mapped data and rejects shifted short data', async () => {
    const text =
      'seq,time,kts,ft,pct,comment\n,00:00,180,1200,90,""\n0,00:01,181,1201,89,\n00:02,182,1202,88,123';
    const result = await legacyCsvAdapter.parse(text, {
      fieldMappings: {
        sequence: 'seq',
        timestamp: 'time',
        speed: 'kts',
        altitude: 'ft',
        fuel: 'pct',
      },
      unitMappings: { speed: 'kts', altitude: 'ft', fuel: '%' },
    });
    expect(result.samples.map((s) => [s.rowNumber, s.sequence, s.measurements.altitude])).toEqual([
      [2, undefined, 1200],
      [3, 0, 1201],
    ]);
    expect(result.quarantinedRows[0]).toMatchObject({
      rowNumber: 4,
      issues: [{ code: 'MALFORMED_CSV' }],
    });
  });

  it('locates quote errors inside a multiline record, including a later field opened before EOF', async () => {
    const prefix = '\r\n' + header + '\n00:00,90,80,65,"first\rline"\r\n';
    const unexpected = await legacyCsvAdapter.parse(
      prefix + '00:10,"more\nlines",81,64,broken"field',
    );
    expect(unexpected).toMatchObject({
      fatal: true,
      samples: [],
      validationIssues: [
        {
          rowNumber: 6,
          code: 'MALFORMED_CSV',
          message: expect.stringContaining('physical line 6'),
        },
      ],
    });
    const unclosed = await legacyCsvAdapter.parse(
      prefix + '00:10,"more\nlines",81,64,"open\r\nto EOF',
    );
    expect(unclosed).toMatchObject({
      fatal: true,
      samples: [],
      validationIssues: [
        {
          rowNumber: 6,
          code: 'MALFORMED_CSV',
          message: expect.stringContaining('end of input on line 7'),
        },
      ],
    });
    const duplicate = await legacyCsvAdapter.parse(
      '\r\n\r' + header + ',observer\r00:00,90,80,65,a,b',
    );
    expect(duplicate).toMatchObject({
      fatal: true,
      validationIssues: [{ rowNumber: 3, code: 'MALFORMED_CSV' }],
    });
  });
});
