import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { VersionedJsonAdapter } from '../../src/adapters/versioned-json';
import { inspectTelemetryTimestamp, parseIsoTimestamp } from '../../src/core/time';
import { versionedDocument } from './helpers';

describe('TC-JSON-010 deterministic telemetry sample clocks', () => {
  it.each([
    ['0000-02-29T02:30:00+02:30', '0000-02-29T00:00:00.000Z'],
    ['0000-01-01T00:00:00+00:01', '-000001-12-31T23:59:00.000Z'],
    ['0099-12-31T23:30:00-01:00', '0100-01-01T00:30:00.000Z'],
    ['9999-12-31T23:59:59-00:01', '+010000-01-01T00:00:59.000Z'],
    [' 2000-02-29t00:00:00.12z ', '2000-02-29T00:00:00.120Z'],
    ['1969-12-31T23:59:59.999987-00:00', '1969-12-31T23:59:59.999Z'],
    ['2026-01-01T00:01:00.1+23:59', '2025-12-31T00:02:00.100Z'],
  ])('normalizes %s to %s', (raw, expected) => {
    expect(parseIsoTimestamp(raw)?.normalized).toBe(expected);
  });

  it.each([
    ['2025-02-29T04:00:00Z', 'calendar'],
    ['1900-02-29T00:00:00+01:00', 'calendar'],
    ['2026-04-31T00:00:00-01:00', 'calendar'],
    ['2026-00-01T00:00:00Z', 'calendar'],
    ['2026-12-02T24:00:00Z', 'clock'],
    ['2026-12-02T00:00:60Z', 'clock'],
    ['2026-12-02T00:60:00Z', 'clock'],
    ['2026-12-02T01:00:00+24:00', 'offset'],
    ['2026-12-02T01:00:00+01:60', 'offset'],
    ['2026-11-01T01:35:00', 'zone'],
    ['2026-12-02', 'format'],
    ['2026-12-02T01:00:00-0500', 'format'],
  ])('classifies %s as a %s error', (raw, reason) => {
    expect(inspectTelemetryTimestamp(raw)).toEqual({ error: expect.stringContaining(reason) });
    expect(parseIsoTimestamp(raw)).toBeNull();
  });

  it('retains original sample spelling and uses the exact uploaded bytes for provenance and limits', async () => {
    const adapter = new VersionedJsonAdapter();
    const doc = versionedDocument();
    const sample = (doc.samples as Record<string, unknown>[])[0]!;
    const valid = ' 2026-12-02T14:00:00.123987+02:00 ';
    doc.title = 'Fictional café';
    doc.samples = [valid, '2026-12-02T14:00:00', '2026-04-31T14:00:00Z'].map((timestamp) => ({
      ...sample,
      timestamp,
    }));
    const text = JSON.stringify(doc, null, 2).replaceAll('\n', '\r\n');
    const bytes = new TextEncoder().encode('\uFEFF' + text);
    expect(adapter.canHandle(bytes)).toBe(true);
    const result = await adapter.parse(bytes);
    expect(result.samples).toMatchObject([
      { originalTimestamp: valid, timestamp: '2026-12-02T12:00:00.123Z' },
    ]);
    expect(result.quarantinedRows.map((r) => r.rowNumber)).toEqual([2, 3]);
    expect(result.provenance).toMatchObject({
      datasetSha256: createHash('sha256').update(bytes).digest('hex'),
      inputBytes: bytes.length,
      adapterVersion: '2.1.0',
    });
    expect(
      (await adapter.parse(bytes, { limits: { maxBytes: bytes.length - 1 } })).validationIssues.map(
        (i) => i.code,
      ),
    ).toContain('UPLOAD_TOO_LARGE');
    expect((await adapter.parse(text)).provenance.datasetSha256).toBe(
      createHash('sha256').update(text).digest('hex'),
    );
  });
  it('rejects invalid UTF-8 as a document error and preserves its original byte identity', async () => {
    const bytes = Uint8Array.of(0x7b, 0x22, 0xc0, 0xaf, 0x22, 0x7d);
    const adapter = new VersionedJsonAdapter();
    expect(adapter.canHandle(bytes)).toBe(false);
    const run = await adapter.parse(bytes);
    expect(run).toMatchObject({
      fatal: true,
      samples: [],
      validationIssues: [
        { code: 'SCHEMA_MISMATCH', message: expect.stringMatching(/invalid UTF-8/) },
      ],
    });
    expect(run.provenance).toMatchObject({
      datasetSha256: createHash('sha256').update(bytes).digest('hex'),
      inputBytes: 6,
    });
  });
});
