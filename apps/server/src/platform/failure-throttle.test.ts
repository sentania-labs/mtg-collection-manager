import { describe, expect, it } from 'vitest';
import { FailureThrottle, SHORT_MAX_DELAY_MS, SignInThrottle } from './failure-throttle.js';

const options = {
  freeFailures: 2,
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
  forgetAfterMs: 60_000,
};

describe('FailureThrottle', () => {
  it('lets a key fail freely a few times, then delays with a doubling delay up to a ceiling', () => {
    const throttle = new FailureThrottle(options);
    const delays: number[] = [];
    for (let n = 0; n < 7; n += 1) {
      throttle.recordFailure('g', 'k', 0);
      delays.push(throttle.retryAfterMs('g', 'k', 0));
    }
    expect(delays).toEqual([0, 0, 1_000, 2_000, 4_000, 8_000, 8_000]);
  });

  it('allows the key again once its delay has passed', () => {
    const throttle = new FailureThrottle(options);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('g', 'k', 0);
    expect(throttle.retryAfterMs('g', 'k', 999)).toBe(1);
    expect(throttle.retryAfterMs('g', 'k', 1_000)).toBe(0);
  });

  it('is not extended by attempts that were refused, only by recorded failures', () => {
    const throttle = new FailureThrottle(options);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('g', 'k', 0);
    for (let at = 100; at < 1_000; at += 100) throttle.retryAfterMs('g', 'k', at);
    expect(throttle.retryAfterMs('g', 'k', 1_000)).toBe(0);
  });

  it('forgets a key once it has been quiet long enough, so its next failures start from zero', () => {
    const throttle = new FailureThrottle(options);
    for (let n = 0; n < 5; n += 1) throttle.recordFailure('g', 'k', 0);
    const quietAt = 4_000 + 60_000;
    throttle.recordFailure('g', 'k', quietAt);
    expect(throttle.retryAfterMs('g', 'k', quietAt)).toBe(0);
  });

  it('keeps groups and keys apart, and clear forgets one key', () => {
    const throttle = new FailureThrottle(options);
    for (let n = 0; n < 3; n += 1) {
      throttle.recordFailure('a', 'k', 0);
      throttle.recordFailure('a', 'other', 0);
    }
    expect(throttle.retryAfterMs('b', 'k', 0)).toBe(0);
    throttle.clear('a', 'k');
    expect(throttle.retryAfterMs('a', 'k', 0)).toBe(0);
    expect(throttle.retryAfterMs('a', 'other', 0)).toBe(1_000);
  });

  it('never drops a live entry to make room: keys past the cap share one entry', () => {
    const throttle = new FailureThrottle({ ...options, freeFailures: 1, maxKeysPerGroup: 2 });
    for (const key of ['a', 'b']) {
      throttle.recordFailure('g', key, 0);
      throttle.recordFailure('g', key, 0);
    }
    expect(throttle.retryAfterMs('g', 'a', 0)).toBe(1_000);
    expect(throttle.retryAfterMs('g', 'b', 0)).toBe(1_000);

    // c and d are new and the group is full: together they fill one shared entry.
    throttle.recordFailure('g', 'c', 0);
    expect(throttle.retryAfterMs('g', 'd', 0)).toBe(0);
    throttle.recordFailure('g', 'd', 0);
    expect(throttle.retryAfterMs('g', 'c', 0)).toBe(1_000);
    expect(throttle.retryAfterMs('g', 'e', 0)).toBe(1_000);

    // a and b were never displaced.
    expect(throttle.retryAfterMs('g', 'a', 0)).toBe(1_000);
    expect(throttle.retryAfterMs('g', 'b', 0)).toBe(1_000);
  });

  it('reuses room in a full group once its entries have expired', () => {
    const throttle = new FailureThrottle({ ...options, forgetAfterMs: 10_000, maxKeysPerGroup: 1 });
    throttle.recordFailure('g', 'a', 0);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('g', 'new', 20_000);
    expect(throttle.retryAfterMs('g', 'new', 20_000)).toBe(1_000);
    expect(throttle.retryAfterMs('g', 'other', 20_000)).toBe(0);
  });

  it('takes back one failure, ending a delay that depended on it', () => {
    const throttle = new FailureThrottle(options);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('g', 'k', 0);
    expect(throttle.retryAfterMs('g', 'k', 0)).toBe(1_000);
    throttle.release('g', 'k', 0);
    expect(throttle.retryAfterMs('g', 'k', 0)).toBe(0);
    throttle.recordFailure('g', 'k', 0);
    expect(throttle.retryAfterMs('g', 'k', 0)).toBe(1_000);
  });

  it('takes back the delay a released failure set, even above the free level', () => {
    const throttle = new FailureThrottle(options);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('g', 'k', 0);
    throttle.recordFailure('g', 'k', 1_000);
    throttle.recordFailure('g', 'k', 3_000);
    // The fifth failure set a 4 s delay; giving it back leaves the 2 s one, which ended at 3 s.
    expect(throttle.retryAfterMs('g', 'k', 3_000)).toBe(4_000);
    throttle.release('g', 'k', 3_000);
    expect(throttle.retryAfterMs('g', 'k', 3_000)).toBe(0);
  });

  it('releases and clears through the shared slot once a group is full', () => {
    const throttle = new FailureThrottle({ ...options, freeFailures: 1, maxKeysPerGroup: 1 });
    throttle.recordFailure('g', 'a', 0);
    throttle.recordFailure('g', 'b', 0);
    throttle.recordFailure('g', 'c', 0);
    expect(throttle.retryAfterMs('g', 'd', 0)).toBe(1_000);

    throttle.release('g', 'd', 0);
    expect(throttle.retryAfterMs('g', 'd', 0)).toBe(0);
    throttle.recordFailure('g', 'e', 0);
    throttle.clear('g', 'f', 0);
    expect(throttle.retryAfterMs('g', 'e', 0)).toBe(0);
  });

  it('never drops a live group to make room: groups past the cap share one', () => {
    const throttle = new FailureThrottle({ ...options, freeFailures: 1, maxGroups: 3 });
    for (const group of ['g1', 'g2']) {
      throttle.recordFailure(group, '', 0);
      throttle.recordFailure(group, '', 0);
    }
    throttle.recordFailure('g3', '', 0);
    expect(throttle.retryAfterMs('g4', '', 0)).toBe(0);
    throttle.recordFailure('g4', '', 0);
    expect(throttle.retryAfterMs('g5', '', 0)).toBe(1_000);

    expect(throttle.retryAfterMs('g1', '', 0)).toBe(1_000);
    expect(throttle.retryAfterMs('g2', '', 0)).toBe(1_000);
  });

  it('holds the shared key slot to its short ceiling while tracked keys keep the long one', () => {
    const throttle = new FailureThrottle({
      ...options,
      freeFailures: 1,
      maxDelayMs: 900_000,
      maxKeysPerGroup: 1,
      sharedMaxDelayMs: 5_000,
    });
    const delays = (key: string, failures: number) => {
      let now = 0;
      let longest = 0;
      for (let n = 0; n < failures; n += 1) {
        const wait = throttle.retryAfterMs('g', key, now);
        now += wait;
        longest = Math.max(longest, wait);
        throttle.recordFailure('g', key, now);
      }
      return longest;
    };
    // 'a' takes the only key; everything else shares the other slot.
    expect(delays('a', 12)).toBeGreaterThan(5_000);
    expect(delays('b', 12)).toBe(5_000);
  });
});

