import type { TelemetryRun, ValidationIssue, ValidationIssueCode } from '../core/types';

export const VALIDATION_SUMMARY_VERSION = 'validation-summary.v1';
export const VALIDATION_SUMMARY_FILENAME = `${VALIDATION_SUMMARY_VERSION}.json`;

// Keep this wire vocabulary explicit. A new adapter code requires a privacy review here.
const allowedCodes = {
  BLANK_VALUE: true,
  DUPLICATE_SOURCE: true,
  EMPTY_INPUT: true,
  INVALID_QUALITY_FLAG: true,
  INVALID_TIMESTAMP: true,
  MALFORMED_CSV: true,
  MISSING_HEADER: true,
  MISSING_SOURCE: true,
  MISSING_UNIT: true,
  MISSING_VALUE: true,
  NONFINITE_VALUE: true,
  NONNUMERIC_VALUE: true,
  PROFILE_MISMATCH: true,
  SAMPLE_LIMIT_EXCEEDED: true,
  SCHEMA_MISMATCH: true,
  UNSUPPORTED_SCHEMA_VERSION: true,
  UPLOAD_TOO_LARGE: true,
} satisfies Record<ValidationIssueCode, true>;

function tally() {
  return { occurrences: 0, rows: new Set<number>(), runLevelOccurrences: 0, fatalOccurrences: 0 };
}

function record(totals: ReturnType<typeof tally>, issue: ValidationIssue): void {
  totals.occurrences++;
  if (issue.rowNumber === undefined) totals.runLevelOccurrences++;
  else totals.rows.add(issue.rowNumber);
  if (issue.disposition === 'fatal') totals.fatalOccurrences++;
}

function counts(totals: ReturnType<typeof tally>) {
  return {
    occurrences: totals.occurrences,
    affectedRowCount: totals.rows.size,
    affectedRowNumbers: [...totals.rows].sort((a, b) => a - b),
    runLevelOccurrences: totals.runLevelOccurrences,
    fatalOccurrences: totals.fatalOccurrences,
  };
}

/** Build exclusively from adapter totals and canonical issues, independent of filters and findings. */
export function buildValidationSummary(
  run: Pick<TelemetryRun, 'fatal' | 'provenance' | 'validationIssues'>,
) {
  const { totalRows, acceptedRecords, quarantinedRecords } = run.provenance;
  if (
    ![totalRows, acceptedRecords, quarantinedRecords].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    acceptedRecords + quarantinedRecords > totalRows ||
    typeof run.fatal !== 'boolean' ||
    !Array.isArray(run.validationIssues)
  ) {
    throw new Error('Invalid validation summary totals.');
  }

  const totals = tally();
  const byCode = new Map<ValidationIssueCode, ReturnType<typeof tally>>();
  for (const issue of run.validationIssues) {
    if (
      !issue ||
      typeof issue.code !== 'string' ||
      !Object.hasOwn(allowedCodes, issue.code) ||
      (issue.disposition !== 'recoverable' && issue.disposition !== 'fatal') ||
      (issue.rowNumber !== undefined &&
        (!Number.isSafeInteger(issue.rowNumber) || issue.rowNumber < 1))
    ) {
      throw new Error('Unsupported validation issue in summary.');
    }
    let group = byCode.get(issue.code);
    if (!group) {
      group = tally();
      byCode.set(issue.code, group);
    }
    record(group, issue);
    record(totals, issue);
  }
  const hasFatalIssues = totals.fatalOccurrences > 0;
  if (run.fatal !== hasFatalIssues) {
    throw new Error('Inconsistent fatal validation status.');
  }
  return {
    schemaVersion: VALIDATION_SUMMARY_VERSION,
    receivedRecords: totalRows,
    acceptedRecords,
    quarantinedRecords,
    fatal: run.fatal,
    issues: counts(totals),
    byCode: [...byCode.keys()].sort().map((code) => ({ code, ...counts(byCode.get(code)!) })),
  };
}
