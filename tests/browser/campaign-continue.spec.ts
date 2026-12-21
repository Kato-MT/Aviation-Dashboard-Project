import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('TC-CAM-016 continues a reopened partial only by explicit action using the saved seeds', async ({
  page,
  context,
}) => {
  await page.goto('./');
  await page.getByRole('tab', { name: /Investigation/ }).click();
  await page.getByLabel('Seeds, comma separated').fill('3211,3212,3213');
  await page.getByRole('button', { name: 'Run campaign' }).click();
  await expect
    .poll(() =>
      page.locator('#campaign-progress').evaluate((el) => (el as HTMLProgressElement).value),
    )
    .toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.locator('#campaign-status')).toHaveText('Cancelled with partial evidence');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export campaign JSON' }).click();
  const bytes = await readFile((await (await download).path())!);
  const saved = JSON.parse(bytes.toString('utf8'));
  expect(saved.summary.attemptedCases).toBeGreaterThan(0);
  expect(saved.summary.remainingCases).toBeGreaterThan(0);
  await page.close();
  const tab = await context.newPage();
  await tab.goto('./');
  await tab.getByRole('tab', { name: /Investigation/ }).click();
  await tab
    .locator('#campaign-report-file')
    .setInputFiles({ name: 'partial.json', mimeType: 'application/json', buffer: bytes });
  await expect(tab.locator('#campaign-open-status')).toHaveText('Opened partial.json locally.');
  await expect(tab.locator('#campaign-continue-status')).toContainText(
    `${saved.summary.attemptedCases} committed cases`,
  );
  await tab.getByLabel('Seeds, comma separated').fill('77');
  const resume = tab.getByRole('button', { name: 'Continue remaining cases' });
  await resume.focus();
  await tab.keyboard.press('Enter');
  await expect(tab.locator('#campaign-status')).toHaveText('Completed', { timeout: 30000 });
  await expect(resume).toBeDisabled();
  await expect(tab.locator('#campaign-cases')).toHaveText('93 / 93');
  const output = tab.waitForEvent('download');
  await tab.getByRole('button', { name: 'Export campaign JSON' }).click();
  const final = JSON.parse(await readFile((await (await output).path())!, 'utf8'));
  expect(final.runId).toBe(saved.runId);
  expect(final.spec).toEqual(saved.spec);
  expect(final.replayManifest).toEqual(saved.replayManifest);
  expect(final.cases.slice(0, saved.cases.length)).toEqual(saved.cases);
  // Original campaign.v1 exports had no continuation evidence and remain inspectable.
  const legacy = { ...saved };
  delete legacy.checkpoint;
  await tab.locator('#campaign-report-file').setInputFiles({
    name: 'legacy.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(legacy)),
  });
  await expect(tab.locator('#campaign-open-status')).toHaveText('Opened legacy.json locally.');
  await expect(resume).toBeDisabled();
  await expect(tab.locator('#campaign-continue-status')).toContainText('lacks');
});
