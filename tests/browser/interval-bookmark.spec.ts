import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test('TC-UI-024 restores the referenced panel and its independent cursor after closing and reopening a file', async ({
  page,
  context,
}) => {
  const sourceId = 'fictional-interval-source';
  const units = { altitude: 'ft', speed: 'kts', fuel: '%' };
  const input = {
    name: 'signals.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 'telemetry.v1',
        sources: [sourceId, 'other'].map((sourceId) => ({ sourceId, units })),
        samples: [
          [sourceId, 0, 100],
          ['other', 4000, 99],
          [sourceId, 0, 120],
          ['other', 8500, 98],
          [sourceId, 9500, 142],
          [sourceId, 11000, 145],
        ].map(([sourceId, t, speed]) => ({
          sourceId,
          timestamp: new Date(Number(t)).toISOString(),
          measurements: { altitude: 500, speed, fuel: 91 },
        })),
      }),
    ),
  };
  await page.goto('./');
  await page.locator('#telemetry-file').setInputFiles(input);
  await expect(page.locator('#replay-position')).toHaveText('1 / 6');
  await page.locator('#monitor-axis').selectOption('elapsed');
  await page.locator('#monitor-intervals > summary').press('Enter');
  const first = page.locator('#monitor-interval-list > li').first();
  await first.locator('[data-interval-comparison]').press('Space');
  const saved = page.waitForEvent('download');
  await first.getByRole('button', { name: /Save interval bookmark/ }).press('Enter');
  const download = await saved;
  expect(download.suggestedFilename()).toBe('monitor-interval-bookmark.json');
  const bytes = await readFile((await download.path())!);
  const bookmark = JSON.parse(bytes.toString());
  expect(bookmark).toMatchObject({
    schema: 'monitor-interval-bookmark.v1',
    sampleIndex: 0,
    startIndex: 2,
    endIndex: 4,
    axis: 'elapsed',
  });
  await expect(page.locator('#replay-position')).toHaveText('1 / 6');
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('./');
  await reopened.locator('#telemetry-file').setInputFiles({ ...input, name: 'renamed.json' });
  await expect(reopened.locator('#monitor-axis')).toHaveValue('order');
  const picker = reopened.waitForEvent('filechooser');
  await reopened.locator('#monitor-bookmark-open').press('Enter');
  await (
    await picker
  ).setFiles({ name: 'reference.json', mimeType: 'application/json', buffer: bytes });
  const row = reopened.locator('#monitor-interval-list > li').first();
  await expect(reopened.locator('#monitor-bookmark-status')).toContainText(
    'Restored interval comparison for records 3 and 5',
  );
  await expect(row.locator('[data-interval-comparison]')).toBeFocused();
  await expect(row.locator('[data-channel=speed] [data-measurement=change]')).toHaveText('+22 kt');
  await expect(reopened.locator('#chart-speed-value')).toHaveText('100 kt');
  await expect(reopened.locator('#replay-position')).toHaveText('1 / 6');
  await expect(reopened.locator('#monitor-axis')).toHaveValue('elapsed');
  await reopened.locator('#monitor-bookmark-file').setInputFiles({
    name: 'nonadjacent.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ ...bookmark, startIndex: 0 })),
  });
  await expect(reopened.locator('#monitor-bookmark-status')).toContainText('consecutive');
  await expect(row.locator('[data-interval-comparison]')).toHaveAttribute('aria-expanded', 'true');
  await expect(reopened.locator('#chart-speed-value')).toHaveText('100 kt');
  await expect(reopened.locator('#monitor-axis')).toHaveValue('elapsed');
});
