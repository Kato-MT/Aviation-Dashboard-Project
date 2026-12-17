import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('TC-UI-022 jumps between exact interval endpoints in either axis and tracks the selected source', async ({
  page,
}) => {
  await page.goto('./');
  const disclosure = page.locator('#monitor-intervals summary');
  const summary = page.locator('#monitor-interval-summary');
  const rows = page.locator('#monitor-interval-list > li');
  const units = { altitude: 'ft', speed: 'kts', fuel: '%' };
  const input = {
    schemaVersion: 'telemetry.v1',
    sources: ['alpha', 'beta', 'solo'].map((sourceId) => ({ sourceId, units })),
    samples: [
      ['alpha', 1000],
      ['beta', 9000],
      ['alpha', 21000],
      ['solo', 0],
      ['alpha', 21000],
      ['beta', 8001],
      ['alpha', 1000],
      ['alpha', 21000],
    ].map(([sourceId, time], i) => ({
      sourceId,
      timestamp: new Date(Number(time)).toISOString(),
      measurements: { altitude: 800, speed: 100 + i, fuel: 81 },
    })),
  };
  await page.locator('#telemetry-file').setInputFiles({
    name: 'intervals.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(input)),
  });
  await expect(page.locator('#replay-position')).toHaveText('1 / 8');
  await disclosure.focus();
  // Available synchronously, even before the browser dispatches the deferred toggle event.
  expect(await rows.count()).toBe(2);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(rows.first().getByRole('button', { name: 'Start at record 1' })).toBeFocused();
  await expect(summary).toContainText('Source alpha.');
  await expect(summary).toContainText('Showing 2 of 2 positive intervals');
  await expect(summary).toContainText('4 adjacent pairs in source order, 1 equal');
  await expect(summary).toContainText('1 backward');
  await expect(rows).toHaveCount(2);
  const audit = await new AxeBuilder({ page }).include('#monitor-intervals').analyze();
  expect(
    audit.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical'),
  ).toEqual([]);
  await expect(rows.first().locator('strong')).toHaveText('20 s');
  await expect(rows.first().locator('time')).toHaveText([
    '1970-01-01T00:00:01.000Z',
    '1970-01-01T00:00:21.000Z',
  ]);
  const end = rows.first().getByRole('button', { name: 'End at record 3' });
  await end.press('Enter');
  await expect(page.locator('#replay-position')).toHaveText('3 / 8');
  await expect(page.locator('#chart-speed-value')).toHaveText('102 kt');
  await expect(end).toBeFocused();
  await page.locator('#monitor-axis').selectOption('elapsed');
  await rows.last().getByRole('button', { name: 'Start at record 7' }).press('Space');
  await expect(page.locator('#replay-position')).toHaveText('7 / 8');
  await expect(page.locator('#chart-speed-value')).toHaveText('106 kt');
  await expect(page.locator('#monitor-axis')).toHaveValue('elapsed');
  const slider = page.locator('#replay-slider');
  await slider.press('Home');
  await slider.press('ArrowRight');
  await expect(summary).toContainText('Source beta.');
  await expect(summary).toContainText('1 backward');
  await expect(rows).toHaveCount(0);
  await slider.press('ArrowRight');
  await slider.press('ArrowRight');
  await expect(summary).toContainText('Only one accepted record');
  await expect(rows).toHaveCount(0);
});