describe('SignInThrottle', () => {
  const limits = { perUsername: 2, perAddress: 4 };
  const fail = (throttle: SignInThrottle, address: string, username: string, count: number) => {
    for (let n = 0; n < count; n += 1) throttle.attempt(address, username, 0);
  };

  it('delays an address only for the username it keeps failing against', () => {
    const throttle = new SignInThrottle(limits, () => true);
    fail(throttle, '203.0.113.7', 'admin', 3);
    expect(throttle.attempt('203.0.113.7', 'admin', 0)).toBeGreaterThan(0);
    expect(throttle.attempt('203.0.113.7', 'someone', 0)).toBe(0);
  });

  it('never blocks a username for a client who did not fail against it', () => {
    const throttle = new SignInThrottle(limits, () => true);
    fail(throttle, '203.0.113.7', 'admin', 50);
    expect(throttle.attempt('198.51.100.1', 'admin', 0)).toBe(0);
  });

  it('delays an address that fails against many usernames', () => {
    const throttle = new SignInThrottle(limits, () => true);
    for (const name of ['a', 'b', 'c', 'd', 'e']) throttle.attempt('203.0.113.7', name, 0);
    expect(throttle.attempt('203.0.113.7', 'f', 0)).toBeGreaterThan(0);
    expect(throttle.attempt('203.0.113.8', 'f', 0)).toBe(0);
  });

  it('counts an attempt as soon as it is allowed, so a burst before any answer is limited', () => {
    const throttle = new SignInThrottle(limits, () => true);
    const allowed = Array.from({ length: 50 }, () => throttle.attempt('203.0.113.7', 'admin', 0));
    expect(allowed.filter((wait) => wait === 0)).toHaveLength(limits.perUsername + 1);
  });

  it('gives a successful attempt back to the address count', () => {
    const throttle = new SignInThrottle({ perUsername: 100, perAddress: 2 }, () => true);
    for (let n = 0; n < 10; n += 1) {
      expect(throttle.attempt('203.0.113.7', 'mine', 0)).toBe(0);
      throttle.succeeded('203.0.113.7', 'mine', 0);
    }
  });

  it('clears the address and username pair on success', () => {
    const throttle = new SignInThrottle({ perUsername: 2, perAddress: 100 }, () => true);
    throttle.attempt('203.0.113.7', 'admin', 0);
    throttle.attempt('203.0.113.7', 'admin', 0);
    // The third is let through and would start a delay for the fourth.
    expect(throttle.attempt('203.0.113.7', 'admin', 0)).toBe(0);
    throttle.succeeded('203.0.113.7', 'admin', 0);
    expect(throttle.attempt('203.0.113.7', 'admin', 0)).toBe(0);
  });

  it('does not let successes reset the address count between guesses', () => {
    const throttle = new SignInThrottle({ perUsername: 100, perAddress: 2 }, () => true);
    for (let round = 0; round < 3; round += 1) {
      // One guess at someone else's account, one correct sign-in to one's own.
      throttle.attempt('203.0.113.7', 'victim', 0);
      if (throttle.attempt('203.0.113.7', 'mine', 0) === 0) {
        throttle.succeeded('203.0.113.7', 'mine', 0);
      }
    }
    expect(throttle.attempt('203.0.113.7', 'victim', 0)).toBeGreaterThan(0);
  });

  /** Fails from one address against a new username each time, waiting out every delay. */
  const longestAddressDelay = (throttle: SignInThrottle, failures: number) => {
    let now = 0;
    let longest = 0;
    for (let n = 0; n < failures; n += 1) {
      const wait = throttle.attempt('203.0.113.7', `user-${n}`, now);
      longest = Math.max(longest, wait);
      now += wait;
      if (wait > 0) expect(throttle.attempt('203.0.113.7', `user-${n}`, now)).toBe(0);
    }
    return longest;
  };

  it('never holds an address out for long while no proxy is trusted', () => {
    const throttle = new SignInThrottle({ perUsername: 1_000, perAddress: 2 }, () => false);
    expect(longestAddressDelay(throttle, 60)).toBe(SHORT_MAX_DELAY_MS);
  });

  it('lets the address delay grow to its full ceiling once a proxy is trusted', () => {
    const throttle = new SignInThrottle({ perUsername: 1_000, perAddress: 2 }, () => true);
    expect(longestAddressDelay(throttle, 60)).toBeGreaterThan(SHORT_MAX_DELAY_MS);
  });

  it('keeps the longer ceiling on one username from one address, trusted or not', () => {
    const throttle = new SignInThrottle({ perUsername: 1, perAddress: 1_000 }, () => false);
    let now = 0;
    let longest = 0;
    for (let n = 0; n < 40; n += 1) {
      const wait = throttle.attempt('203.0.113.7', 'admin', now);
      longest = Math.max(longest, wait);
      now += wait;
    }
    expect(longest).toBeGreaterThan(SHORT_MAX_DELAY_MS);
  });

  it('gives back the delay of a successful attempt, even far above the free level', () => {
    const throttle = new SignInThrottle({ perUsername: 1_000, perAddress: 2 }, () => true);
    const address = '203.0.113.7';
    expect(throttle.attempt(address, 'u', 0)).toBe(0);
    expect(throttle.attempt(address, 'u', 0)).toBe(0);
    expect(throttle.attempt(address, 'u', 0)).toBe(0); // third failure: 1 s
    expect(throttle.attempt(address, 'u', 1_000)).toBe(0); // fourth: 2 s, until 3 s
    expect(throttle.attempt(address, 'u', 3_000)).toBe(0); // fifth: 4 s, until 7 s
    throttle.succeeded(address, 'u', 3_000);
    expect(throttle.attempt(address, 'u', 3_000)).toBe(0);
  });

  describe('with more addresses than it will track', () => {
    const bound = 5;
    const crowded = (limits = { perUsername: 2, perAddress: 3 }) => {
      const throttle = new SignInThrottle(limits, () => true, bound);
      // Fills the individually tracked addresses; the rest are untracked.
      for (let n = 0; n < bound * 2; n += 1) throttle.attempt(`198.51.100.${n}`, 'admin', 0);
      return throttle;
    };

    it('never tracks more addresses than the bound', () => {
      const throttle = crowded();
      for (let n = 0; n < 500; n += 1) throttle.attempt(`203.0.113.${n % 250}x${n}`, 'admin', 0);
      expect(throttle.trackedAddresses).toBeLessThanOrEqual(bound);
    });

    it('never delays another untracked address for long, however many fail against one username', () => {
      const throttle = crowded();
      let now = 0;
      let longest = 0;
      for (let n = 0; n < 400; n += 1) {
        const wait = throttle.attempt(`203.0.113.${n}`, 'admin', now);
        longest = Math.max(longest, wait);
        now += wait;
      }
      expect(longest).toBeGreaterThan(0);
      expect(longest).toBeLessThanOrEqual(SHORT_MAX_DELAY_MS);
      expect(throttle.attempt('192.0.2.1', 'admin', now)).toBeLessThanOrEqual(SHORT_MAX_DELAY_MS);
    });

    it('leaves an individually tracked address alone', () => {
      const throttle = crowded();
      for (let n = 0; n < 50; n += 1) throttle.attempt(`203.0.113.${n}`, 'admin', 0);
      expect(throttle.attempt('198.51.100.0', 'admin', 0)).toBe(0);
      expect(throttle.attempt('198.51.100.0', 'someone', 0)).toBe(0);
    });
  });
});
