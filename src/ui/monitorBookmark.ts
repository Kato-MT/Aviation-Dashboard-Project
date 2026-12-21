import { LEGACY_FIELD_MAPPINGS, LEGACY_UNIT_MAPPINGS } from '../adapters/legacy-csv';
import { stableStringify } from '../adapters/shared';
import { DEFAULT_SOURCE_ID, DETERMINISTIC_CORE_VERSION } from '../core/constants';
import { sha256Hex } from '../core/hash';
import { PROFILE_MEASUREMENT_POLICY } from '../core/measurement';
import type { DetectionProfile, TelemetryRun } from '../core/types';
import type { MonitorAxis } from './monitorTrace';

const schema = 'monitor-bookmark.v1';
export const INTERVAL_BOOKMARK_SCHEMA = 'monitor-interval-bookmark.v1';
const hashPattern = /^[0-9a-f]{64}$/;
export const BOOKMARK_MAX_BYTES = 1024;
export const BOOKMARK_FILENAME = 'monitor-bookmark.json';
export const INTERVAL_BOOKMARK_FILENAME = 'monitor-interval-bookmark.json';
export type FileImportFormat = 'csv' | 'json';

interface Bookmark {
  schema: typeof schema;
  datasetSha256: string;
  bindingSha256: string;
  sampleIndex: number;
  axis: MonitorAxis;
}

export interface IntervalIndices {
  startIndex: number;
  endIndex: number;
}
type IntervalBookmark = Omit<Bookmark, 'schema'> &
  IntervalIndices & { schema: typeof INTERVAL_BOOKMARK_SCHEMA };

