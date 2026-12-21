import { expect, it } from 'vitest';
import { legacyCsvAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core';
import { parseCsv } from '../../src/adapters/csv-parser';
import { exportFindingsCsv, serializeDiagnosticReport } from '../../src/export';
import { includedBaselineProfile } from '../../src/profiles';
import { createVerificationRun } from '../../src/verification';

const csv = (...rows: string[]) =>
  legacyCsvAdapter.parse(['timestamp,altitude_ft,speed_kts,fuel_pct', ...rows].join('\n'), {
    sourceId: 'synthetic-a',
  });

async function compare(before: string[], after: string[]) {
  const baseline = await csv(...before);
  const candidate = await csv(...after);
  const analysis = analyzeTelemetryRun(candidate, includedBaselineProfile);
  const verification = createVerificationRun(
    baseline,
    analyzeTelemetryRun(baseline, includedBaselineProfile),
    candidate,
    analysis,
  );
  return { candidate, analysis, verification };
}

it('TC-VER-006 keeps a persisting sample identifiable when a rejected row shifts its location', async () => {
  const sample = '00:10,1000,600,90';
  const { candidate, analysis, verification } = await compare(
    [sample],
    ['00:00,bad,200,91', sample],
  );
  const report = JSON.parse(serializeDiagnosticReport(candidate, analysis, verification));
  expect(report.run.provenance.quarantinedRecords).toBe(1);
  expect(report.verification).toMatchObject({
    status: 'fail',
    summary: { resolved: 0, persisting: 1, newlyIntroduced: 1 },
    persisting: [
      {
        baseline: { ruleId: 'baseline.overspeed', sampleIndex: 0, rowNumber: 2 },
        candidate: { ruleId: 'baseline.overspeed', sampleIndex: 0, rowNumber: 3 },
      },
    ],
    newlyIntroduced: [
      {
        candidate: {
          ruleId: 'data.value.nonnumeric',
          rowNumber: 2,
          evidence: { validationDisposition: 'recoverable' },
        },
      },
    ],
  });
});

it('classifies multiple blank fields on one row independently by channel', async () => {
  const valid = '00:10,1000,200,90';
  const { verification } = await compare(['00:00,,200,', valid], ['00:00,1000,,', valid]);
  expect(verification.summary).toEqual({ resolved: 1, persisting: 1, newlyIntroduced: 1 });
  const blank = { ruleId: 'data.value.blank', rowNumber: 2 };
  expect(verification.resolved[0]?.baseline).toMatchObject({ ...blank, channel: 'altitude' });
  expect(verification.persisting[0]).toMatchObject({
    baseline: { ...blank, channel: 'fuel' },
    candidate: { ...blank, channel: 'fuel' },
  });
  expect(verification.newlyIntroduced[0]?.candidate).toMatchObject({ ...blank, channel: 'speed' });
});

it('TC-VER-009 keeps event identity and comparison order stable across translated labels', async () => {
  const run = await csv('00:00,62000,610,102');
  const original = analyzeTelemetryRun(run, includedBaselineProfile);
  const translated = analyzeTelemetryRun(run, {
    ...includedBaselineProfile,
    rules: includedBaselineProfile.rules.map((rule) => ({ ...rule, label: 'Alerta' })),
  });
  const comparison = createVerificationRun(run, original, run, {
    ...translated,
    findings: [...translated.findings].reverse(),
  });
  expect(comparison.summary).toEqual({ resolved: 0, persisting: 3, newlyIntroduced: 0 });
  expect(comparison.persisting.map(({ candidate }) => candidate?.ruleId)).toEqual([
    'baseline.overspeed',
    'core.range.altitude',
    'core.range.fuel',
  ]);
  for (const { baseline, candidate } of comparison.persisting) {
    expect(candidate?.ruleLabel).toBe('Alerta');
    expect(baseline?.ruleLabel).not.toBe(candidate?.ruleLabel);
    expect(candidate?.fingerprint).toBe(baseline?.fingerprint);
  }
});

it('keeps duplicate-time violations distinct when only the second reading is repaired', async () => {
  const first = '00:00,1000,600,90';
  const { verification } = await compare([first, first], [first, '00:00,1000,510,90']);
  expect(verification.status).toBe('pass');
  expect(verification.resolved).toMatchObject([
    { baseline: { ruleId: 'baseline.overspeed', sampleIndex: 1, rowNumber: 3 } },
  ]);
  const retained = verification.persisting.filter(
    (entry) => entry.baseline?.ruleId === 'baseline.overspeed',
  );
  expect(retained).toMatchObject([
    {
      baseline: { sampleIndex: 0, rowNumber: 2 },
      candidate: { sampleIndex: 0, rowNumber: 2 },
    },
  ]);
  expect(verification.resolved[0]?.baseline?.timestamp).toBe(retained[0]?.candidate?.timestamp);
  expect(verification.resolved[0]?.fingerprint).not.toBe(retained[0]?.fingerprint);
});

it('TC-VER-007 exports a clean candidate without losing the baseline repair record', async () => {
  const baseline = await csv('00:00,1000,600,90');
  const candidate = await csv('00:00,1000,210,90');
  const analysis = analyzeTelemetryRun(candidate, includedBaselineProfile);
  const createdAt = '2026-07-17T15:00:00.000Z';
  const generatedAt = '2026-07-18T03:00:00.000Z';
  const comparison = createVerificationRun(
    baseline,
    analyzeTelemetryRun(baseline, includedBaselineProfile),
    candidate,
    analysis,
    { verificationId: 'synthetic-repair', createdAt },
  );
  const snapshot = JSON.parse(
    serializeDiagnosticReport(candidate, analysis, comparison, { generatedAt }),
  );
  expect(snapshot).toMatchObject({
    generatedAt,
    analysis: { findings: [] },
    verification: {
      verificationId: 'synthetic-repair',
      createdAt,
      status: 'pass',
      baseline: { datasetSha256: baseline.provenance.datasetSha256, findingCount: 1 },
      candidate: { datasetSha256: candidate.provenance.datasetSha256, findingCount: 0 },
      resolved: [{ baseline: { ruleId: 'baseline.overspeed', observedValue: 600 } }],
      persisting: [],
      newlyIntroduced: [],
    },
  });
  expect(snapshot.verification.resolved[0]).not.toHaveProperty('candidate');
});

it('TC-EXP-004 joins an exported rate finding to the regression and both contributing samples', async () => {
  const start = '00:00,1000,200,90';
  const { analysis, verification } = await compare(
    [start, '00:10,1000,210,90'],
    [start, '00:10,1000,600,90'],
  );
  const change = verification.newlyIntroduced.find(
    (entry) => entry.candidate?.ruleId === 'core.rate.speed',
  );
  expect(change).toBeDefined();
  const { records, errors } = parseCsv(exportFindingsCsv(analysis.findings));
  expect(errors).toEqual([]);
  const [columns, ...rows] = records;
  const entries = rows.map((row) => Object.fromEntries(columns!.map((key, i) => [key, row[i]])));
  expect(entries).toHaveLength(2);
  const rate = entries.find((row) => row['finding_id'] === change!.fingerprint);
  expect(rate).toMatchObject({
    rule_id: 'core.rate.speed',
    source_id: 'synthetic-a',
    channel: 'speed',
    sample_index: '1',
    row_number: '3',
    observed_value: '40',
  });
  expect(JSON.parse(rate!['evidence']!)).toMatchObject({
    sampleIndices: [0, 1],
    previousValue: 200,
    elapsedMs: 10000,
  });
});
