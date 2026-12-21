import { expect, it } from 'vitest';
import { legacyCsvAdapter, versionedJsonAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core';
import type { TelemetryRun } from '../../src/core/types';
import { serializeDiagnosticReport } from '../../src/export';
import { includedBaselineProfile } from '../../src/profiles';
import { createVerificationRun } from '../../src/verification';

import { versionedDocument } from '../core/helpers';

const header = 'timestamp,altitude_ft,speed_kts,fuel_pct';
const analyze = (run: TelemetryRun) => analyzeTelemetryRun(run, includedBaselineProfile);

it('TC-VER-004 separates a repair, a changed violation and a regression in one sample', async () => {
  const baseline = await legacyCsvAdapter.parse(header + '\n00:00,61000,600,90');
  const candidate = await legacyCsvAdapter.parse(header + '\n00:00,1000,620,105');
  const result = createVerificationRun(baseline, analyze(baseline), candidate, analyze(candidate));

  expect(result.status).toBe('fail');
  expect(result.summary).toEqual({ resolved: 1, persisting: 1, newlyIntroduced: 1 });
  expect(result.resolved[0]?.baseline?.ruleId).toBe('core.range.altitude');
  expect(result.persisting[0]).toMatchObject({
    baseline: { ruleId: 'baseline.overspeed', observedValue: 600 },
    candidate: { ruleId: 'baseline.overspeed', observedValue: 620 },
  });
  expect(result.newlyIntroduced[0]?.candidate?.ruleId).toBe('core.range.fuel');
});

it('blocks a comparison when a fatal baseline would make valid candidate findings look new', async () => {
  const baseline = await legacyCsvAdapter.parse('timestamp,speed_kts\n00:00,200');
  const candidate = await legacyCsvAdapter.parse(header + '\n00:00,1000,600,90');
  const result = createVerificationRun(baseline, analyze(baseline), candidate, analyze(candidate));

  expect(baseline.fatal).toBe(true);
  expect(candidate.fatal).toBe(false);
  expect(result.newlyIntroduced.map((item) => item.candidate?.ruleId)).toContain(
    'baseline.overspeed',
  );
  expect(result.status).toBe('blocked');
});

it('TC-VER-008 matches the same event across CSV and JSON while preserving distinct provenance', async () => {
  const baseline = await legacyCsvAdapter.parse(header + '\n00:00,1000,600,90');
  const candidate = await versionedJsonAdapter.parse(versionedDocument(baseline));
  const result = createVerificationRun(baseline, analyze(baseline), candidate, analyze(candidate));

  expect(result.status).toBe('pass');
  expect(result.summary).toEqual({ resolved: 0, persisting: 1, newlyIntroduced: 0 });
  expect(result.provenance).toMatchObject({
    baselineAdapterId: legacyCsvAdapter.id,
    candidateAdapterId: versionedJsonAdapter.id,
  });
  expect(result.baseline.datasetSha256).toBe(baseline.provenance.datasetSha256);
  expect(result.candidate.datasetSha256).toBe(candidate.provenance.datasetSha256);
  expect(result.baseline.datasetSha256).not.toBe(result.candidate.datasetSha256);
});

it('TC-EXP-002 keeps quarantined row payloads out of a later default export after opt-in', async () => {
  const run = await legacyCsvAdapter.parse(
    header + ',note\n00:00,1000,200,90,accepted\n00:10,invalid,210,85,quarantine-marker',
  );
  const analysis = analyze(run);
  const detailed = serializeDiagnosticReport(run, analysis, undefined, { includeSourceData: true });
  const standard = serializeDiagnosticReport(run, analysis);

  expect(detailed).toContain('quarantine-marker');
  expect(standard).not.toContain('quarantine-marker');
  expect(JSON.parse(standard).run.quarantinedRows).toEqual([
    { rowNumber: 3, sourceId: run.sources[0]?.sourceId, issueCodes: ['NONNUMERIC_VALUE'] },
  ]);
});

it('keeps identical violations on different sources separate during a source handoff', async () => {
  const csv = header + '\n00:00,1000,600,90';
  const baseline = await legacyCsvAdapter.parse(csv, { sourceId: 'left' });
  const candidate = await legacyCsvAdapter.parse(csv, { sourceId: 'right' });
  const result = createVerificationRun(baseline, analyze(baseline), candidate, analyze(candidate));

  expect(result.summary).toEqual({ resolved: 1, persisting: 0, newlyIntroduced: 1 });
  expect(result.resolved[0]?.baseline?.sourceId).toBe('left');
  expect(result.newlyIntroduced[0]?.candidate?.sourceId).toBe('right');
  expect(result.status).toBe('fail');
});
