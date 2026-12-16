import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('TC-CAM-015 opens an exported report locally and retains the last valid result on rejection or overlapping reads', async ({
  page,
  context,
}) => {
  await page.goto('./');
  await page.getByRole('tab', { name: /Investigation/ }).click();
  await page.getByLabel('Seeds, comma separated').fill('3101');
  await page.getByRole('button', { name: 'Run campaign' }).click();
  await expect(page.locator('#campaign-status')).toHaveText('Completed', { timeout: 30_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export campaign JSON' }).click();
  const saved = await download;
  const bytes = await readFile((await saved.path())!);
  const report = JSON.parse(bytes.toString('utf8'));
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('./');
  await reopened.getByRole('tab', { name: /Investigation/ }).click();
  await expect(reopened.locator('#campaign-status')).toHaveText('Not run');
  await reopened.evaluate(() => {
    Worker.prototype.postMessage = () => {
      throw new Error('Reopening must not start a worker run.');
    };
  });
  const choose = reopened.waitForEvent('filechooser');
  await reopened.getByRole('button', { name: 'Open campaign JSON' }).focus();
  await reopened.keyboard.press('Enter');
  await (
    await choose
  ).setFiles({ name: 'saved.json', mimeType: 'application/json', buffer: bytes });
  const outcome = reopened.locator('#campaign-open-status');
  const summary = reopened.locator('#campaign-summary');
  await expect(outcome).toHaveText('Opened saved.json locally.');
  await expect(reopened.locator('#campaign-status')).toHaveText('Completed');
  await expect(summary).toContainText(report.runId);
  await expect(summary).toContainText(createHash('sha256').update(bytes).digest('hex'));
  await expect(summary).toContainText(report.replayManifest.specSha256);

  const file = reopened.locator('#campaign-report-file');
  const summaryBefore = await summary.textContent();
  const invalid = structuredClone(report);
  invalid.summary.completedCases++;
  await file.setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(invalid)),
  });
  await expect(outcome).toContainText('summary is inconsistent');
  await expect(summary).toHaveText(summaryBefore!);
  const preserved = reopened.waitForEvent('download');
  await reopened.getByRole('button', { name: 'Export campaign JSON' }).click();
  expect(await readFile((await (await preserved).path())!)).toEqual(bytes);

  // Hold the first read until a later file has finished validating.
  await reopened.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'slow.json') {
        await new Promise<void>((resolve) =>
          document.addEventListener('release-file-read', () => resolve(), { once: true }),
        );
        throw new Error('Older file read failed');
      }
      return read.call(this);
    };
  });
  await file.setInputFiles({ name: 'slow.json', mimeType: 'application/json', buffer: bytes });
  await expect(outcome).toContainText('Checking slow.json');
  await file.setInputFiles({ name: 'newest.json', mimeType: 'application/json', buffer: bytes });
  await expect(outcome).toHaveText('Opened newest.json locally.');
  await reopened.evaluate(() => document.dispatchEvent(new Event('release-file-read')));
  await expect(outcome).toHaveText('Opened newest.json locally.');
  await expect(summary).toContainText('Local file · newest.json');
});
