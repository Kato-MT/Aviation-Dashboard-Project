import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('TC-UI-021 reopens an exact duplicate-clock observation after tab closure and rejects stale local reads', async ({
  page,
  context,
}) => {
  const sourceId = 'synthetic-bookmark-test';
  const input = {
    name: 'example.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 'telemetry.v1',
        sources: [{ sourceId, units: { altitude: 'ft', speed: 'kts', fuel: '%' } }],
        samples: [142, 600, 141].map((speed, i) => ({
          sourceId,
          timestamp: new Date(i ? 2000 : 1000).toISOString(),
          measurements: { altitude: 800, speed, fuel: 81 },
        })),
      }),
    ),
  };
  await page.goto('./');
  await page.locator('#telemetry-file').setInputFiles(input);
  await expect(page.locator('#replay-position')).toHaveText('1 / 3');
  await page.locator('#monitor-axis').selectOption('elapsed');
  await page.locator('#tab-diagnostics').click();
  await page.getByRole('row').filter({ hasText: 'baseline.overspeed' }).press('Enter');
  await expect(page.locator('#replay-position')).toHaveText('2 / 3');
  const save = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save bookmark' }).press('Enter');
  const download = await save;
  expect(download.suggestedFilename()).toBe('monitor-bookmark.json');
  const bytes = await readFile((await download.path())!);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('./');
  await reopened.locator('#telemetry-file').setInputFiles({ ...input, name: 'renamed.json' });
  await expect(reopened.locator('#replay-position')).toHaveText('1 / 3');
  await expect(reopened.locator('#monitor-axis')).toHaveValue('order');
  const picker = reopened.waitForEvent('filechooser');
  await reopened.getByRole('button', { name: 'Open bookmark' }).press('Enter');
  await (await picker).setFiles({ name: 'mark.json', mimeType: 'application/json', buffer: bytes });
  await expect(reopened.locator('#monitor-bookmark-status')).toContainText(
    'Restored observation 2',
  );
  await expect(reopened.locator('#replay-slider')).toBeFocused();
  await expect(reopened.locator('#chart-speed-value')).toHaveText('600 kt');
  await expect(reopened.locator('#monitor-axis')).toHaveValue('elapsed');
  await expect(reopened.locator('#replay-position')).toHaveText('2 / 3');
  await reopened.locator('#monitor-bookmark-file').setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{'),
  });
  await expect(reopened.locator('#monitor-bookmark-status')).toContainText('valid UTF-8 JSON');
  await expect(reopened.locator('#replay-position')).toHaveText('2 / 3');
  await expect(reopened.locator('#monitor-axis')).toHaveValue('elapsed');

  await reopened.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'delayed.json') {
        document.documentElement.dataset.bookmarkRead = 'pending';
        await new Promise<void>((resolve) =>
          window.addEventListener('release-bookmark', () => resolve(), { once: true }),
        );
        document.documentElement.dataset.bookmarkRead = 'released';
      }
      return read.call(this);
    };
  });
  await reopened
    .locator('#monitor-bookmark-file')
    .setInputFiles({ name: 'delayed.json', mimeType: 'application/json', buffer: bytes });
  await expect(reopened.locator('html')).toHaveAttribute('data-bookmark-read', 'pending');
  await reopened.locator('#telemetry-file').setInputFiles(input);
  await expect(reopened.locator('#replay-position')).toHaveText('1 / 3');
  await reopened.locator('#monitor-axis').selectOption('order');
  await reopened.evaluate(() => window.dispatchEvent(new Event('release-bookmark')));
  await expect(reopened.locator('html')).toHaveAttribute('data-bookmark-read', 'released');
  await expect(reopened.locator('#monitor-bookmark-status')).toContainText(
    'load the same telemetry file',
  );
  await expect(reopened.locator('#replay-position')).toHaveText('1 / 3');
  await expect(reopened.locator('#monitor-axis')).toHaveValue('order');
});
