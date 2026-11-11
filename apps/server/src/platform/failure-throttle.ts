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
  /** Most distinct groups tracked, counting the shared one. Further groups share it. */
  readonly maxGroups?: number;
  /** The longest delay on a shared slot: the shared group, or the shared key within a group. */
  readonly sharedMaxDelayMs?: number;
}

interface Entry {
  failures: number;
  blockedUntil: number;
  forgetAt: number;
  /** When the latest failure was counted, and the one before it. */
  failedAt: number;
  previousFailedAt: number;
}

const SWEEP_INTERVAL_MS = 60_000;
const OVERFLOW_KEY = '*overflow*';
const OVERFLOW_GROUP = '*overflow*';

/**
 * Slows down repeated failures. Only failures count; after `freeFailures` of
 * them each further one doubles how long the key is refused, up to a ceiling.
 * It is a delay, not a lockout: the delay ends by itself, a success can clear
 * the key, and nothing else can extend it.
 *
 * Entries are grouped (by client address, say). Memory stays bounded without
 * ever dropping a live entry to make room: entries expire with time, and once
 * a group holds `maxKeysPerGroup` keys, or `maxGroups` groups are tracked, the
 * rest share one entry. Many different clients land on a shared entry, so its
 * delay is held to `sharedMaxDelayMs`: still a slowdown, never a long lockout
 * for a client that only happens to be untracked.
 *
 * Held per process: with more than one server process each keeps its own.
 */
export class FailureThrottle {
  readonly #groups = new Map<string, Map<string, Entry>>();
  #nextSweep = 0;

  /** How many groups are tracked right now, including the shared one. */
  get trackedGroups(): number {
    return this.#groups.size;
  }

  constructor(private readonly options: ThrottleOptions) {}

  /** Milliseconds until an attempt is allowed again; 0 when it is allowed now. */
  retryAfterMs(group: string, key = '', now = Date.now()): number {
    const found = this.#find(group, key, now);
    if (!found || found.entry.forgetAt <= now) return 0;
    return Math.max(0, found.entry.blockedUntil - now);
  }

  recordFailure(group: string, key = '', now = Date.now(), maxDelayMs = Infinity): void {
    this.#sweep(now);
    const groupSlot = this.#groupSlot(group, now);
    let entries = this.#groups.get(groupSlot);
    if (!entries) {
      entries = new Map();
      this.#groups.set(groupSlot, entries);
    }
    const slot = this.#slot(entries, key, now);
    let entry = entries.get(slot);
    if (!entry || entry.forgetAt <= now) {
      entry = { failures: 0, blockedUntil: 0, forgetAt: 0, failedAt: now, previousFailedAt: now };
    }

    entry.failures += 1;
    entry.previousFailedAt = entry.failedAt;
    entry.failedAt = now;
    this.#setDelay(entry, now, this.#ceiling(groupSlot, slot, maxDelayMs));
    entries.set(slot, entry);
  }

  /**
   * Takes back the latest recorded failure, for an attempt that turned out to
   * be a success. The delay goes back to what it was before that failure.
   */
  release(group: string, key = '', now = Date.now(), maxDelayMs = Infinity): void {
    const found = this.#find(group, key, now);
    if (!found || found.entry.forgetAt <= now) return;
    const { entry } = found;
    entry.failures -= 1;
    if (entry.failures <= 0) {
      this.#delete(found);
      return;
    }
    entry.failedAt = entry.previousFailedAt;
    this.#setDelay(entry, entry.failedAt, this.#ceiling(found.groupSlot, found.slot, maxDelayMs));
  }

  /** Forgets the failures recorded for one key, e.g. after a success. */
  clear(group: string, key = '', now = Date.now()): void {
    const found = this.#find(group, key, now);
    if (found) this.#delete(found);
  }

