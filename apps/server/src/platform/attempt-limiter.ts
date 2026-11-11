/**
 * Counts attempts per key in fixed windows, in memory. Used where the key is
 * something a client cannot forge (a username, an account id), alongside the
 * per-address limit, which a client that can set X-Forwarded-For can.
 *
 * Held per process: with more than one server process each keeps its own count.
 */
export class AttemptLimiter {
  readonly #windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    /** Upper bound on tracked keys, so a flood of distinct keys cannot grow memory without limit. */
    private readonly maxKeys = 10_000,
  ) {}

  /** Records one attempt for `key`. Returns false when it is over the limit. */
  allow(key: string, now = Date.now()): boolean {
    let window = this.#windows.get(key);
    if (!window || window.resetAt <= now) {
      if (!window && this.#windows.size >= this.maxKeys) this.#makeRoom(now);
      window = { count: 0, resetAt: now + this.windowMs };
      // Re-insert so the map stays ordered by when each window started.
      this.#windows.delete(key);
      this.#windows.set(key, window);
    }
    window.count += 1;
    return window.count <= this.max;
  }

  #makeRoom(now: number): void {
    for (const [key, window] of this.#windows) {
      if (window.resetAt <= now) this.#windows.delete(key);
    }
    // Still full of live windows: drop the oldest.
    while (this.#windows.size >= this.maxKeys) {
      const oldest = this.#windows.keys().next();
      if (oldest.done) break;
      this.#windows.delete(oldest.value);
    }
  }
}
