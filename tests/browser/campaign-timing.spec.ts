import { expect, test } from '@playwright/test';
import { timedCampaignFixture } from '../campaign/episodeTimingFixture';

test('TC-CAM-020 inspects saved supplemental timing and preserves the usable case after a rejected file', async ({
  page,
}) => {
  const report = await timedCampaignFixture();
  await page.goto('./');
  await page.getByRole('tab', { name: /Investigation/ }).click();
  const open = (r: typeof report) =>
    page.locator('#campaign-report-file').setInputFiles({
      name: 'timing.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(r)),
    });
  await open(report);
  const timing = page.getByRole('region', { name: 'Supplemental episode timing' });
  await expect(timing).toContainText('1 / 2 bounded episodes');
  const selector = timing.getByLabel('Inspect timing for case');
  await selector.focus();
  await page.keyboard.press('ArrowDown');
  await expect(timing).toContainText('This completed case has no recorded episode timing');
  await page.keyboard.press('ArrowUp');
  const observed = timing.locator('summary').filter({ hasText: /^Observed events/ });
  await observed.focus();
  await page.keyboard.press('Enter');
  await expect(timing).toContainText('41 ms · after');
  const bad = structuredClone(report);
  bad.cases[0]!.episodeTiming!.episodes[0]!.activeEndMs = 99;
  await open(bad);
  await expect(page.locator('#campaign-open-status')).toContainText('Could not open');
  await expect(observed).toBeVisible();
  await expect(timing).toContainText('41 ms · after');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
