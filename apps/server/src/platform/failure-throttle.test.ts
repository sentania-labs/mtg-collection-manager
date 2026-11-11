import { describe, expect, it } from 'vitest';
import { FailureThrottle, SignInThrottle } from './failure-throttle.js';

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
});

describe('SignInThrottle', () => {
  const limits = { perUsername: 2, perAddress: 4 };

  it('delays an address only for the username it keeps failing against', () => {
    const throttle = new SignInThrottle(limits);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('203.0.113.7', 'admin', 0);
    expect(throttle.retryAfterMs('203.0.113.7', 'admin', 0)).toBeGreaterThan(0);
    expect(throttle.retryAfterMs('203.0.113.7', 'someone', 0)).toBe(0);
  });

  it('never blocks a username for a client who did not fail against it', () => {
    const throttle = new SignInThrottle(limits);
    for (let n = 0; n < 50; n += 1) throttle.recordFailure('203.0.113.7', 'admin', 0);
    expect(throttle.retryAfterMs('198.51.100.1', 'admin', 0)).toBe(0);
  });

  it('delays an address that fails against many usernames', () => {
    const throttle = new SignInThrottle(limits);
    for (const name of ['a', 'b', 'c', 'd', 'e']) throttle.recordFailure('203.0.113.7', name, 0);
    expect(throttle.retryAfterMs('203.0.113.7', 'f', 0)).toBeGreaterThan(0);
    expect(throttle.retryAfterMs('203.0.113.8', 'f', 0)).toBe(0);
  });

  it('clears the pair on success but not the address count', () => {
    const throttle = new SignInThrottle(limits);
    for (let n = 0; n < 3; n += 1) throttle.recordFailure('203.0.113.7', 'admin', 0);
    throttle.recordSuccess('203.0.113.7', 'admin');
    expect(throttle.retryAfterMs('203.0.113.7', 'admin', 0)).toBe(0);

    // The failures still count towards the address: two more reach its limit.
    throttle.recordFailure('203.0.113.7', 'other', 0);
    throttle.recordFailure('203.0.113.7', 'other', 0);
    expect(throttle.retryAfterMs('203.0.113.7', 'admin', 0)).toBeGreaterThan(0);
  });
});
