import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('TC-UI-025 pages every original quarantine row, filters distinct records and resets on replacement', async ({
  page,
}) => {
  const units = { altitude: 'ft' };
  const good = {
    sourceId: 'example',
    timestamp: '2026-12-02T00:00:00Z',
    measurements: { altitude: 60 },
  };
  const rejected = Array.from({ length: 105 }, (_, index) => ({
    ...good,
    timestamp: 'no-zone-<b>' + index,
    measurements: index % 3 === 0 ? { altitude: 0, extraOne: 5, extraTwo: 8 } : { altitude: 0 },
  }));
  async function upload(samples: unknown[]) {
    await page.locator('#telemetry-file').setInputFiles({
      name: 'quarantine-test.json',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          schemaVersion: 'telemetry.v1',
          sources: [{ sourceId: 'example', units }],
          samples,
        }),
      ),
    });
  }
  await page.goto('./');
  await upload([good, ...rejected]);
  await page.getByRole('tab', { name: /Diagnostics/ }).click();
  const filter = page.locator('#quarantine-filter');
  const status = page.locator('#quarantine-summary');
  const rows = page.locator('#quarantine-list > article');
  const direct = page.locator('#quarantine-page');
  await expect(rows).toHaveCount(25);
  await expect(status).toContainText('1–25 of 105');
  await direct.fill('5');
  await direct.press('Enter');
  await expect(status).toContainText('101–105 of 105');
  await expect(rows.last()).toHaveAttribute('data-row-number', '106');
  await expect(rows.last()).toContainText('no-zone-<b>104');
  await expect(rows.locator('b')).toHaveCount(0);
  await direct.fill('6');
  await direct.press('Enter');
  await expect(status).toContainText('101–105 of 105');
  await filter.selectOption('MISSING_UNIT');
  await expect(status).toContainText('1–25 of 35');
  await expect(filter.locator('option:checked')).toHaveText('MISSING_UNIT (35)');
  await expect(rows.first()).toHaveAttribute('data-row-number', '2');
  const detail = await rows.first().innerText();
  expect(detail.match(/MISSING_UNIT/g)).toHaveLength(2);
  expect(detail).toContain('INVALID_TIMESTAMP');
  await page.locator('#quarantine-next').press('Enter');
  await expect(status).toContainText('26–35 of 35');
  await expect(page.locator('#quarantine-prev')).toBeFocused();
  await page.locator('#quarantine-prev').press('Space');
  await expect(page.locator('#quarantine-next')).toBeFocused();
  const audit = await new AxeBuilder({ page }).include('#quarantine-controls').analyze();
  expect(
    audit.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical'),
  ).toEqual([]);
  await upload([good, rejected[1]]);
  await expect(filter).toHaveValue('');
  await expect(filter.locator('option')).toHaveCount(2);
  await expect(rows).toHaveCount(1);
  await expect(page.locator('#quarantine-pagination')).toBeHidden();
  await upload([good]);
  await expect(page.locator('#quarantine-controls')).toBeHidden();
  await expect(rows).toHaveCount(0);
  await expect(page.locator('#quarantine-count')).toHaveText('0');
});
