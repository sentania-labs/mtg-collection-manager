import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BulkFormatError, bulkObjects, decompressed, lines } from './bulk-stream.js';

/** Delivers `bytes` in pieces of `size`, the way a download or a file read does. */
async function* inChunks(bytes: Buffer, size: number): AsyncGenerator<Uint8Array> {
  for (let start = 0; start < bytes.length; start += size) {
    await Promise.resolve();
    yield bytes.subarray(start, start + size);
  }
}

async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = [];
  for await (const item of source) all.push(item);
  return all;
}

const cards = [
  { id: 1, name: 'Force of Will' },
  { id: 2, name: 'Lim-Dûl’s Vault' },
  { id: 3, name: 'Jötun Grunt' },
];
const jsonl = Buffer.from(cards.map((card) => `${JSON.stringify(card)}\n`).join(''));

describe('lines', () => {
  it('splits on newlines however the bytes are chunked', async () => {
    for (const size of [1, 2, 3, 7, 1000]) {
      const result = await collect(lines(inChunks(jsonl, size)));
      expect(result.map((line) => JSON.parse(line) as unknown)).toEqual(cards);
    }
  });

  it('yields a last line that has no newline after it', async () => {
    expect(await collect(lines(inChunks(Buffer.from('a\nb'), 2)))).toEqual(['a', 'b']);
  });

  it('yields nothing for an empty stream', async () => {
    expect(await collect(lines(inChunks(Buffer.alloc(0), 1)))).toEqual([]);
  });
});

describe('decompressed', () => {
  it('gunzips gzip and passes anything else through', async () => {
    const zipped = Buffer.concat(await collect(decompressed(inChunks(gzipSync(jsonl), 5))));
    const plain = Buffer.concat(await collect(decompressed(inChunks(jsonl, 5))));
    expect(zipped.equals(jsonl)).toBe(true);
    expect(plain.equals(jsonl)).toBe(true);
  });

  it('recognises gzip even when the first chunk is a single byte', async () => {
    const result = Buffer.concat(await collect(decompressed(inChunks(gzipSync(jsonl), 1))));
    expect(result.equals(jsonl)).toBe(true);
  });

  it('fails on a gzip file that was cut short', async () => {
    const zipped = gzipSync(jsonl);
    const truncated = zipped.subarray(0, zipped.length - 12);
    await expect(collect(decompressed(inChunks(truncated, 16)))).rejects.toThrow(/unexpected end/);
  });

  it('lets go of its source when the reader stops early', async () => {
    let released = false;
    async function* source(): AsyncGenerator<Uint8Array> {
      try {
        for (;;) {
          await Promise.resolve();
          yield Buffer.from('x\n');
        }
      } finally {
        released = true;
      }
    }
    for await (const line of lines(decompressed(source()))) {
      expect(line).toBe('x');
      break;
    }
    expect(released).toBe(true);
  });
});

describe('bulkObjects', () => {
  it('reads gzipped JSON Lines, the format Scryfall publishes', async () => {
    const result = await collect(bulkObjects(inChunks(gzipSync(jsonl), 9)));
    expect(result.map((entry) => entry.value)).toEqual(cards);
    expect(result.map((entry) => entry.lineNumber)).toEqual([1, 2, 3]);
  });

  it('reads a JSON array written one element per line, the older format', async () => {
    const array = Buffer.from(`[\n${cards.map((card) => JSON.stringify(card)).join(',\n')}\n]\n`);
    const result = await collect(bulkObjects(inChunks(array, 11)));
    expect(result.map((entry) => entry.value)).toEqual(cards);
  });

  it('skips blank lines', async () => {
    const result = await collect(bulkObjects(inChunks(Buffer.from('\n{"a":1}\n\n{"a":2}\n'), 4)));
    expect(result.map((entry) => entry.value)).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('names the line that is not JSON', async () => {
    const broken = Buffer.from('{"a":1}\n{"a":\n');
    const failure = await collect(bulkObjects(inChunks(broken, 64))).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(BulkFormatError);
    expect((failure as Error).message).toContain('Line 2');
  });
});
