/**
 * Reading comma-separated files as collection tools write them: fields may be
 * quoted, a quoted field may hold commas, line breaks and doubled quotes, and
 * lines may end in LF, CRLF or CR.
 */

export interface CsvRecord {
  /** The line of the file the record starts on, counted from 1. */
  readonly line: number;
  /** The record's fields, unquoted and trimmed. */
  readonly fields: readonly string[];
  /** The record exactly as it is in the file. */
  readonly text: string;
}

/** Splits a file into records. Lines with nothing on them are left out. */
export function parseCsv(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;
  let startIndex = 0;

  const endRecord = (end: number) => {
    fields.push(field.trim());
    const raw = text.slice(startIndex, end);
    if (raw.trim() !== '') records.push({ line: startLine, fields, text: raw });
    fields = [];
    field = '';
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
    } else if (ch === '"' && field.trim() === '') {
      // A quote opens a quoted field only at the start of the field. Anywhere
      // else it is a character like any other.
      quoted = true;
      field = '';
    } else if (ch === ',') {
      fields.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      endRecord(i);
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      line += 1;
      startLine = line;
      startIndex = i + 1;
    } else {
      field += ch;
    }
  }
  if (startIndex < text.length) endRecord(text.length);
  return records;
}
