import { expect, test } from '@playwright/test';

test('TC-UI-019 shows an odd-position peak and its selected reading when jumping from Diagnostics', async ({
  page,
}) => {
  // Observe the actual chart draw. Radius 3 is the channel finding and radius 4 the selected ring.
  await page.addInitScript(() => {
    const original = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (x, y, radius, ...rest) {
      if (this.canvas.id === 'chart-speed' && (radius === 3 || radius === 4)) {
        this.canvas.dataset[radius === 3 ? 'lastFindingY' : 'selectedY'] = String(y);
      }
      original.call(this, x, y, radius, ...rest);
    };
  });
  await page.goto('./');
  const sourceId = 'synthetic-peak';
  const samples = Array.from({ length: 2501 }, (_, i) => ({
    sourceId,
    timestamp: new Date(i * 10_000).toISOString(),
    measurements: {
      altitude: 800 + (i % 11),
      speed: i === 1001 ? 600 : 140 + (i % 3),
      fuel: 80 - i / 10000,
    },
  }));
  await page.locator('#telemetry-file').setInputFiles({
    name: 'synthetic-peak.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 'telemetry.v1',
        samples,
        sources: [{ sourceId, units: { altitude: 'ft', speed: 'kts', fuel: '%' } }],
      }),
    ),
  });
  await expect(page.locator('#trace-speed-source')).toContainText(
    '2,000 of 2,501 compatible points shown',
  );
  const canvas = page.locator('#chart-speed');
  await expect(canvas).toHaveAttribute('data-last-finding-y', /\d/);
  await page.locator('#tab-diagnostics').click();
  const row = page.getByRole('row').filter({ hasText: 'baseline.overspeed' });
  await row.press('Enter');
  await expect(page.locator('#chart-speed-value')).toHaveText('600 kt');
  expect(
    await page.locator('#chart-speed-value').evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  await expect(page.locator('#replay-position')).toHaveText('1002 / 2501');
  await expect(page.locator('#replay-slider')).toBeFocused();
  const peakY = Number(await canvas.getAttribute('data-selected-y'));
  await page.locator('#replay-slider').press('ArrowRight');
  await expect(page.locator('#chart-speed-value')).toHaveText('140 kt');
  await expect
    .poll(async () => Number(await canvas.getAttribute('data-selected-y')))
    .toBeGreaterThan(peakY + 5);
});
