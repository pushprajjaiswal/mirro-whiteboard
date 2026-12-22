import { Router } from 'express';
import { randomBytes } from 'node:crypto';
import { one, query } from '../../db.js';
import { signToken } from '../../auth.js';
import { createUser } from './auth.js';
import { rateLimit } from '../rateLimit.js';

/** Test hooks for automated grading. Mounted only when EVAL_HOOKS=1. */
export const evalRouter = Router();

// This endpoint is unauthenticated by design (graders need it), so it needs its own
// cap: each call creates 4 users, a workspace and a board. 20/hour per IP is plenty
// for a grading run and keeps it from being a free user-creation spigot.
const evalLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 20, message: 'too many eval sessions, try again later' });

evalRouter.post('/session', evalLimiter, async (req, res) => {
  const tag = randomBytes(5).toString('hex');
  const pw = randomBytes(12).toString('hex');
  const roles = ['owner', 'editor', 'commenter', 'viewer'] as const;
  const users: Record<string, { id: string }> = {};
  for (const role of roles) {
    users[role] = (await createUser(`eval-${tag}-${role}@eval.mirro`, `Eval ${role[0].toUpperCase()}${role.slice(1)} ${tag.slice(0, 4)}`, pw)).user;
  }
  const ws = await one<{ id: string }>('INSERT INTO workspaces (name, owner_id) VALUES ($1, $2) RETURNING id', [`Eval ${tag}`, users.owner.id]);
  await query('INSERT INTO workspace_members VALUES ($1, $2, $3)', [ws!.id, users.owner.id, 'owner']);
  const board = await one<{ id: string }>('INSERT INTO boards (workspace_id, title, created_by) VALUES ($1, $2, $3) RETURNING id',
    [ws!.id, `Eval board ${tag}`, users.owner.id]);
  for (const role of roles) await query('INSERT INTO board_members VALUES ($1, $2, $3)', [board!.id, users[role].id, role]);
  res.status(201).json({
    board_id: board!.id,
    owner_token: signToken(users.owner.id, '14d'),
    editor_token: signToken(users.editor.id, '14d'),
    commenter_token: signToken(users.commenter.id, '14d'),
    viewer_token: signToken(users.viewer.id, '14d'),
  });
});
