export interface ParsedTimestamp {
  normalized: string;
  timestampMs: number;
}

/**
 * Parses the legacy elapsed-time format (minutes:seconds) without assuming wall-clock time.
 * The canonical timestamp is anchored to the Unix epoch solely to support ordering and rates.
 */
export function parseLegacyElapsedTimestamp(value: string): ParsedTimestamp | null {
  const match = /^(\d{1,6}):([0-5]\d(?:\.\d{1,3})?)$/.exec(value.trim());
  if (!match) return null;

  const minutes = Number(match[1]);
  const seconds = Number(match[2]);
  const timestampMs = Math.round((minutes * 60 + seconds) * 1_000);
  return { normalized: new Date(timestampMs).toISOString(), timestampMs };
}

/** Validate the stated civil time before applying its explicit UTC offset. */
export function inspectTelemetryTimestamp(value: unknown): ParsedTimestamp | { error: string } {
  const match =
    typeof value === 'string' &&
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?([Zz]|([+-])(\d{2}):(\d{2}))?$/.exec(
      value.trim(),
    );
  if (!match)
    return {
      error:
        'Invalid timestamp format. Use YYYY-MM-DDTHH:mm:ss with Z or a numeric offset such as -05:00.',
    };
  const [, ys, ms, ds, hs, mins, secs, fraction, zone, sign, offsetHours, offsetMinutes] = match;
  const year = Number(ys),
    month = Number(ms),
    day = Number(ds);
  // Date.UTC interprets years 0 through 99 as 1900 through 1999.
  const civil = new Date(0);
  civil.setUTCFullYear(year, month - 1, day);
  if (
    civil.getUTCFullYear() !== year ||
    civil.getUTCMonth() !== month - 1 ||
    civil.getUTCDate() !== day
  )
    return { error: 'Invalid Gregorian calendar date. Check the month, day and leap year.' };
  const hour = Number(hs),
    minute = Number(mins),
    second = Number(secs);
  if (hour > 23 || minute > 59 || second > 59)
    return { error: 'Invalid clock time. Use hours 00–23 and minutes and seconds 00–59.' };
  if (!zone)
    return { error: 'Missing time zone. Add Z or an explicit numeric offset such as -05:00.' };
  const offsetHour = Number(offsetHours ?? 0),
    offsetMinute = Number(offsetMinutes ?? 0);
  if (offsetHour > 23 || offsetMinute > 59)
    return { error: 'Invalid UTC offset. Use ±HH:MM with hours 00–23 and minutes 00–59.' };
  const milliseconds = Number((fraction ?? '').slice(0, 3).padEnd(3, '0'));
  const localMs = civil.setUTCHours(hour, minute, second, milliseconds);
  const offsetMs = (offsetHour * 60 + offsetMinute) * 60000 * (sign === '-' ? -1 : 1);
  const timestampMs = localMs - offsetMs;
  return { normalized: new Date(timestampMs).toISOString(), timestampMs };
}

export function parseIsoTimestamp(value: string): ParsedTimestamp | null {
  const result = inspectTelemetryTimestamp(value);
  return 'error' in result ? null : result;
}
