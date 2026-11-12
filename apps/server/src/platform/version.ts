import { readFileSync } from 'node:fs';

/** The version in this package's package.json, which sits one level above src/ and dist/. */
function readVersion(): string {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    );
    const version = (manifest as { version?: unknown }).version;
    return typeof version === 'string' && version !== '' ? version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export const APP_VERSION = readVersion();

/**
 * How Arcana names itself to other services. Scryfall requires an accurate
 * User-Agent: "the name of your application, such as MTGExampleApp/1.0".
 */
export const USER_AGENT = `Arcana/${APP_VERSION}`;
