export interface ThrottleOptions {
  /** Failures allowed in a row before further attempts are delayed. */
  readonly freeFailures: number;
  /** The delay after the first failure past `freeFailures`; each further failure doubles it. */
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  /** How long after its delay ends a key is forgotten. */
  readonly forgetAfterMs: number;
  /** Most distinct keys tracked per group. Further keys share one entry. */
  readonly maxKeysPerGroup?: number;
}

interface Entry {
  failures: number;
  blockedUntil: number;
  forgetAt: number;
}

const SWEEP_INTERVAL_MS = 60_000;
const OVERFLOW_KEY = '*overflow*';

/**
 * Slows down repeated failures. Only failures count; after `freeFailures` of
 * them each further one doubles how long the key is refused, up to a ceiling.
 * It is a delay, not a lockout: the delay ends by itself, a success can clear
 * the key, and nothing else can extend it.
 *
 * Entries are grouped (by client address, say). Memory stays bounded without
 * ever dropping a live entry to make room: entries expire with time, and one
 * group can only hold `maxKeysPerGroup` keys before the rest share one.
 *
 * Held per process: with more than one server process each keeps its own.
 */
export class FailureThrottle {
  readonly #groups = new Map<string, Map<string, Entry>>();
  #nextSweep = 0;

  constructor(private readonly options: ThrottleOptions) {}

  /** Milliseconds until an attempt is allowed again; 0 when it is allowed now. */
  retryAfterMs(group: string, key = '', now = Date.now()): number {
    const entries = this.#groups.get(group);
    if (!entries) return 0;
    const entry = entries.get(this.#slot(entries, key, now));
    if (!entry || entry.forgetAt <= now) return 0;
    return Math.max(0, entry.blockedUntil - now);
  }

  recordFailure(group: string, key = '', now = Date.now()): void {
    this.#sweep(now);
    let entries = this.#groups.get(group);
    if (!entries) {
      entries = new Map();
      this.#groups.set(group, entries);
    }
    const slot = this.#slot(entries, key, now);
    let entry = entries.get(slot);
    if (!entry || entry.forgetAt <= now) entry = { failures: 0, blockedUntil: 0, forgetAt: 0 };

    entry.failures += 1;
    const excess = entry.failures - this.options.freeFailures;
    const delay =
      excess <= 0
        ? 0
        : Math.min(
            this.options.baseDelayMs * 2 ** Math.min(excess - 1, 30),
            this.options.maxDelayMs,
          );
    entry.blockedUntil = now + delay;
    entry.forgetAt = entry.blockedUntil + this.options.forgetAfterMs;
    entries.set(slot, entry);
  }

  /** Forgets the failures recorded for one key, e.g. after a success. */
  clear(group: string, key = ''): void {
    const entries = this.#groups.get(group);
    if (!entries) return;
    entries.delete(key);
    if (entries.size === 0) this.#groups.delete(group);
  }

  /** The key an attempt is tracked under: its own, or the shared one once the group is full. */
  #slot(entries: Map<string, Entry>, key: string, now: number): string {
    const max = this.options.maxKeysPerGroup;
    if (max === undefined || entries.has(key) || entries.size < max) return key;
    for (const [other, entry] of entries) {
      if (entry.forgetAt <= now) entries.delete(other);
    }
    return entries.size < max ? key : OVERFLOW_KEY;
  }

  #sweep(now: number): void {
    if (now < this.#nextSweep) return;
    this.#nextSweep = now + SWEEP_INTERVAL_MS;
    for (const [group, entries] of this.#groups) {
      for (const [key, entry] of entries) {
        if (entry.forgetAt <= now) entries.delete(key);
      }
      if (entries.size === 0) this.#groups.delete(group);
    }
  }
}

export interface SignInLimits {
  /** Failures from one address against one username before delays begin. */
  readonly perUsername: number;
  /** Failures from one address, whatever the usernames, before delays begin. */
  readonly perAddress: number;
}

export const DEFAULT_SIGN_IN_LIMITS: SignInLimits = { perUsername: 5, perAddress: 20 };

const SIGN_IN_DELAYS = { baseDelayMs: 1_000, maxDelayMs: 15 * 60_000, forgetAfterMs: 15 * 60_000 };
const USERNAMES_PER_ADDRESS = 32;

/**
 * Sign-in throttling. Failures are tracked per client address and username,
 * so someone guessing at an account is slowed without anyone else being
 * locked out of it, and per client address across all usernames. A successful
 * sign-in clears only the address-and-username pair: it must not reset the
 * address count, or a guesser holding one valid account could reset it
 * between guesses.
 */
export class SignInThrottle {
  readonly #pairs: FailureThrottle;
  readonly #addresses: FailureThrottle;

  constructor(limits: SignInLimits = DEFAULT_SIGN_IN_LIMITS) {
    this.#pairs = new FailureThrottle({
      ...SIGN_IN_DELAYS,
      freeFailures: limits.perUsername,
      maxKeysPerGroup: USERNAMES_PER_ADDRESS,
    });
    this.#addresses = new FailureThrottle({ ...SIGN_IN_DELAYS, freeFailures: limits.perAddress });
  }

  retryAfterMs(address: string, username: string, now = Date.now()): number {
    return Math.max(
      this.#pairs.retryAfterMs(address, username, now),
      this.#addresses.retryAfterMs(address, '', now),
    );
  }

  recordFailure(address: string, username: string, now = Date.now()): void {
    this.#pairs.recordFailure(address, username, now);
    this.#addresses.recordFailure(address, '', now);
  }

  recordSuccess(address: string, username: string): void {
    this.#pairs.clear(address, username);
  }
}
