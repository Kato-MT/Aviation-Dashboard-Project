import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('TC-UI-023 opens an exact endpoint comparison without moving replay and clears it when the source changes', async ({
  page,
}) => {
  const units = { altitude: 'ft', airspeed: 'kts', speed: 'kts', fuel: '%' };
  const file = {
    schemaVersion: 'telemetry.v1',
    profile: { id: 'generic-fixed-wing', version: '1.0.0' },
    sources: ['first', 'second'].map((sourceId) => ({ sourceId, units })),
    samples: [
      {
        sourceId: 'first',
        timestamp: '2026-01-01T00:00:00Z',
        measurements: { altitude: 100, airspeed: 0, speed: 55, fuel: 10 },
      },
      {
        sourceId: 'second',
        timestamp: '2026-01-01T00:00:30Z',
        measurements: { speed: 3, fuel: 9 },
      },
      {
        sourceId: 'first',
        timestamp: '2026-01-01T00:01:00Z',
        measurements: { altitude: 100.125, speed: 65, fuel: 8.75 },
        units: { altitude: 'm' },
      },
    ],
  };
  await page.goto('./');
  await page.locator('#telemetry-file').setInputFiles({
    name: 'endpoints.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  });
  await expect(page.locator('#replay-position')).toHaveText('1 / 3');
  await page.locator('#monitor-intervals > summary').press('Enter');
  const row = page.locator('#monitor-interval-list > li').first();
  await page.keyboard.press('Tab');
  await expect(row.getByRole('button', { name: 'Start at record 1' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const button = row.getByRole('button', { name: /Compare endpoint readings/ });
  await expect(button).toBeFocused();
  await page.keyboard.press('Space');
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#replay-position')).toHaveText('1 / 3');
  const panel = row.getByRole('region', { name: /Source first · start record 1, end record 3/ });
  await expect(panel.locator('[data-channel="altitude"] dd')).toHaveText([
    '100 ft',
    '100.125 m · Unit mismatch (requires ft)',
    'Unavailable · check end',
  ]);
  await expect(panel.getByRole('heading', { name: 'Airspeed' })).toBeVisible();
  await expect(panel.locator('[data-channel="speed"] dd')).toHaveText([
    '0 kt',
    'Missing',
    'Unavailable · check end',
  ]);
  await expect(panel.locator('[data-channel="fuel"] dd')).toHaveText([
    '10 %',
    '8.75 %',
    '-1.25 percentage points',
  ]);
  const audit = await new AxeBuilder({ page }).include('#monitor-intervals').analyze();
  expect(
    audit.violations.filter(({ impact }) => impact === 'critical' || impact === 'serious'),
  ).toEqual([]);
  await page.locator('#monitor-axis').selectOption('elapsed');
  await row.getByRole('button', { name: 'End at record 3' }).click();
  await expect(page.locator('#replay-position')).toHaveText('3 / 3');
  await expect(panel).toBeVisible();
  await button.press('Enter');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await page.locator('#replay-slider').press('ArrowLeft');
  await expect(page.locator('#monitor-interval-summary')).toContainText('Source second');
  await expect(page.locator('[data-interval-measurements]')).toHaveCount(0);
});
