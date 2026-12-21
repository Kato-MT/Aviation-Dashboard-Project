import { expect, it } from 'vitest';
import { legacyCsvAdapter } from '../../src/adapters';
import { analyzeTelemetryRun } from '../../src/core';
import type { TelemetryRun } from '../../src/core/types';
import { includedBaselineProfile } from '../../src/profiles';
import { createVerificationRun } from '../../src/verification';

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