  #ceiling(groupSlot: string, slot: string, maxDelayMs: number): number {
    const shared = groupSlot === OVERFLOW_GROUP || slot === OVERFLOW_KEY;
    return shared ? Math.min(maxDelayMs, this.options.sharedMaxDelayMs ?? Infinity) : maxDelayMs;
  }

  /** The delay and expiry that follow from `entry.failures`, counted from `at`. */
  #setDelay(entry: Entry, at: number, maxDelayMs: number): void {
    const excess = entry.failures - this.options.freeFailures;
    const delay =
      excess <= 0
        ? 0
        : Math.min(
            this.options.baseDelayMs * 2 ** Math.min(excess - 1, 30),
            Math.min(this.options.maxDelayMs, maxDelayMs),
          );
    entry.blockedUntil = at + delay;
    entry.forgetAt = entry.blockedUntil + this.options.forgetAfterMs;
  }

  #find(group: string, key: string, now: number) {
    const groupSlot = this.#groupSlot(group, now);
    const entries = this.#groups.get(groupSlot);
    if (!entries) return undefined;
    const slot = this.#slot(entries, key, now);
    const entry = entries.get(slot);
    return entry && { groupSlot, entries, slot, entry };
  }

  #delete(found: { groupSlot: string; entries: Map<string, Entry>; slot: string }): void {
    found.entries.delete(found.slot);
    if (found.entries.size === 0) this.#groups.delete(found.groupSlot);
  }

  /** The group an attempt is tracked in: its own, or the shared one once too many are tracked. */
  #groupSlot(group: string, now: number): string {
    const max = this.options.maxGroups;
    if (max === undefined || this.#groups.has(group) || this.#groups.size < max - 1) return group;
    this.#expire(now);
    return this.#groups.size < max - 1 ? group : OVERFLOW_GROUP;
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
    this.#expire(now);
  }

  #expire(now: number): void {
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
const TRACKED_ADDRESSES = 10_000;
/**
 * The longest delay on anything many clients share: every client behind a
 * proxy that is not trusted, addresses beyond the tracked bound, and
 * usernames beyond an address's bound. It must never hold anyone out for long.
 */
export const SHORT_MAX_DELAY_MS = 30_000;

/**
 * Sign-in throttling. Failures are tracked per client address and username,
 * so someone guessing at an account is slowed without anyone else being
 * locked out of it, and per client address across all usernames.
 *
 * An attempt is counted as a failure the moment it is allowed, before its
 * password is checked, so concurrent attempts cannot all pass a check that
 * only the first of them would have failed. A success gives that count back
 * and clears the address-and-username pair. It does not clear the address's
 * earlier failures, or a guesser holding one valid account could reset the
 * count between guesses.
 */
export class SignInThrottle {
  readonly #pairs: FailureThrottle;
  readonly #addresses: FailureThrottle;

  constructor(
    limits: SignInLimits,
    private readonly proxyTrusted: () => boolean,
    trackedAddresses = TRACKED_ADDRESSES,
  ) {
    this.#pairs = new FailureThrottle({
      ...SIGN_IN_DELAYS,
      freeFailures: limits.perUsername,
      maxKeysPerGroup: USERNAMES_PER_ADDRESS,
      maxGroups: trackedAddresses,
      sharedMaxDelayMs: SHORT_MAX_DELAY_MS,
    });
    this.#addresses = new FailureThrottle({
      ...SIGN_IN_DELAYS,
      freeFailures: limits.perAddress,
      maxGroups: trackedAddresses,
      sharedMaxDelayMs: SHORT_MAX_DELAY_MS,
    });
  }

  /** How many client addresses are tracked right now, including the shared one. */
  get trackedAddresses(): number {
    return Math.max(this.#pairs.trackedGroups, this.#addresses.trackedGroups);
  }

  /** Milliseconds to wait, or 0 when the attempt may go ahead, in which case it is now counted. */
  attempt(address: string, username: string, now = Date.now()): number {
    const wait = Math.max(
      this.#pairs.retryAfterMs(address, username, now),
      this.#addresses.retryAfterMs(address, '', now),
    );
    if (wait > 0) return wait;
    this.#pairs.recordFailure(address, username, now);
    this.#addresses.recordFailure(address, '', now, this.#addressMaxDelayMs());
    return 0;
  }

  /** The attempt that `attempt` counted was a success. */
  succeeded(address: string, username: string, now = Date.now()): void {
    this.#pairs.clear(address, username, now);
    this.#addresses.release(address, '', now, this.#addressMaxDelayMs());
  }

  #addressMaxDelayMs(): number {
    return this.proxyTrusted() ? Infinity : SHORT_MAX_DELAY_MS;
  }
}
