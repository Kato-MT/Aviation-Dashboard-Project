import type { QuarantinedRow, TelemetryRun } from '../core/types';
import { byId, setText, timestampPreview } from './dom';

const pageSize = 25;

export class QuarantineBrowser {
  private run: TelemetryRun | undefined;
  private readonly byCode = new Map<string, QuarantinedRow[]>();
  private page = 1;
  private readonly filter = byId<HTMLSelectElement>('quarantine-filter');
  private readonly previous = byId<HTMLButtonElement>('quarantine-prev');
  private readonly next = byId<HTMLButtonElement>('quarantine-next');
  private readonly pageInput = byId<HTMLInputElement>('quarantine-page');

  constructor() {
    this.filter.addEventListener('change', () => this.render(1));
    this.previous.addEventListener('click', () => this.render(this.page - 1));
    this.next.addEventListener('click', () => this.render(this.page + 1));
    byId('quarantine-pagination').addEventListener('submit', (event) => {
      event.preventDefault();
      if (this.pageInput.validity.valid) this.render(this.pageInput.valueAsNumber);
    });
  }

  setRun(run: TelemetryRun | undefined): void {
    if (this.run === run) return;
    this.run = run;
    this.byCode.clear();
    const rows = run?.quarantinedRows ?? [];
    for (const row of rows) {
      // A repeated code on different channels still identifies one original row.
      for (const code of new Set(row.issues.map((issue) => issue.code))) {
        const matches = this.byCode.get(code);
        if (matches) matches.push(row);
        else this.byCode.set(code, [row]);
      }
    }
    this.filter.replaceChildren(new Option('All issue codes', ''));
    for (const code of [...this.byCode.keys()].sort()) {
      this.filter.add(new Option(`${code} (${this.byCode.get(code)!.length})`, code));
    }
    this.filter.value = '';
    setText('quarantine-count', rows.length);
    byId('quarantine-controls').hidden = rows.length === 0;
    this.render(1);
  }

  private render(page: number): void {
    const all = this.run?.quarantinedRows ?? [];
    const matches = this.filter.value ? (this.byCode.get(this.filter.value) ?? []) : all;
    const pages = Math.ceil(matches.length / pageSize);
    this.page = Math.max(1, Math.min(page, pages));
    const from = (this.page - 1) * pageSize;
    const until = Math.min(from + pageSize, matches.length);
    const focus = document.activeElement;
    byId('quarantine-pagination').hidden = pages <= 1;
    this.pageInput.max = String(Math.max(1, pages));
    this.pageInput.value = String(this.page);
    this.previous.disabled = this.page <= 1;
    this.next.disabled = this.page >= pages;
    if (focus === this.next && this.next.disabled && !this.previous.disabled) this.previous.focus();
    if (focus === this.previous && this.previous.disabled && !this.next.disabled) this.next.focus();
    const range = matches.length ? `${from + 1}–${until}` : '0';
    setText(
      'quarantine-summary',
      `Showing ${range} of ${matches.length} matching ${matches.length === 1 ? 'row' : 'rows'}. ${all.length} quarantined in total.` +
        (pages > 1 ? ` Page ${this.page} of ${pages} (${pageSize} per page).` : ''),
    );
    const list = byId('quarantine-list');
    const fragment = document.createDocumentFragment();
    for (let i = from; i < until; i++) {
      const row = matches[i]!;
      const article = document.createElement('article');
      article.dataset.rowNumber = String(row.rowNumber);
      const title = document.createElement('strong');
      title.textContent = `Row ${row.rowNumber}`;
      const detail = document.createElement('p');
      detail.className = 'quarantine-reasons';
      detail.textContent = row.issues
        .map((issue) => {
          const preview =
            this.run?.adapterId === 'versioned-json' && issue.code === 'INVALID_TIMESTAMP'
              ? ' Submitted timestamp: ' + timestampPreview(issue.observedValue)
              : '';
          return `${issue.code} · ${issue.message}${preview}`;
        })
        .join('\n');
      article.append(title, detail);
      fragment.append(article);
    }
    if (!matches.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = all.length ? 'No rows match this issue code.' : 'No quarantined rows.';
      fragment.append(empty);
    }
    list.replaceChildren(fragment);
  }
}
