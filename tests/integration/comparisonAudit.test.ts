import { expect, it } from 'vitest';
import { legacyCsvAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core';
import { serializeDiagnosticReport } from '../../src/export';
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
