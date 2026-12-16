import { describe, expect, it } from 'vitest';
import { versionedJsonAdapter } from '../../src/adapters';
import { includedBaselineProfile as profile } from '../../src/profiles';
import {
  createMonitorBookmark,
  createIntervalBookmark,
  checkMonitorBookmark,
  readMonitorBookmark,
} from '../../src/ui/monitorBookmark';
import { makeRun, makeSample } from '../core/helpers';

describe('TC-UI-024 interval comparison bookmarks', () => {
  it('reads and recreates the exact legacy observation bookmark produced by the prior release', async () => {
    const raw = JSON.stringify({
      schemaVersion: 'telemetry.v1',
      runId: 'legacy-bookmark-control',
      sources: [{ sourceId: 'a', units: { speed: 'kts' } }],
      samples: [{ sourceId: 'a', timestamp: '2026-01-01T00:00:00Z', measurements: { speed: 1 } }],
    });
    const run = await versionedJsonAdapter.parse(new TextEncoder().encode(raw), {
      profileId: profile.id,
      profileVersion: profile.version,
      createdAt: '2026-01-02T00:00:00Z',
    });
    const legacy =
      '{"schema":"monitor-bookmark.v1","datasetSha256":"82eb92c9734392083298ac469b82d770d3df294f70ab3e30185ced3255a35378","bindingSha256":"5bb2744a8120d2bcdc1bf8190d76062dee1e6d17d4beb9ff3335cc192cb95f7c","sampleIndex":0,"axis":"elapsed"}';
    expect(JSON.stringify(await createMonitorBookmark(run, profile, 'json', 0, 'elapsed'))).toBe(
      legacy,
    );
    await expect(
      checkMonitorBookmark(await readMonitorBookmark(new Blob([legacy])), run, profile, 'json'),
    ).resolves.toBeUndefined();
  });

  const fixture = () => ({
    ...makeRun([
      makeSample(0),
      makeSample(1, { sourceId: 'elsewhere' }),
      makeSample(2, { timestampMs: 0 }),
      makeSample(3, { sourceId: 'elsewhere' }),
      makeSample(4),
    ]),
    adapterId: 'versioned-json',
  });
  it('binds an independent cursor, both original endpoints, and the effective interpretation', async () => {
    const run = fixture();
    const mark = await createIntervalBookmark(run, profile, 'json', 0, 'elapsed', {
      startIndex: 2,
      endIndex: 4,
    });
    const text = JSON.stringify(mark);
    expect(Object.keys(mark).sort()).toEqual([
      'axis',
      'bindingSha256',
      'datasetSha256',
      'endIndex',
      'sampleIndex',
      'schema',
      'startIndex',
    ]);
    expect(text).not.toContain('source-a');
    await expect(
      checkMonitorBookmark(await readMonitorBookmark(new Blob([text])), run, profile, 'json'),
    ).resolves.toBeUndefined();
    for (const i of [0, 2, 4]) {
      const changed = fixture();
      changed.samples[i]!.measurements.speed = 311;
      await expect(checkMonitorBookmark(mark, changed, profile, 'json')).rejects.toThrow(
        'interpretation',
      );
    }
    await expect(
      checkMonitorBookmark(mark, run, { ...profile, version: '2.0' }, 'json'),
    ).rejects.toThrow('interpretation');
    await expect(
      checkMonitorBookmark({ ...mark, axis: 'order' }, run, profile, 'json'),
    ).rejects.toThrow('interpretation');
    await expect(
      checkMonitorBookmark({ ...mark, sampleIndex: 1 }, run, profile, 'json'),
    ).rejects.toThrow('same source');
    for (const [startIndex, endIndex, reason] of [
      [4, 2, 'ordered'],
      [0, 2, 'positive'],
      [0, 4, 'consecutive'],
      [1, 4, 'same source'],
      [2, 7, 'within'],
    ] as const) {
      await expect(
        checkMonitorBookmark({ ...mark, startIndex, endIndex }, run, profile, 'json'),
      ).rejects.toThrow(reason);
    }
    for (const value of [
      { ...mark, extra: 'metadata' },
      { ...mark, startIndex: '2' },
      { ...mark, endIndex: 2.5 },
      { ...mark, startIndex: -1 },
      { ...mark, endIndex: 2 },
      { ...mark, startIndex: undefined },
    ])
      await expect(readMonitorBookmark(new Blob([JSON.stringify(value)]))).rejects.toThrow();
    await expect(
      readMonitorBookmark(new Blob([text.replace('"endIndex":4', '"endIndex":3,"endIndex":4')])),
    ).rejects.toThrow();
  });
});
