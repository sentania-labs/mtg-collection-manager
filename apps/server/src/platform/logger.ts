import { pino, type Logger, type LoggerOptions } from 'pino';

export type { Logger };

/**
 * One JSON object per line on stdout. Credentials are redacted in case a
 * request or response object is ever logged whole.
 */
export const loggerOptions: LoggerOptions = {
  level: 'info',
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      'res.headers["set-cookie"]',
      '*.password',
      '*.currentPassword',
      '*.newPassword',
    ],
    censor: '[redacted]',
  },
};

export function createLogger(overrides: LoggerOptions = {}): Logger {
  return pino({ ...loggerOptions, ...overrides });
}
