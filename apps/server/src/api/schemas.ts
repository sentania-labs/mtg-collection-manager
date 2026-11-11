import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  USER_ROLES,
  USERNAME_MAX_LENGTH,
  checkPassword,
  normalizeUsername,
} from '@arcana/domain';
import { z } from 'zod';

/** Every error response has this shape. `code` is stable; `message` is for people. */
export const errorResponse = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export const errors = {
  400: errorResponse,
  401: errorResponse,
  403: errorResponse,
  404: errorResponse,
  409: errorResponse,
  429: errorResponse,
} as const;

export const roleSchema = z.enum(USER_ROLES);

/** A new username, normalised to its stored form by the domain rule. */
export const newUsernameSchema = z
  .string()
  .max(USERNAME_MAX_LENGTH + 16)
  .transform((value, ctx) => {
    const result = normalizeUsername(value);
    if (result.ok) return result.value;
    ctx.addIssue({ code: 'custom', message: result.reason });
    return z.NEVER;
  });

/** A new password, checked by the domain rule. */
export const newPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH)
  .max(PASSWORD_MAX_LENGTH * 4)
  .refine((value) => checkPassword(value).ok, {
    error: `Password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`,
  });

export const userSchema = z.object({
  id: z.uuid(),
  username: z.string(),
  role: roleSchema,
  disabled: z.boolean(),
  createdAt: z.date(),
  updatedAt: z.date(),
});

export const sessionSchema = z.object({
  id: z.uuid(),
  createdAt: z.date(),
  expiresAt: z.date(),
  userAgent: z.string().nullable(),
  current: z.boolean(),
});

export const idParams = z.object({ id: z.uuid() });
