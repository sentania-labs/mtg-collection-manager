import { randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

/**
 * Argon2id with the OWASP-recommended minimum: 19 MiB of memory, two passes,
 * one lane. The parameters are stored in each hash, so they can be raised
 * later without invalidating existing passwords.
 */
const ARGON2ID = 2; // Algorithm.Argon2id; the library exports it as a const enum
const HASH_OPTIONS = {
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/**
 * Each hash or verification holds 19 MiB and a CPU core for tens of
 * milliseconds, and sign-in is open to anyone. Running at most a few at once
 * bounds what a flood of sign-in attempts can cost; the rest wait their turn.
 */
const MAX_CONCURRENT = 4;
let running = 0;
const waiting: (() => void)[] = [];

async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else {
    running += 1;
  }
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    // Hand the slot straight to the next waiter, or release it.
    if (next) next();
    else running -= 1;
  }
}

export function hashPassword(password: string): Promise<string> {
  return limited(() => hash(password, HASH_OPTIONS));
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await limited(() => verify(passwordHash, password));
  } catch {
    // A stored hash that cannot be parsed is treated as a failed sign-in.
    return false;
  }
}

let decoyHash: Promise<string> | undefined;

/**
 * Spends the same time as a real verification when the username does not
 * exist, so response time does not reveal which usernames are real.
 */
export async function verifyAgainstDecoy(password: string): Promise<false> {
  decoyHash ??= hashPassword(randomBytes(24).toString('base64url'));
  await verifyPassword(await decoyHash, password);
  return false;
}
