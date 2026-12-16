import { expect, test } from '@playwright/test';

test('TC-UI-018 keeps profile units, missing channels and observed zero distinct through replay and export', async ({
  page,
}) => {
  await page.goto('./');
  const document = {
    schemaVersion: 'telemetry.v1',
    profile: { id: 'generic-fixed-wing', version: '1.0.0' },
    sources: [
      {
        sourceId: 'fixed',
        units: {
          airspeed: 'kts',
          speed: 'kts',
          fuel: '%',
          altitude: 'ft',
          verticalRate: 'ft/min',
          vibration: 'g',
        },
      },
    ],
    samples: [
      {
        measurements: {
          airspeed: 700,
          speed: 31,
          fuel: 74,
          altitude: 900,
          verticalRate: 10,
          vibration: 0.2,
        },
        units: { airspeed: 'km/h' },
      },
      { measurements: { speed: 99, fuel: 73, altitude: 902, verticalRate: 9, vibration: 0.2 } },
      {
        measurements: {
          airspeed: 0,
          speed: 173,
          fuel: 72,
          altitude: 905,
          verticalRate: 11,
          vibration: 0.2,
        },
      },
    ].map((row, i) => ({
      sourceId: 'fixed',
      sequence: i,
      timestamp: `2026-06-01T00:00:0${i}Z`,
      ...row,
    })),
  };
  await page.locator('#telemetry-file').setInputFiles({
    name: 'fixed.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(document)),
  });
  await expect(page.locator('#metric-accepted')).toHaveText('3');
  await expect(page.locator('#chart-speed-value')).toContainText('700 km/h');
  await expect(page.locator('#reading-speed-note')).toContainText('requires kts');
  await expect(page.locator('#reading-speed-note')).toContainText('raw number');
  await expect(page.locator('#meter-speed')).toBeHidden();
  const slider = page.locator('#replay-slider');
  await slider.press('ArrowRight');
  await expect(page.locator('#reading-speed')).toHaveText('Missing');
  await expect(page.locator('#meter-speed')).toBeHidden();
  await slider.press('ArrowRight');
  await expect(page.locator('#chart-speed-value')).toHaveText('0 kt');
  await expect(page.locator('#meter-speed')).toHaveAttribute('aria-valuetext', '0 kt');
  await expect(page.locator('#meter-speed')).toBeVisible();
  await page.locator('#tab-configuration').click();
  const next = page.waitForEvent('download');
  await page.locator('#export-run').click();
  const stream = await (await next).createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const report = JSON.parse(Buffer.concat(chunks).toString());
  expect(report.analysis).not.toHaveProperty('measurementPolicy');
  expect(report.analysis.findings.map((f: { ruleId: string }) => f.ruleId)).toEqual([
    'fixed.range.airspeed',
    'profile.unit.mismatch',
    'data.value.missing',
  ]);
  expect(report.run.samples).toBeUndefined();
});
