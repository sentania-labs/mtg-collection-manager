/**
 * Rebuilds default-cards-sample.jsonl.gz, the card data the integration tests
 * load, from a real Scryfall Default Cards bulk file.
 *
 *   node --experimental-strip-types apps/server/test/fixtures/make-sample.ts \
 *     /path/to/default-cards-YYYYMMDDHHMMSS.jsonl.gz
 *
 * The sample is every printing of the cards named below, copied line for line
 * and in file order: nothing is edited, so the tests see exactly what Scryfall
 * publishes. Get the bulk file from https://scryfall.com/docs/api/bulk-data.
 * It is about 80 MB; never download it from a test or from CI.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createGunzip, createGzip } from 'node:zlib';

/** Card name, and why it is in the sample. */
const CARDS: Record<string, string> = {
  'Force of Will': 'the done-when card: 20 printings, one Japanese-only',
  'Force of Negation': 'shares a prefix with Force of Will; has etched printings',
  'Force of Vigor': 'shares a prefix with Force of Will',
  "Lim-Dûl's Vault": 'accent, hyphen and apostrophe in the name',
  'Jötun Grunt': 'accent; a collector number with a letter (B5)',
  Séance: 'accent',
  Dandân: 'accent; printings in English, Italian and Japanese',
  'Delver of Secrets // Insectile Aberration': 'transform: two faces, each with its own picture',
  'Fire // Ice': 'split: two faces, one picture; gold-bordered and etched printings',
  'Bonecrusher Giant // Stomp': 'adventure',
  'Valki, God of Lies // Tibalt, Cosmic Impostor': 'modal double-faced',
  'Akki Lavarunner // Tok-Tok, Volcano Born': 'flip',
  'Gisela, the Broken Blade': 'meld part',
  'Bruna, the Fading Light': 'meld part',
  'Brisela, Voice of Nightmares': 'meld result',
  "Urza's Saga": 'saga; apostrophe',
  'Oko, Thief of Crowns': 'banned in several formats',
  'Black Lotus':
    'restricted in Vintage; Old School legality differs by printing; oversized printings',
  'Null Rod': 'two printings',
  'Stony Silence': 'ordinary reprint',
  "Jinnie Fay, Jetmir's Second": 'a card that also exists as a reversible card',
  "Jinnie Fay, Jetmir's Second // Jinnie Fay, Jetmir's Second":
    'reversible card: no oracle_id of its own',
  'Liliana, Dreadhorde General': 'a Japanese alternate-art printing; collector number 97★',
  'Marit Lage': 'token',
  'Chandra, Dressed to Kill Emblem': 'emblem',
  "Fell Beast's Shriek // Fell Beast's Shriek": 'art series card',
  'Memory Lapse // Memory Lapse': 'art series card with no image (image_status missing)',
  "Kemba's Outfitter": 'digital only (Alchemy)',
};

const [source] = process.argv.slice(2);
if (source === undefined) {
  process.stderr.write('usage: make-sample.ts <default-cards bulk file (.jsonl or .jsonl.gz)>\n');
  process.exit(2);
}

const target = fileURLToPath(new URL('./default-cards-sample.jsonl.gz', import.meta.url));
const input = source.endsWith('.gz')
  ? createReadStream(source).pipe(createGunzip())
  : createReadStream(source);
const found = new Map<string, number>();

async function* selected(): AsyncGenerator<string> {
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    const name = (JSON.parse(line) as { name: string }).name;
    if (!Object.hasOwn(CARDS, name)) continue;
    found.set(name, (found.get(name) ?? 0) + 1);
    yield `${line}\n`;
  }
}

await pipeline(selected, createGzip({ level: 9 }), createWriteStream(target));

const missing = Object.keys(CARDS).filter((name) => !found.has(name));
for (const [name, count] of found) process.stdout.write(`${String(count).padStart(4)}  ${name}\n`);
process.stdout.write(`${[...found.values()].reduce((a, b) => a + b, 0)} printings -> ${target}\n`);
if (missing.length > 0) {
  process.stderr.write(`not in the bulk file: ${missing.join('; ')}\n`);
  process.exit(1);
}
