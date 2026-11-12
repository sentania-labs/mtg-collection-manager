/**
 * Reading comma-separated files as collection tools write them: one record
 * to a line, fields quoted where they hold a comma, a quote inside a quoted
 * field doubled, lines ending in LF, CRLF or CR.
 *
 * A quoted field does not run over a line end here. General CSV allows it,
 * but no collection export has a line break inside a card name, a set or a
 * binder, and allowing it means one stray quote swallows every line down to
 * the next quote in the file. A line whose quote is never closed is instead
 * returned as it is, marked, and the next line is read as usual.
 */

export interface CsvRecord {
  /** The line of the file the record is on, counted from 1. */
  readonly line: number;
  /** The record's fields, unquoted and trimmed. */
  readonly fields: readonly string[];
  /** The line exactly as it is in the file. */
  readonly text: string;
  /** True for a line with a quote that is never closed. Its one field is the line itself. */
  readonly malformed: boolean;
}

/** The fields of one line, or undefined when a quote on it is never closed. */
function splitLine(text: string): string[] | undefined {
  const fields: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (quoted) {
      if (ch !== '"') {
        field += ch;
      } else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else {
        quoted = false;
      }
    } else if (ch === '"' && field.trim() === '') {
      // A quote opens a quoted field only at the start of the field. Anywhere
      // else it is a character like any other.
      quoted = true;
      field = '';
    } else if (ch === ',') {
      fields.push(field.trim());
      field = '';
    } else {
      field += ch;
    }
  }
  if (quoted) return undefined;
  fields.push(field.trim());
  return fields;
}

/** Splits a file into records, one for each line with something on it. */
export function parseCsv(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  text.split(/\r\n|\n|\r/).forEach((raw, position) => {
    if (raw.trim() === '') return;
    const fields = splitLine(raw);
    records.push(
      fields
        ? { line: position + 1, fields, text: raw, malformed: false }
        : { line: position + 1, fields: [raw.trim()], text: raw, malformed: true },
    );
  });
  return records;
}
