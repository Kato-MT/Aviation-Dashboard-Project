import { expect, test } from '@playwright/test';

test('TC-CSV-021 shows the field counts and physical line while retaining the adjacent sample', async ({
  page,
}) => {
  await page.goto('./');
  const csv =
    'timestamp,altitude_ft,speed_kts,fuel_pct,notes\r\n00:00,90,80,65,"two\r\nlines"\r\n\r\n00:10,75,91,81,64,accidental\r\n00:20,92,82,63,';
  await page
    .locator('#telemetry-file')
    .setInputFiles({ name: 'width.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await expect(page.locator('#metric-accepted')).toHaveText('2');
  await expect(page.locator('#metric-quarantined')).toHaveText('1');
  await expect(page.locator('#metric-total')).toContainText('3 received');
  await page.getByRole('tab', { name: /Diagnostics/ }).click();
  const panel = page.locator('#quarantine-list');
  await expect(panel).toContainText('physical line 5 has 6 fields');
  await expect(panel).toContainText('header declares 5');
  await expect(panel).not.toContainText('accidental');
});
