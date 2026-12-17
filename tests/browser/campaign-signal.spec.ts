import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { savedSignalFixture } from '../campaign/signalFixture';

test('TC-CAM-019 opens only one verified input on request, then returns to the selected comparison case', async ({
  page,
}) => {
  const generator = JSON.parse(await readFile('src/campaign/temporalGenerator.json', 'utf8')) as {
    sha256: string;
  };
  const report = await savedSignalFixture(generator.sha256);
  const bad = structuredClone(report);
  bad.cases[1]!.inputFingerprint!.sha256 = '0'.repeat(64);
  await page.goto('./');
  await page.getByRole('tab', { name: /Investigation/ }).click();
  const choose = async (side: string, r: typeof report) =>
    page.locator('#campaign-compare-' + side).setInputFiles({
      name: side + '.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(r)),
    });
  await choose('baseline', report);
  await choose('candidate', bad);
  await page.getByRole('button', { name: 'Compare reports' }).click();
  await expect(page.locator('#campaign-compare-status')).toHaveText('Opened both reports locally.');
  await page.getByLabel('Inspect a case').selectOption('1');
  await expect(page.locator('#campaign-signal-view')).not.toBeVisible();
  await page.getByRole('button', { name: 'Reproduce baseline signal' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('#campaign-signal-status')).toContainText('verified against');
  await expect(dialog.getByLabel('Signal channel')).toHaveValue('gpsAltitude');
  await dialog.getByRole('button', { name: 'Nearest sample 112' }).click();
  await expect(dialog.locator('#campaign-signal-reading')).toContainText(
    'elapsed 112000 ms · GPS altitude missing',
  );
  await expect(dialog.locator('#campaign-signal-events')).toContainText(
    'fictional.saved-observation · 111500 ms',
  );
  await dialog.getByRole('button', { name: 'Back to comparison' }).click();
  await expect(page.getByLabel('Inspect a case')).toHaveValue('1');
  await expect(page.locator('#campaign-signal-baseline')).toBeFocused();
  await page.getByRole('button', { name: 'Reproduce candidate signal' }).click();
  await expect(dialog.locator('#campaign-signal-status')).toContainText(
    'differs from the saved input fingerprint',
  );
  await expect(dialog.locator('#campaign-signal-content')).not.toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(page.getByLabel('Inspect a case')).toHaveValue('1');
});
