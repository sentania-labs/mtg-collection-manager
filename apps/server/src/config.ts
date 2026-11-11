import { z } from 'zod';

/**
 * The complete list of environment variables the server reads. Everything else
 * is a setting an administrator changes at runtime (see identity/settings.ts).
 *
 * IMAGE_CACHE_DIR, the fifth variable in the plan, arrives with the card
 * catalog; nothing reads it yet.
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
});

export interface Config {
  readonly databaseUrl: string;
  /** Keys sessions and, later, encrypts stored secrets. Changing it signs everyone out. */
  readonly appSecret: string;
  readonly adminUsername: string | undefined;
  readonly adminPassword: string | undefined;
}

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
  };
}
