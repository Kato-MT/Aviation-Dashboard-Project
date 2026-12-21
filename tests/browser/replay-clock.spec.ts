import { expect, test } from '@playwright/test';

test('TC-UI-020 preserves an irregular source record and diagnostic jump on either chart axis', async ({
  page,
}) => {
  await page.addInitScript(() => {
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (x, y, radius, ...rest) {
      if (this.canvas.id === 'chart-speed' && radius === 4)
        this.canvas.dataset.selectionX = String(x);
      arc.call(this, x, y, radius, ...rest);
    };
  });
  await page.goto('./');
  const sourceId = 'synthetic-clock';
  const samples = [0, 1000, 61000].map((ms, i) => ({
    sourceId,
    timestamp: new Date(ms).toISOString(),
    measurements: { altitude: 800, speed: i === 1 ? 600 : 140, fuel: 80 },
  }));
  await page.locator('#telemetry-file').setInputFiles({
    name: 'irregular.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        schemaVersion: 'telemetry.v1',
        sources: [{ sourceId, units: { altitude: 'ft', speed: 'kts', fuel: '%' } }],
        samples,
      }),
    ),
  });
  const axis = page.getByLabel('Chart axis');
  const slider = page.locator('#replay-slider');
  const x = async () => Number(await page.locator('#chart-speed').getAttribute('data-selection-x'));
  await expect(axis).toBeEnabled();
  await expect(page.locator('#monitor-clock-status')).toContainText('Line breaks above 11 s: 1');
  for (const [mode, expected] of [
    ['order', 0.5],
    ['elapsed', 1 / 61],
  ] as const) {
    await axis.selectOption(mode);
    await slider.press('Home');
    await expect(page.locator('#replay-position')).toHaveText('1 / 3');
    const first = await x();
    await slider.press('ArrowRight');
    await expect(page.locator('#chart-speed-value')).toHaveText('600 kt');
    const middle = await x();
    await slider.press('End');
    await expect(page.locator('#replay-position')).toHaveText('3 / 3');
    const last = await x();
    expect(last).toBeGreaterThan(first);
    expect((middle - first) / (last - first)).toBeCloseTo(expected, 2);
  }
  await page.locator('#tab-diagnostics').click();
  await page.getByRole('row').filter({ hasText: 'baseline.overspeed' }).press('Enter');
  await expect(slider).toBeFocused();
  await expect(axis).toHaveValue('elapsed');
  await expect(page.locator('#monitor-clock-position')).toContainText(
    'Source observation 2 · 1 s from origin',
  );
  await expect(page.locator('#chart-speed-value')).toHaveText('600 kt');
});
