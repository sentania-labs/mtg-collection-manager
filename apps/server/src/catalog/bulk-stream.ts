import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import { createGunzip } from 'node:zlib';

/**
 * Reading a Scryfall bulk data file without ever holding it in memory.
 *
 * The file is a gzipped JSON Lines archive: one card object per line, about
 * 80 MB compressed and 650 MB decompressed. Everything here is an async
 * generator pulled by its consumer, so the download, the decompression and
 * the parsing all run at the speed the database writes go, and memory use
 * stays at a few chunks whatever the size of the file.
 */

/**
 * Yields the bytes of `source`, gunzipped if they are gzip. Decided by the
 * first two bytes rather than by a file name or a response header, so the
 * same code reads the download, a .jsonl.gz on disk and a plain .jsonl.
 */
export async function* decompressed(source: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  const iterator = source[Symbol.asyncIterator]();
  let head = Buffer.alloc(0);
  let ended = false;
  while (head.length < 2 && !ended) {
    const next = await iterator.next();
    if (next.done) ended = true;
    else head = Buffer.concat([head, next.value]);
  }

  async function* rest(): AsyncGenerator<Buffer> {
    try {
      if (head.length > 0) yield head;
      while (!ended) {
        const next = await iterator.next();
        if (next.done) return;
        yield Buffer.from(next.value.buffer, next.value.byteOffset, next.value.byteLength);
      }
    } finally {
      // Stopping early (a failed load) must let go of the download or the file.
      await iterator.return?.();
    }
  }

  if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
    const gunzip = createGunzip();
    // A failure in either stream destroys the other and surfaces through the
    // iteration below, so the rejection itself needs no second handler.
    pipeline(Readable.from(rest()), gunzip).catch(() => undefined);
    yield* gunzip as AsyncIterable<Buffer>;
  } else {
    yield* rest();
  }
}

/** Splits a stream of UTF-8 bytes into lines, without the line endings. */
export async function* lines(source: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  for await (const chunk of source) {
    pending += decoder.write(chunk);
    let start = 0;
    for (let end = pending.indexOf('\n', start); end !== -1; end = pending.indexOf('\n', start)) {
      yield pending.slice(start, end);
      start = end + 1;
    }
    pending = pending.slice(start);
  }
  pending += decoder.end();
  if (pending.length > 0) yield pending;
}

export class BulkFormatError extends Error {
  override readonly name = 'BulkFormatError';
}

/**
 * Yields each JSON object in a bulk file. JSON Lines is the format Scryfall
 * publishes; a JSON array written one element per line, which is what the
 * files used to be, reads the same way.
 */
export async function* bulkObjects(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<{ lineNumber: number; value: unknown }> {
  let lineNumber = 0;
  for await (const raw of lines(decompressed(source))) {
    lineNumber += 1;
    let line = raw.trim();
    if (line === '' || line === '[' || line === ']') continue;
    if (line.endsWith(',')) line = line.slice(0, -1);
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new BulkFormatError(`Line ${lineNumber} of the bulk file is not valid JSON.`);
    }
    yield { lineNumber, value };
  }
}
