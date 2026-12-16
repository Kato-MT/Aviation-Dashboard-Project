import { describe, expect, it } from 'vitest';
import { legacyCsvAdapter, versionedJsonAdapter } from '../../src/adapters';
import { genericFixedWingProfile, includedBaselineProfile } from '../../src/profiles';
import {
  BOOKMARK_MAX_BYTES,
  checkMonitorBookmark,
  createMonitorBookmark,
  readMonitorBookmark,
} from '../../src/ui/monitorBookmark';

const id = 'fictional-private-source';
const raw = JSON.stringify({
  schemaVersion: 'telemetry.v1',
  runId: 'fictional-private-run',
  sources: [{ sourceId: id, units: { speed: 'kts', airspeed: 'kt', altitude: 'ft', fuel: '%' } }],
  samples: [120, 600].map((speed) => ({
    sourceId: id,
    timestamp: '2026-01-01T00:00:01.123901Z',
    measurements: { speed, airspeed: 80, altitude: 500, fuel: 60 },
  })),
});
const profile = includedBaselineProfile;
const load = (createdAt: string) =>
  versionedJsonAdapter.parse(new TextEncoder().encode(raw), {
    profileId: profile.id,
    profileVersion: profile.version,
    createdAt,
  });

describe('TC-UI-021 minimized Monitor bookmarks', () => {
  it('restores the same ordinal and axis across a fresh parse while exporting only opaque bindings', async () => {
    const original = await load('2026-01-01T01:00:00Z');
    const bookmark = await createMonitorBookmark(original, profile, 'json', 1, 'elapsed');
    const text = JSON.stringify(bookmark);
    expect(Object.keys(bookmark).sort()).toEqual([
      'axis',
      'bindingSha256',
      'datasetSha256',
      'sampleIndex',
      'schema',
    ]);
    expect(bookmark).toMatchObject({
      schema: 'monitor-bookmark.v1',
      sampleIndex: 1,
      axis: 'elapsed',
      datasetSha256: original.provenance.datasetSha256,
    });
    expect(text.length).toBeLessThan(BOOKMARK_MAX_BYTES);
    expect(text).not.toMatch(/fictional|00:00:01|airspeed|altitude|measurements|sourceId/);
    const reopened = await readMonitorBookmark(new Blob([text]));
    const next = await load('2026-12-02T09:00:00Z');
    await expect(checkMonitorBookmark(reopened, next, profile, 'json')).resolves.toBeUndefined();
    expect(next.samples[0]!.timestampMs).toBe(next.samples[1]!.timestampMs);
    expect(next.samples[reopened.sampleIndex]!.measurements.speed).toBe(600);
    await expect(
      checkMonitorBookmark({ ...reopened, sampleIndex: 0 }, next, profile, 'json'),
    ).rejects.toThrow('interpretation');
    await expect(
      checkMonitorBookmark({ ...reopened, axis: 'order' }, next, profile, 'json'),
    ).rejects.toThrow('interpretation');
    await expect(
      checkMonitorBookmark({ ...reopened, sampleIndex: 100 }, next, profile, 'json'),
    ).rejects.toThrow('outside');
  });

  it('binds the effective and imported profiles, dataset, adapter and selected evidence', async () => {
    const run = await load('2026-01-01T01:00:00Z');
    const bookmark = await createMonitorBookmark(run, profile, 'json', 1, 'order');
    await expect(
      checkMonitorBookmark(bookmark, run, genericFixedWingProfile, 'json'),
    ).rejects.toThrow('interpretation');
    for (const changed of [
      { ...run, profileId: 'other' },
      { ...run, adapterVersion: 'different' },
      { ...run, samples: [run.samples[0]!, { ...run.samples[1]!, rowNumber: 42 }] },
    ]) {
      await expect(checkMonitorBookmark(bookmark, changed, profile, 'json')).rejects.toThrow(
        'interpretation',
      );
    }
    const byteChange = await versionedJsonAdapter.parse(new TextEncoder().encode(raw + ' '));
    await expect(checkMonitorBookmark(bookmark, byteChange, profile, 'json')).rejects.toThrow(
      'Dataset fingerprint',
    );
    const csv = 'timestamp,altitude_ft,speed_kts,fuel_pct\r\n00:00,100,0,5';
    const left = await legacyCsvAdapter.parse(csv),
      right = await legacyCsvAdapter.parse(await new Blob(['\uFEFF' + csv]).text());
    const csvBookmark = await createMonitorBookmark(left, profile, 'csv', 0, 'order');
    await expect(checkMonitorBookmark(csvBookmark, right, profile, 'csv')).resolves.toBeUndefined();
  });

  it('rejects unexpected, duplicate, malformed, oversized and mistyped payloads', async () => {
    const bookmark = await createMonitorBookmark(
      await load('2026-01-01T01:00:00Z'),
      profile,
      'json',
      1,
      'order',
    );
    const variants: unknown[] = [
      null,
      [],
      { ...bookmark, schema: 'future' },
      { ...bookmark, private: 'data' },
      { ...bookmark, sampleIndex: -1 },
      { ...bookmark, sampleIndex: '1' },
      { ...bookmark, sampleIndex: 0.5 },
      { ...bookmark, axis: 'time' },
      { ...bookmark, bindingSha256: 'a'.repeat(63) },
      { ...bookmark, datasetSha256: 'G'.repeat(64) },
    ];
    for (const variant of variants)
      await expect(readMonitorBookmark(new Blob([JSON.stringify(variant)]))).rejects.toThrow();
    const json = JSON.stringify(bookmark);
    for (const variant of [
      json.replace('"axis":', '"axis":"elapsed","axis":'),
      json.slice(1),
      ' '.repeat(1025),
    ])
      await expect(readMonitorBookmark(new Blob([variant]))).rejects.toThrow();
    await expect(readMonitorBookmark(new Blob([new Uint8Array([0xff])]))).rejects.toThrow('UTF-8');
  });
});
