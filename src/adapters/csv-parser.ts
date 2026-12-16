export interface ParsedCsv {
  records: string[][];
  /** One-based physical start line for each retained logical record, including the header. */
  recordStartLines: number[];
  errors: Array<{ rowNumber: number; message: string }>;
}

/** Small RFC 4180 parser used by the engineering core in both browsers and Node. */
export function parseCsv(input: string): ParsedCsv {
  const records: string[][] = [];
  const recordStartLines: number[] = [];
  const errors: ParsedCsv['errors'] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let line = 1;
  let recordStartLine = 1;
  let quoteStartLine = 1;

  const finishField = (): void => {
    record.push(field);
    field = '';
  };

  const finishRecord = (): void => {
    finishField();
    if (record.some((value) => value.trim() !== '')) {
      records.push(record);
      recordStartLines.push(recordStartLine);
    }
    record = [];
  };

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (character === '\r' || character === '\n') {
      const crlf = character === '\r' && input[index + 1] === '\n';
      if (inQuotes) field += crlf ? '\r\n' : character;
      else finishRecord();
      if (crlf) index++;
      line++;
      if (!inQuotes) recordStartLine = line;
      continue;
    }
    if (inQuotes) {
      if (character === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"') {
      if (field.length === 0) {
        inQuotes = true;
        quoteStartLine = line;
      } else {
        errors.push({
          rowNumber: line,
          message: 'Unexpected quote inside an unquoted field on physical line ' + line + '.',
        });
        field += character;
      }
    } else if (character === ',') {
      finishField();
    } else {
      field += character;
    }
  }

  if (inQuotes)
    errors.push({
      rowNumber: quoteStartLine,
      message:
        'Quoted field opened on physical line ' +
        quoteStartLine +
        ' was not closed before end of input on line ' +
        line +
        '.',
    });
  if (field.length > 0 || record.length > 0) finishRecord();

  return { records, recordStartLines, errors };
}

export function csvHeaders(record: string[] = []): string[] {
  return record.map((header) => header.trim().replace(/^\uFEFF/, ''));
}

/** A width mismatch leaves every field unassigned. */
export function namedCsvFields(
  headers: string[],
  record: string[],
): Record<string, string> | undefined {
  if (record.length !== headers.length) return undefined;
  return Object.fromEntries(headers.map((name, i) => [name, record[i]!]));
}

export function recordsToObjects(records: string[][]): {
  headers: string[];
  rows: Array<Record<string, string | undefined>>;
} {
  const headers = csvHeaders(records[0]);
  const rows = records.slice(1).map((record, i) => {
    const fields = namedCsvFields(headers, record);
    if (!fields)
      throw new Error(
        'CSV record ' +
          (i + 2) +
          ' has ' +
          record.length +
          ' fields; the header has ' +
          headers.length +
          '.',
      );
    return fields;
  });
  return { headers, rows };
}
