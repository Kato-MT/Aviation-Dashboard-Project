// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { QuarantineBrowser } from '../../src/ui/quarantineBrowser';
import { makeRun } from '../core/helpers';

it('TC-UI-025 keeps duplicate issue evidence, row order and page state for the same run', () => {
  const html = readFileSync(resolve(import.meta.dirname, '../../index.html'), 'utf8');
  const template = new DOMParser()
    .parseFromString(html, 'text/html')
    .querySelector('#quarantine-list')!
    .closest('section')!;
  document.body.replaceChildren(template);
  const run = makeRun([]);
  run.adapterId = 'versioned-json';
  run.quarantinedRows = Array.from({ length: 51 }, (_, i) => ({
    rowNumber: 7 * i + 3,
    raw: { secret: 'private unstructured evidence' },
    issues: [
      {
        code: 'INVALID_TIMESTAMP',
        disposition: 'recoverable',
        message: 'Invalid timestamp.',
        observedValue: 'x'.repeat(96) + 'private suffix',
      },
      { code: 'MISSING_UNIT', disposition: 'recoverable', message: 'First channel needs a unit.' },
      { code: 'MISSING_UNIT', disposition: 'recoverable', message: 'Second channel needs a unit.' },
    ],
  }));
  const browser = new QuarantineBrowser();
  browser.setRun(run);
  const filter = document.querySelector<HTMLSelectElement>('#quarantine-filter')!;
  expect([...filter.options].map((option) => option.textContent)).toEqual([
    'All issue codes',
    'INVALID_TIMESTAMP (51)',
    'MISSING_UNIT (51)',
  ]);
  filter.value = 'MISSING_UNIT';
  filter.dispatchEvent(new Event('change'));
  const next = document.querySelector<HTMLButtonElement>('#quarantine-next')!;
  next.click();
  next.click();
  browser.setRun(run);
  const list = document.querySelector('#quarantine-list')!;
  expect(list.children).toHaveLength(1);
  expect(list.firstElementChild?.getAttribute('data-row-number')).toBe('353');
  expect(list.textContent).toContain('(truncated)');
  expect(list.textContent).not.toContain('private');
  expect(list.textContent).toContain('Second channel needs a unit.');
  browser.setRun(undefined);
  expect(filter.options).toHaveLength(1);
  expect(list.textContent).toBe('No quarantined rows.');
});
