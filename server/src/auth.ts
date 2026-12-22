import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { Request, Response, NextFunction } from 'express';
import { config } from './config.js';
import { one } from './db.js';

export interface AuthUser { id: string; email: string; name: string }

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user?: AuthUser } }
}

export function signToken(userId: string, expiresIn: jwt.SignOptions['expiresIn'] = '30d') {
  return jwt.sign({ sub: userId }, config.jwtSecret, { expiresIn });
}

export async function userFromToken(token: string | undefined | null): Promise<AuthUser | null> {
  if (!token) return null;
  try {
    const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    if (!payload.sub) return null;
    const u = await one<AuthUser>('SELECT id, email, name FROM users WHERE id = $1', [payload.sub]);
    return u ?? null;
  } catch {
    return null;
  }
}

export function bearer(req: Request): string | null {
  const h = req.headers.authorization;
  if (h?.startsWith('Bearer ')) return h.slice(7).trim();
  return null;
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const user = await userFromToken(bearer(req));
  if (!user) return res.status(401).json({ error: 'unauthorized' });
  req.user = user;
  next();
}

export const hashPassword = (pw: string) => bcrypt.hash(pw, 10);
export const checkPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);