function ordinal(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** This binding describes the Workbench file import entry point, which uses default adapter mappings. */
export async function createMonitorBookmark(
  run: TelemetryRun,
  profile: DetectionProfile,
  format: FileImportFormat,
  sampleIndex: number,
  axis: MonitorAxis,
): Promise<Bookmark> {
  const datasetSha256 = run.provenance.datasetSha256;
  if (
    run.fatal ||
    !hashPattern.test(datasetSha256) ||
    run.adapterId !== (format === 'csv' ? 'legacy-csv' : 'versioned-json')
  )
    throw new Error('Load usable CSV or JSON telemetry before opening a bookmark.');
  if (!Number.isSafeInteger(sampleIndex) || sampleIndex < 0 || sampleIndex >= run.samples.length)
    throw new Error('The bookmark observation is outside this dataset.');
  const bindingSha256 = await sha256Hex(
    stableStringify({
      schema,
      datasetSha256,
      sampleIndex,
      axis,
      runId: run.runId,
      schemaVersion: run.schemaVersion,
      adapterId: run.adapterId,
      adapterVersion: run.adapterVersion,
      importedProfile: [run.profileId, run.profileVersion],
      acceptedRecords: run.samples.length,
      quarantinedRecords: run.provenance.quarantinedRecords,
      parser:
        format === 'csv'
          ? {
              format,
              source: DEFAULT_SOURCE_ID,
              fields: LEGACY_FIELD_MAPPINGS,
              units: LEGACY_UNIT_MAPPINGS,
            }
          : { format, source: DEFAULT_SOURCE_ID },
      coreVersion: DETERMINISTIC_CORE_VERSION,
      measurementPolicy: PROFILE_MEASUREMENT_POLICY,
      activeProfile: profile,
      selected: run.samples[sampleIndex],
    }),
  );
  return { schema, datasetSha256, bindingSha256, sampleIndex, axis };
}

export async function createIntervalBookmark(
  run: TelemetryRun,
  profile: DetectionProfile,
  format: FileImportFormat,
  sampleIndex: number,
  axis: MonitorAxis,
  { startIndex, endIndex }: IntervalIndices,
): Promise<IntervalBookmark> {
  const start = run.samples[startIndex],
    end = run.samples[endIndex];
  if (!ordinal(startIndex) || !ordinal(endIndex) || startIndex >= endIndex || !start || !end)
    throw new Error('The bookmark interval requires two ordered records within this dataset.');
  if (start.sourceId !== end.sourceId || run.samples[sampleIndex]?.sourceId !== start.sourceId)
    throw new Error('The bookmark cursor and both endpoints must belong to the same source.');
  if (!(end.timestampMs > start.timestampMs))
    throw new Error(
      'The bookmark interval must have a positive duration at millisecond resolution.',
    );
  for (let i = startIndex + 1; i < endIndex; i++) {
    if (run.samples[i]!.sourceId === start.sourceId)
      throw new Error(
        'The bookmark endpoints must be consecutive accepted records of their source.',
      );
  }
  const cursor = await createMonitorBookmark(run, profile, format, sampleIndex, axis);
  const bindingSha256 = await sha256Hex(
    stableStringify({
      schema: INTERVAL_BOOKMARK_SCHEMA,
      cursorBindingSha256: cursor.bindingSha256,
      startIndex,
      endIndex,
      start,
      end,
    }),
  );
  return { ...cursor, schema: INTERVAL_BOOKMARK_SCHEMA, bindingSha256, startIndex, endIndex };
}

export async function readMonitorBookmark(file: Blob): Promise<Bookmark | IntervalBookmark> {
  if (file.size > BOOKMARK_MAX_BYTES) throw new Error('Bookmark exceeds the 1,024-byte limit.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > BOOKMARK_MAX_BYTES)
    throw new Error('Bookmark exceeds the 1,024-byte limit.');
  let text: string;
  let parsed: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Bookmark must contain valid UTF-8 JSON.');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error('Invalid bookmark fields.');
  const record = parsed as Record<string, unknown>;
  if (record.schema !== schema && record.schema !== INTERVAL_BOOKMARK_SCHEMA)
    throw new Error('Unsupported bookmark version.');
  const count = record.schema === schema ? 5 : 7;
  // Both formats use flat, colon-free scalar values. Extra separators expose duplicate JSON keys.
  if (
    Object.keys(record).length !== count ||
    text.split(':').length !== count + 1 ||
    typeof record.datasetSha256 !== 'string' ||
    !hashPattern.test(record.datasetSha256) ||
    typeof record.bindingSha256 !== 'string' ||
    !hashPattern.test(record.bindingSha256) ||
    !ordinal(record.sampleIndex) ||
    (record.axis !== 'order' && record.axis !== 'elapsed')
  )
    throw new Error('Invalid bookmark fields.');
  const fields: Omit<Bookmark, 'schema'> = {
    datasetSha256: record.datasetSha256,
    bindingSha256: record.bindingSha256,
    sampleIndex: record.sampleIndex,
    axis: record.axis,
  };
  if (record.schema === schema) return { schema, ...fields };
  if (
    !ordinal(record.startIndex) ||
    !ordinal(record.endIndex) ||
    record.startIndex >= record.endIndex
  )
    throw new Error('Invalid bookmark interval indices.');
  return {
    schema: INTERVAL_BOOKMARK_SCHEMA,
    ...fields,
    startIndex: record.startIndex,
    endIndex: record.endIndex,
  };
}

export async function checkMonitorBookmark(
  bookmark: Bookmark | IntervalBookmark,
  run: TelemetryRun,
  profile: DetectionProfile,
  format: FileImportFormat,
): Promise<void> {
  if (bookmark.datasetSha256 !== run.provenance.datasetSha256)
    throw new Error('Dataset fingerprint differs. Load the original telemetry file.');
  const expected =
    bookmark.schema === INTERVAL_BOOKMARK_SCHEMA
      ? await createIntervalBookmark(
          run,
          profile,
          format,
          bookmark.sampleIndex,
          bookmark.axis,
          bookmark,
        )
      : await createMonitorBookmark(run, profile, format, bookmark.sampleIndex, bookmark.axis);
  if (bookmark.bindingSha256 !== expected.bindingSha256)
    throw new Error(
      'Bookmark does not match this observation or interpretation. Check the imported data and active profile.',
    );
}
