import { test, expect } from '@playwright/test';
import { pairedTimingFixture } from '../campaign/pairedTimingFixture';

test('TC-CAM-021 shows paired active changes and keyboard-accessible evidence across evaluators', async ({
  page,
}) => {
  const [left, right] = await Promise.all([
    pairedTimingFixture(false),
    pairedTimingFixture(true, true),
  ]);
  await page.goto('./');
  await page.getByRole('tab', { name: /Investigation/ }).click();
  for (const [side, r] of [
    ['baseline', left],
    ['candidate', right],
  ] as const) {
    await page.locator('#campaign-compare-' + side).setInputFiles({
      name: side + '.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(r)),
    });
  }
  await page.getByRole('button', { name: 'Compare reports' }).click();
  await expect(page.locator('#campaign-compare-coverage')).toContainText(
    'Legacy first-onset outcome comparison withheld',
  );
  await expect(page.getByRole('region', { name: 'Paired active-window detections' })).toContainText(
    '2 determinate paired episodes',
  );
  const win = page.locator('.active-window').first();
  const lead = win.locator(':scope > summary');
  await expect(lead).toContainText(
    'Fixture GPS pulse · 10–12 s · baseline recovery at 15 s · candidate active at 10 s',
  );
  await lead.focus();
  await page.keyboard.press('Enter');
  await expect(win).toContainText('Baseline · episode A1');
  await win.getByText('Baseline eligible events (1)', { exact: true }).click();
  const event = win.getByText('Fixture GPS pulse · recovery · 15 s', { exact: true });
  await event.focus();
  await page.keyboard.press('Enter');
  await expect(
    win.getByText(/15000 ms · recovery .*series gpsAltitude .*eligible episodes A1/),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
