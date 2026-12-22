import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../../db.js';
import { HttpError, noNul, parse, uuidRe } from '../util.js';
import { atLeast, type Role } from '../../permissions.js';

export const workspacesRouter = Router();

async function wsRole(userId: string, wsId: string): Promise<Role | null> {
  if (!uuidRe.test(wsId)) return null;
  const r = await one<{ role: Role }>('SELECT role FROM workspace_members WHERE workspace_id = $1 AND user_id = $2', [wsId, userId]);
  return r?.role ?? null;
}

workspacesRouter.get('/', async (req, res) => {
  const r = await query(
    `SELECT w.id, w.name, wm.role, w.created_at FROM workspaces w
       JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.user_id = $1 ORDER BY w.created_at`, [req.user!.id]);
  res.json({ workspaces: r.rows });
});

workspacesRouter.post('/', async (req, res) => {
  const b = parse(z.object({ name: z.string().min(1).max(80).refine(...noNul) }), req.body);
  const w = await one('INSERT INTO workspaces (name, owner_id) VALUES ($1, $2) RETURNING id, name', [b.name, req.user!.id]);
  await query('INSERT INTO workspace_members VALUES ($1, $2, $3)', [w.id, req.user!.id, 'owner']);
  res.status(201).json({ workspace: { ...w, role: 'owner' } });
});

workspacesRouter.get('/:wsId/members', async (req, res) => {
  if (!(await wsRole(req.user!.id, req.params.wsId))) throw new HttpError(404, 'workspace not found');
  const r = await query(
    `SELECT u.id, u.name, u.email, wm.role FROM workspace_members wm JOIN users u ON u.id = wm.user_id
      WHERE wm.workspace_id = $1 ORDER BY u.name`, [req.params.wsId]);
  res.json({ members: r.rows });
});

workspacesRouter.post('/:wsId/members', async (req, res) => {
  const role = await wsRole(req.user!.id, req.params.wsId);
  if (!role) throw new HttpError(404, 'workspace not found');
  if (!atLeast(role, 'owner')) throw new HttpError(403, 'only owners can invite');
  const b = parse(z.object({ email: z.string().email(), role: z.enum(['editor', 'commenter', 'viewer']) }), req.body);
  const u = await one<{ id: string }>('SELECT id FROM users WHERE email = $1', [b.email.toLowerCase()]);
  if (!u) throw new HttpError(404, 'no user with that email (ask them to sign up first)');
  await query(`INSERT INTO workspace_members VALUES ($1, $2, $3)
               ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [req.params.wsId, u.id, b.role]);
  res.status(201).json({ ok: true });
});

workspacesRouter.get('/:wsId/boards', async (req, res) => {
  const role = await wsRole(req.user!.id, req.params.wsId);
  if (!role) throw new HttpError(404, 'workspace not found');
  const r = await query(
    `SELECT id, title, created_at, updated_at FROM boards WHERE workspace_id = $1 ORDER BY updated_at DESC`, [req.params.wsId]);
  res.json({ boards: r.rows.map((b) => ({ ...b, role })) });
});

workspacesRouter.post('/:wsId/boards', async (req, res) => {
  const role = await wsRole(req.user!.id, req.params.wsId);
  if (!role) throw new HttpError(404, 'workspace not found');
  if (!atLeast(role, 'editor')) throw new HttpError(403, 'requires editor role');
  const b = parse(z.object({ title: z.string().min(1).max(120).refine(...noNul) }), req.body);
  const board = await one('INSERT INTO boards (workspace_id, title, created_by) VALUES ($1, $2, $3) RETURNING id, title',
    [req.params.wsId, b.title, req.user!.id]);
  await query('INSERT INTO board_members VALUES ($1, $2, $3)', [board.id, req.user!.id, 'owner']);
  res.status(201).json({ board: { ...board, role: 'owner' } });
});
