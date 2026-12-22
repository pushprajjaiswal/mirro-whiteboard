import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../../db.js';
import { checkPassword, hashPassword, requireAuth, signToken } from '../../auth.js';
import { HttpError, parse } from '../util.js';
import { rateLimit } from '../rateLimit.js';

export const authRouter = Router();

// Blunts credential stuffing and signup spam: 20 attempts per IP per 15 minutes.
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, message: 'too many attempts, try again later' });

export async function createUser(email: string, name: string, password: string, isBot = false) {
  const u = await one<{ id: string; email: string; name: string }>(
    'INSERT INTO users (email, name, password_hash, is_bot) VALUES ($1, $2, $3, $4) RETURNING id, email, name',
    [email.toLowerCase(), name, await hashPassword(password), isBot]);
  // Everyone gets a personal workspace on signup.
  const ws = await one<{ id: string }>('INSERT INTO workspaces (name, owner_id) VALUES ($1, $2) RETURNING id',
    [`${name}'s workspace`, u!.id]);
  await query('INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1, $2, $3)', [ws!.id, u!.id, 'owner']);
  return { user: u!, workspaceId: ws!.id };
}

authRouter.post('/register', authLimiter, async (req, res) => {
  const b = parse(z.object({
    email: z.string().email(), name: z.string().min(1).max(60), password: z.string().min(6).max(200),
  }), req.body);
  const exists = await one('SELECT 1 FROM users WHERE email = $1', [b.email.toLowerCase()]);
  if (exists) throw new HttpError(409, 'email already registered');
  const { user } = await createUser(b.email, b.name, b.password);
  res.status(201).json({ token: signToken(user.id), user });
});

authRouter.post('/login', authLimiter, async (req, res) => {
  const b = parse(z.object({ email: z.string(), password: z.string() }), req.body);
  const u = await one<{ id: string; email: string; name: string; password_hash: string }>(
    'SELECT id, email, name, password_hash FROM users WHERE email = $1 AND NOT is_bot', [b.email.toLowerCase()]);
  if (!u || !(await checkPassword(b.password, u.password_hash))) throw new HttpError(401, 'invalid email or password');
  res.json({ token: signToken(u.id), user: { id: u.id, email: u.email, name: u.name } });
});

authRouter.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));
