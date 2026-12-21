import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import type { CampaignResult } from '../../src/campaign/types';

test('TC-CAM-018 compares two saved reports and retains the accepted evidence on a bad replacement', async ({
  page,
}) => {
  await page.goto('./');
  await page.getByRole('tab', { name: /Investigation/ }).click();
  await page.getByLabel('Seeds, comma separated').fill('82');
  await page.getByRole('button', { name: 'Run campaign' }).click();
  await expect(page.locator('#campaign-status')).toHaveText('Completed', { timeout: 30_000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export campaign JSON' }).click();
  const buffer = await readFile((await (await download).path())!);
  const report = JSON.parse(buffer.toString('utf8')) as CampaignResult;
  await page.reload();
  await page.getByRole('tab', { name: /Investigation/ }).click();
  const baseline = page.locator('#campaign-compare-baseline'),
    candidate = page.locator('#campaign-compare-candidate');
  const compare = page.getByRole('button', { name: 'Compare reports' });
  await baseline.setInputFiles({ name: 'baseline.json', mimeType: 'application/json', buffer });
  await expect(compare).toBeDisabled();
  await candidate.setInputFiles({ name: 'candidate.json', mimeType: 'application/json', buffer });
  await compare.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#campaign-compare-status')).toHaveText('Opened both reports locally.');
  await expect(page.locator('#campaign-compare-coverage')).toContainText(
    `${report.cases.length} comparable completed pairs`,
  );
  await expect(page.locator('#campaign-compare-nominal')).toContainText('Paired nominal cases · 1');
  const select = page.getByLabel('Inspect a case');
  await expect(select.locator('option')).toHaveCount(report.replayManifest.cases.length);
  await expect(select.locator('optgroup').first()).toHaveAttribute(
    'label',
    'Other comparable cases',
  );
  await select.selectOption('1');
  const detail = page.locator('#campaign-compare-detail');
  await expect(detail).toContainText(report.cases[1]!.caseId);
  const before = await page.locator('#campaign-compare-result').textContent();
  await candidate.setInputFiles({
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{}'),
  });
  await compare.click();
  await expect(page.locator('#campaign-compare-status')).toContainText('Candidate file bad.json');
  await expect(page.locator('#campaign-compare-result')).toHaveText(before!);
  await expect(page.locator('#campaign-status')).toHaveText('Not run');
});
