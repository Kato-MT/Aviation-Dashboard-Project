import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('TC-EXP-007 downloads only whole-run validation counts and recorded rows, even with filters active', async ({
  page,
}) => {
  await page.goto('./');
  await page.getByRole('tab', { name: /Diagnostics/ }).click();
  const button = page.getByRole('button', { name: 'Download validation summary', exact: true });
  await expect(page.locator('#metric-accepted')).toHaveText('85');
  const marker = 'private-fixture-marker';
  await page.locator('#telemetry-file').setInputFiles({
    name: marker + '.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'timestamp,altitude_ft,speed_kts,fuel_pct\r\n00:00,3000,180,95\r\nbad-clock,,,' +
        marker +
        '\r\n00:10,2000,170,90,extra\r\n',
    ),
  });
  await expect(button).toBeEnabled();
  await page.locator('#quarantine-filter').selectOption('INVALID_TIMESTAMP');
  await expect(page.locator('#quarantine-list > article')).toHaveCount(1);
  const waiting = page.waitForEvent('download');
  await button.press('Enter');
  const file = await waiting;
  expect(file.suggestedFilename()).toBe('validation-summary.v1.json');
  const path = await file.path();
  expect(path).toBeTruthy();
  const body = await readFile(path!, 'utf8');
  expect(body).not.toContain(marker);
  const summary = JSON.parse(body);
  expect(summary).toMatchObject({
    schemaVersion: 'validation-summary.v1',
    receivedRecords: 3,
    acceptedRecords: 1,
    quarantinedRecords: 2,
    fatal: false,
    issues: {
      occurrences: 5,
      affectedRowCount: 2,
      affectedRowNumbers: [3, 4],
      runLevelOccurrences: 0,
      fatalOccurrences: 0,
    },
  });
  expect(summary.byCode).toContainEqual({
    code: 'BLANK_VALUE',
    occurrences: 2,
    affectedRowCount: 1,
    affectedRowNumbers: [3],
    runLevelOccurrences: 0,
    fatalOccurrences: 0,
  });
  await expect(button).toBeFocused();
  await expect(page.locator('#validation-summary-status')).toHaveText(
    'Validation summary downloaded.',
  );
  await expect(page.locator('#quarantine-filter')).toHaveValue('INVALID_TIMESTAMP');
  const findings = page.getByRole('region', { name: 'Scrollable diagnostic findings' });
  if (await findings.evaluate((element) => element.scrollWidth > element.clientWidth)) {
    await findings.focus();
    await findings.press('ArrowRight');
    await expect.poll(() => findings.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  }
  const audit = await new AxeBuilder({ page }).include('#view-diagnostics').analyze();
  expect(
    audit.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical'),
  ).toEqual([]);
  await page.locator('#telemetry-file').setInputFiles({
    name: 'fatal.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{'),
  });
  await expect(page.locator('#run-status-text')).toHaveText('Analysis blocked');
  await expect(button).toBeEnabled();
  await expect(page.locator('#validation-summary-status')).toBeEmpty();
  await page.locator('#telemetry-file').setInputFiles({
    name: 'over-limit.csv',
    mimeType: 'text/csv',
    buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
  });
  await expect(page.locator('#message-title')).toHaveText('Upload rejected');
  await expect(button).toBeDisabled();
});
