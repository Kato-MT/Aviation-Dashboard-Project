import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';

test('TC-JSON-010 shows mixed-row timestamp reasons and the original upload digest', async ({
  page,
}) => {
  const timestamp = '2026-12-02T12:00:00';
  const samples = [timestamp + 'Z', timestamp, '2026-04-31T12:00:00Z'].map((value, index) => ({
    sourceId: 'synthetic-clock',
    sequence: index,
    timestamp: value,
    measurements: { altitude: 1500, speed: 180, fuel: 90 },
  }));
  const doc = {
    schemaVersion: 'telemetry.v1',
    runId: 'clock-café',
    sources: [{ sourceId: 'synthetic-clock', units: { altitude: 'ft', speed: 'kt', fuel: '%' } }],
    samples,
  };
  const bytes = Buffer.from('\uFEFF' + JSON.stringify(doc, null, 2).replaceAll('\n', '\r\n'));
  await page.goto('./');
  await page
    .locator('#telemetry-file')
    .setInputFiles({ name: 'clock.json', mimeType: 'application/json', buffer: bytes });
  await expect(page.locator('#metric-quarantined')).toHaveText('2');
  await page.getByRole('tab', { name: /Diagnostics/ }).click();
  const quarantine = page.locator('#quarantine-list');
  await expect(quarantine.locator('article').nth(0)).toContainText('Missing time zone');
  await expect(quarantine.locator('article').nth(0)).toContainText(timestamp);
  await expect(quarantine.locator('article').nth(1)).toContainText(
    'Invalid Gregorian calendar date',
  );
  await page.getByRole('tab', { name: /Configuration/ }).click();
  await expect(page.locator('#config-hash')).toHaveText(
    createHash('sha256').update(bytes).digest('hex'),
  );
  const upload = page.locator('#telemetry-file');
  await upload.setInputFiles({
    name: 'bad-encoding.json',
    mimeType: 'application/json',
    buffer: Buffer.from([0xff]),
  });
  await expect(page.locator('#message-banner')).toContainText('invalid UTF-8');
  const valid = Buffer.from(JSON.stringify({ ...doc, samples: samples.slice(0, 1) }));
  await upload.setInputFiles({ name: 'valid.json', mimeType: 'application/json', buffer: valid });
  await expect(page.locator('#config-hash')).toHaveText(
    createHash('sha256').update(valid).digest('hex'),
  );
  await expect(page.locator('#message-banner')).toBeHidden();
});
