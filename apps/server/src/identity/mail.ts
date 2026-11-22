import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { sql } from 'kysely';
import { z } from 'zod';
import type { ActorScope, RuntimeDb } from '../db/runtime.js';

export const mailConfigSchema = z.object({
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535),
  security: z.enum(['tls', 'starttls', 'none']),
  username: z.string().max(254),
  password: z.string().max(1024).optional(),
  from: z.email().max(254),
  baseUrl: z.url().refine((value) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return false;
    }
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === '/'
    );
  }, 'Enter the public Arcana origin without credentials, a path, or a query.'),
});
export type MailConfig = z.infer<typeof mailConfigSchema>;
export type Stored = Omit<MailConfig, 'password'> & {
  passwordEncrypted: string | null;
  tested: boolean;
};
const keyFor = (key: Buffer) =>
  createHash('sha256').update('arcana/smtp-password').update(key).digest();
function encrypt(key: Buffer, password: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(key), iv);
  const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
}
function decrypt(key: Buffer, value: string): string {
  const data = Buffer.from(value, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', keyFor(key), data.subarray(0, 12));
  cipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8');
}
export async function readMail(db: RuntimeDb): Promise<Stored | null> {
  const row = await db.global
    .selectFrom('app_setting')
    .select('value')
    .where('key', '=', 'mail.smtp')
    .executeTakeFirst();
  return (row?.value as Stored | undefined) ?? null;
}
export async function readMailInScope(scope: ActorScope): Promise<Stored | null> {
  const row = await scope.trx
    .selectFrom('app_setting')
    .select('value')
    .where('key', '=', 'mail.smtp')
    .executeTakeFirst();
  return (row?.value as Stored | undefined) ?? null;
}
export async function lockMailSettings(scope: ActorScope): Promise<void> {
  await sql`SELECT pg_advisory_xact_lock(hashtext('arcana.mail-settings'))`.execute(scope.trx);
}
export async function saveMail(
  scope: ActorScope,
  key: Buffer,
  input: MailConfig,
  previous: Stored | null,
): Promise<void> {
  const { password, ...rest } = input;
  const value: Stored = {
    ...rest,
    passwordEncrypted:
      password === undefined
        ? (previous?.passwordEncrypted ?? null)
        : password
          ? encrypt(key, password)
          : null,
    tested: false,
  };
  await scope.trx
    .insertInto('app_setting')
    .values({ key: 'mail.smtp', value: JSON.stringify(value), updated_by: scope.actor.userId })
    .onConflict((oc) =>
      oc.column('key').doUpdateSet({
        value: JSON.stringify(value),
        updated_by: scope.actor.userId,
        updated_at: sql<Date>`now()`,
      }),
    )
    .execute();
}
export async function markMailTested(scope: ActorScope, expected: Stored): Promise<boolean> {
  const updated = await scope.trx
    .updateTable('app_setting')
    .set({
      value: JSON.stringify({ ...expected, tested: true }),
      updated_by: scope.actor.userId,
      updated_at: sql<Date>`now()`,
    })
    .where('key', '=', 'mail.smtp')
    .where('value', '=', JSON.stringify(expected))
    .executeTakeFirst();
  return updated.numUpdatedRows > 0n;
}
export async function sendMail(
  config: Stored,
  key: Buffer,
  to: string,
  subject: string,
  message: string,
): Promise<void> {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.security === 'tls',
    requireTLS: config.security === 'starttls',
    ignoreTLS: config.security === 'none',
    ...(config.username
      ? {
          auth: {
            user: config.username,
            pass: config.passwordEncrypted ? decrypt(key, config.passwordEncrypted) : '',
          },
        }
      : {}),
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 10000,
  });
  try {
    await transport.sendMail({ from: config.from, to, subject, text: message });
  } finally {
    transport.close();
  }
}
export function publicMail(config: Stored | null) {
  if (!config) return null;
  const { passwordEncrypted, ...safe } = config;
  return { ...safe, passwordSet: Boolean(passwordEncrypted) };
}
