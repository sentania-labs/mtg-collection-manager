/** An error with a deliberate HTTP status and a stable machine-readable code. */
export class AppError extends Error {
  override readonly name = 'AppError';

  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly headers?: Record<string, string>,
  ) {
    super(message);
  }
}

export const unauthenticated = () => new AppError(401, 'unauthenticated', 'Sign in to continue.');

export const forbidden = (message = 'You are not allowed to do that.') =>
  new AppError(403, 'forbidden', message);

/**
 * Also the answer for something that exists but belongs to another account:
 * the caller learns nothing about what other accounts hold.
 */
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found.`);

export const conflict = (message: string) => new AppError(409, 'conflict', message);

export const tooManyAttempts = (retryAfterMs: number) =>
  new AppError(429, 'rate_limited', 'Too many attempts. Try again shortly.', undefined, {
    'retry-after': String(Math.max(1, Math.ceil(retryAfterMs / 1000))),
  });

export const invalid = (message: string) => new AppError(400, 'invalid_request', message);
