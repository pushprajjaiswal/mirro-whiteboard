import type { Request } from 'express';
import { z } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export function parse<T extends z.ZodType>(schema: T, data: unknown): z.infer<T> {
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export const roleOf = (req: Request) => (req as any).role as import('../permissions.js').Role;
export const uuidRe = /^[0-9a-f-]{36}$/i;
// Bounded to 18 digits so it never overflows Postgres bigint (max ~9.2e18) before the DB sees it.
export const digitsRe = /^[0-9]{1,18}$/;

/**
 * A NUL byte (\u0000) can't be stored in a Postgres text/varchar column or in jsonb
 * (it isn't valid in a C string, which both are built on): it fails at the database
 * with an unhandled error, surfacing as a 500 instead of a clean validation error.
 * Reject it here, at the boundary, instead of letting the DB raise it everywhere.
 * Use `noNul` to layer onto a schema that already chains `.trim()`/`.min()`/etc.;
 * `safeText(max)` is the plain `z.string().max(max)` case.
 */
export const noNul = [(s: string) => !s.includes('\u0000'), 'must not contain a null character'] as const;
export const safeText = (max: number) => z.string().max(max).refine(...noNul);
