import { describe, expect, it } from 'vitest';
import { AttemptLimiter } from './attempt-limiter.js';

describe('AttemptLimiter', () => {
  it('allows up to the limit in a window, then refuses', () => {
    const limiter = new AttemptLimiter(3, 60_000);
    expect([1, 2, 3, 4, 5].map(() => limiter.allow('alice', 1_000))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('counts each key separately', () => {
    const limiter = new AttemptLimiter(1, 60_000);
    expect(limiter.allow('alice', 0)).toBe(true);
    expect(limiter.allow('alice', 0)).toBe(false);
    expect(limiter.allow('bob', 0)).toBe(true);
  });

  it('starts a new window once the old one has passed', () => {
    const limiter = new AttemptLimiter(1, 60_000);
    expect(limiter.allow('alice', 0)).toBe(true);
    expect(limiter.allow('alice', 59_999)).toBe(false);
    expect(limiter.allow('alice', 60_000)).toBe(true);
    expect(limiter.allow('alice', 60_001)).toBe(false);
  });

  it('does not extend the window when refused attempts keep coming', () => {
    const limiter = new AttemptLimiter(1, 60_000);
    limiter.allow('alice', 0);
    for (let at = 1_000; at < 60_000; at += 1_000) limiter.allow('alice', at);
    expect(limiter.allow('alice', 60_000)).toBe(true);
  });

  it('never tracks more keys than its bound, dropping expired then oldest', () => {
    const limiter = new AttemptLimiter(1, 60_000, 3);
    limiter.allow('a', 0);
    limiter.allow('b', 10);
    limiter.allow('c', 20);
    // Full, nothing expired: the oldest window (a) is dropped to admit d.
    expect(limiter.allow('d', 30)).toBe(true);
    expect(limiter.allow('b', 40)).toBe(false);
    expect(limiter.allow('c', 40)).toBe(false);
    expect(limiter.allow('d', 40)).toBe(false);
    // a was forgotten, so it gets a fresh window (and pushes out b).
    expect(limiter.allow('a', 50)).toBe(true);
    expect(limiter.allow('c', 60)).toBe(false);
  });
});
