import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

/**
 * The complete list of environment variables the server reads. Everything else
 * is a setting an administrator changes at runtime (see identity/settings.ts).
 *
 * IMAGE_CACHE_DIR is where cached card images are kept. The image sets it to
 * the path the deployments mount a volume at; run from source, it falls back
 * to a directory under the system's temporary directory.
 */
const optional = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value === '' ? undefined : value));

const envSchema = z.object({
  DATABASE_URL: z
    .string({ error: 'is required' })
    .regex(/^postgres(ql)?:\/\//, 'must be a postgres:// connection URL'),
  APP_SECRET: z.string({ error: 'is required' }).min(32, 'must be at least 32 characters'),
  ADMIN_USERNAME: optional,
  ADMIN_PASSWORD: optional,
  TRUSTED_PROXY_HOPS: z
    .string()
    .regex(/^(\d|10)?$/, 'must be a whole number from 0 to 10')
    .optional()
    .transform((value) => (value === undefined || value === '' ? undefined : Number(value))),
  IMAGE_CACHE_DIR: optional.refine((value) => value === undefined || isAbsolute(value), {
    error: 'must be an absolute path',
  }),
});

export interface Config {
  readonly databaseUrl: string;
  /** Keys sessions and encrypts the stored SMTP password. Changing it signs everyone out and requires SMTP credentials to be re-entered. */
  readonly appSecret: string;
  readonly adminUsername: string | undefined;
  readonly adminPassword: string | undefined;
  /**
   * How many reverse proxies sit in front, as the starting value of the
   * network.trusted_proxy_hops setting. A value an administrator has stored wins.
   */
  readonly trustedProxyHops: number | undefined;
  /** Where cached card images are kept. */
  readonly imageCacheDir: string;
}

/** Where images are cached when IMAGE_CACHE_DIR is not set. */
export const DEFAULT_IMAGE_CACHE_DIR = join(tmpdir(), 'arcana-image-cache');

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/** Reads configuration from the environment. Error messages name variables, never values. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`);
    throw new ConfigError(`Invalid configuration: ${problems.join('; ')}`);
  }
  return {
    databaseUrl: parsed.data.DATABASE_URL,
    appSecret: parsed.data.APP_SECRET,
    adminUsername: parsed.data.ADMIN_USERNAME,
    adminPassword: parsed.data.ADMIN_PASSWORD,
    trustedProxyHops: parsed.data.TRUSTED_PROXY_HOPS,
    imageCacheDir: parsed.data.IMAGE_CACHE_DIR ?? DEFAULT_IMAGE_CACHE_DIR,
  };
}
