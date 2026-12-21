import { describe, expect, it } from 'vitest';
import wireSchema from '../../schemas/validation-summary.v1.schema.json';
import { legacyCsvAdapter, versionedJsonAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core/rule-engine';
import type { TelemetryRun, ValidationIssue } from '../../src/core/types';
import { buildValidationSummary } from '../../src/export/validationSummary';
import { includedBaselineProfile } from '../../src/profiles/included-baseline';
import { makeRun } from './helpers';

const emptyCounts = {
  occurrences: 0,
  affectedRowCount: 0,
  affectedRowNumbers: [],
  runLevelOccurrences: 0,
  fatalOccurrences: 0,
};

describe('TC-EXP-007 content-free validation summary', () => {
  it('handles every wire-schema code without accepting caller-defined extensions', () => {
    const run = makeRun([]);
    const codes = wireSchema.properties.byCode.items.properties.code.enum;
    run.validationIssues = codes.map((code) => ({
      code: code as ValidationIssue['code'],
      disposition: 'fatal',
      message: 'private',
    }));
    run.fatal = true;
    expect(buildValidationSummary(run).byCode.map((group) => group.code)).toEqual(codes);
  });

  it('counts repeated canonical issues once per occurrence and deduplicates their recorded locations', async () => {
    const secret = 'fixture-private-marker';
    const good = {
      sourceId: secret,
      timestamp: '2026-01-01T00:00:00Z',
      measurements: { altitude: 987654321 },
      units: { altitude: 'ft' },
    };
    const run = await versionedJsonAdapter.parse({
      schemaVersion: 'telemetry.v1',
      runId: secret,
      title: secret,
      sources: [{ sourceId: secret, label: secret, units: { altitude: 'ft' } }],
      samples: [
        good,
        { ...good, timestamp: secret, qualityFlags: [secret, secret] },
        { ...good, qualityFlags: [secret] },
      ],
    });
    expect(run.quarantinedRows).toHaveLength(2);
    const expected = {
      schemaVersion: 'validation-summary.v1',
      receivedRecords: 3,
      acceptedRecords: 1,
      quarantinedRecords: 2,
      fatal: false,
      issues: { ...emptyCounts, occurrences: 4, affectedRowCount: 2, affectedRowNumbers: [2, 3] },
      byCode: [
        {
          code: 'INVALID_QUALITY_FLAG',
          ...emptyCounts,
          occurrences: 3,
          affectedRowCount: 2,
          affectedRowNumbers: [2, 3],
        },
        {
          code: 'INVALID_TIMESTAMP',
          ...emptyCounts,
          occurrences: 1,
          affectedRowCount: 1,
          affectedRowNumbers: [2],
        },
      ],
    };
    expect(buildValidationSummary(run)).toStrictEqual(expected);
    run.validationIssues.reverse();
    expect(buildValidationSummary(run)).toStrictEqual(expected);
  });

  it('keeps explicit fatal CSV line references even when no data rows were evaluated', async () => {
    const run = await legacyCsvAdapter.parse('\r\n\r\nprivate-header\r\nprivate-value');
    const located = {
      occurrences: 4,
      affectedRowCount: 1,
      affectedRowNumbers: [3],
      fatalOccurrences: 4,
      runLevelOccurrences: 0,
    };
    expect(buildValidationSummary(run)).toStrictEqual({
      schemaVersion: 'validation-summary.v1',
      receivedRecords: 1,
      acceptedRecords: 0,
      quarantinedRecords: 0,
      fatal: true,
      issues: located,
      byCode: [{ code: 'MISSING_HEADER', ...located }],
    });
  });

  it('preserves rowless run-level counts without manufacturing locations', async () => {
    const run = await legacyCsvAdapter.parse('');
    const summary = buildValidationSummary(run);
    expect(summary.issues).toEqual({
      ...emptyCounts,
      occurrences: 5,
      runLevelOccurrences: 5,
      fatalOccurrences: 5,
    });
    expect(summary.byCode).toEqual(
      [1, 4].map((n, i) => ({
        code: i ? 'MISSING_HEADER' : 'EMPTY_INPUT',
        ...emptyCounts,
        occurrences: n,
        runLevelOccurrences: n,
        fatalOccurrences: n,
      })),
    );
  });

  it('excludes diagnostics on accepted samples from adapter totals', () => {
    const run = makeRun();
    run.samples[0]!.measurements.speed = 700;
    expect(analyzeTelemetryRun(run, includedBaselineProfile).findings.length).toBeGreaterThan(0);
    expect(buildValidationSummary(run)).toStrictEqual({
      schemaVersion: 'validation-summary.v1',
      receivedRecords: 3,
      acceptedRecords: 3,
      quarantinedRecords: 0,
      fatal: false,
      issues: emptyCounts,
      byCode: [],
    });
  });

  it.each([
    { code: 'x-private-code' },
    { code: '__proto__' },
    { code: 'constructor' },
    { code: {} },
    { disposition: 'x-private-disposition' },
    { rowNumber: 0 },
    { rowNumber: -1 },
    { rowNumber: 0.5 },
    { rowNumber: 2 ** 53 },
    { rowNumber: null },
    { rowNumber: 'x-private-number' },
  ])('refuses unsupported issue fields without echoing them', (fields) => {
    const run = makeRun();
    run.validationIssues = [
      {
        code: 'BLANK_VALUE',
        disposition: 'recoverable',
        message: 'private',
        ...fields,
      } as ValidationIssue,
    ];
    expect(() => buildValidationSummary(run)).toThrowError(
      /^Unsupported validation issue in summary\.$/,
    );
  });

  it('refuses invalid totals or fatal state without reflecting run content', () => {
    const run = makeRun();
    for (const fields of [
      { totalRows: Number.NaN },
      { acceptedRecords: 'private' },
      { quarantinedRecords: -1 },
      { acceptedRecords: 8 },
    ]) {
      const provenance = { ...run.provenance, ...fields } as TelemetryRun['provenance'];
      expect(() => buildValidationSummary({ ...run, provenance })).toThrow(
        'Invalid validation summary totals',
      );
    }
    expect(() => buildValidationSummary({ ...run, fatal: true })).toThrow(
      'Inconsistent fatal validation status',
    );
  });
});
