import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { one, query } from '../../db.js';
import { HttpError, noNul, parse, roleOf } from '../util.js';
import { maxRole, requireBoardRole, type Role } from '../../permissions.js';
import { dropUserConnections } from '../../docs/docManager.js';

export const boardsRouter = Router();
export const shareRouter = Router();

boardsRouter.get('/', async (req, res) => {
  // Every board the user can reach, through a board grant or a workspace grant.
  const r = await query(
    `SELECT b.id, b.title, b.workspace_id, w.name AS workspace_name, b.updated_at, bm.role AS board_role, wm.role AS ws_role
       FROM boards b JOIN workspaces w ON w.id = b.workspace_id
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = $1
      WHERE bm.user_id IS NOT NULL OR wm.user_id IS NOT NULL
      ORDER BY b.updated_at DESC`, [req.user!.id]);
  res.json({
    boards: r.rows.map(({ board_role, ws_role, ...b }) => ({ ...b, role: maxRole(board_role, ws_role) })),
  });
});

boardsRouter.get('/:boardId', requireBoardRole('viewer'), async (req, res) => {
  const b = await one(
    `SELECT b.id, b.title, b.workspace_id, w.name AS workspace_name, b.created_at, b.updated_at
       FROM boards b JOIN workspaces w ON w.id = b.workspace_id WHERE b.id = $1`, [req.params.boardId]);
  res.json({ board: { ...b, role: roleOf(req) } });
});

boardsRouter.patch('/:boardId', requireBoardRole('editor'), async (req, res) => {
  const b = parse(z.object({ title: z.string().min(1).max(120).refine(...noNul) }), req.body);
  await query('UPDATE boards SET title = $1, updated_at = now() WHERE id = $2', [b.title, req.params.boardId]);
  res.json({ ok: true });
});

boardsRouter.delete('/:boardId', requireBoardRole('owner'), async (req, res) => {
  await query('DELETE FROM boards WHERE id = $1', [req.params.boardId]);
  res.json({ ok: true });
});

// ---- members ----
boardsRouter.get('/:boardId/members', requireBoardRole('viewer'), async (req, res) => {
  const r = await query(
    `SELECT u.id, u.name, u.email, bm.role AS board_role, wm.role AS ws_role
       FROM users u
       JOIN boards b ON b.id = $1
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = u.id
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = u.id
      WHERE (bm.user_id IS NOT NULL OR wm.user_id IS NOT NULL) AND NOT u.is_bot
      ORDER BY u.name`, [req.params.boardId]);
  res.json({
    members: r.rows.map(({ board_role, ws_role, ...u }) => ({ ...u, role: maxRole(board_role, ws_role), board_role })),
  });
});

boardsRouter.post('/:boardId/members', requireBoardRole('owner'), async (req, res) => {
  const b = parse(z.object({ email: z.string().email(), role: z.enum(['owner', 'editor', 'commenter', 'viewer']) }), req.body);
  const u = await one<{ id: string }>('SELECT id FROM users WHERE email = $1', [b.email.toLowerCase()]);
  if (!u) throw new HttpError(404, 'no user with that email (ask them to sign up, or send a share link)');
  await query(`INSERT INTO board_members VALUES ($1, $2, $3)
               ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [req.params.boardId, u.id, b.role]);
  await query(`INSERT INTO notifications (user_id, board_id, kind, message) VALUES ($1, $2, 'invite', $3)`,
    [u.id, req.params.boardId, `${req.user!.name} gave you ${b.role} access to a board`]);
  res.status(201).json({ ok: true });
});

boardsRouter.patch('/:boardId/members/:userId', requireBoardRole('owner'), async (req, res) => {
  const b = parse(z.object({ role: z.enum(['owner', 'editor', 'commenter', 'viewer']) }), req.body);
  if (req.params.userId === req.user!.id && b.role !== 'owner') {
    const owners = await one<{ n: string }>(`SELECT count(*) AS n FROM board_members WHERE board_id = $1 AND role = 'owner'`, [req.params.boardId]);
    if (Number(owners?.n) <= 1) throw new HttpError(400, 'a board needs at least one owner');
  }
  await query(`INSERT INTO board_members VALUES ($1, $2, $3)
               ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [req.params.boardId, req.params.userId, b.role]);
  // Force their live socket to reconnect so the new role (or a workspace-level grant
  // that now outranks it) takes effect immediately instead of on its next natural reconnect.
  dropUserConnections(String(req.params.boardId), String(req.params.userId));
  res.json({ ok: true });
});

boardsRouter.delete('/:boardId/members/:userId', requireBoardRole('owner'), async (req, res) => {
  await query('DELETE FROM board_members WHERE board_id = $1 AND user_id = $2 AND role <> $3',
    [req.params.boardId, req.params.userId, 'owner']);
  // If they have no workspace-level grant either, the reconnect's role check 401s them out.
  dropUserConnections(String(req.params.boardId), String(req.params.userId));
  res.json({ ok: true });
});

// ---- share links ----
boardsRouter.get('/:boardId/share-links', requireBoardRole('owner'), async (req, res) => {
  const r = await query('SELECT token, role, created_at FROM share_links WHERE board_id = $1 AND NOT revoked ORDER BY created_at DESC',
    [req.params.boardId]);
  res.json({ links: r.rows });
});

boardsRouter.post('/:boardId/share-links', requireBoardRole('owner'), async (req, res) => {
  const b = parse(z.object({ role: z.enum(['editor', 'commenter', 'viewer']) }), req.body);
  const token = randomBytes(18).toString('base64url');
  await query('INSERT INTO share_links (token, board_id, role, created_by) VALUES ($1, $2, $3, $4)',
    [token, req.params.boardId, b.role, req.user!.id]);
  res.status(201).json({ token, role: b.role });
});

boardsRouter.delete('/:boardId/share-links/:token', requireBoardRole('owner'), async (req, res) => {
  await query('UPDATE share_links SET revoked = true WHERE token = $1 AND board_id = $2', [req.params.token, req.params.boardId]);
  res.json({ ok: true });
});

/**
 * Looking up a share link's info (title/role) must work before the visitor is signed
 * in -- that's the whole point of the "log in or sign up to join" screen. It's wired as
 * a plain app.get in app.ts rather than a shareRouter.get: a sub-router invoked directly
 * as a function (not mounted with app.use) sees the *unstripped* request path, so its
 * own '/:token' route never matches and every call falls through to the authenticated
 * mount below instead, 401ing everyone who isn't logged in yet.
 */
export async function getShareInfo(req: Request, res: Response) {
  const l = await one(`SELECT s.role, b.id AS board_id, b.title FROM share_links s JOIN boards b ON b.id = s.board_id
                        WHERE s.token = $1 AND NOT s.revoked`, [req.params.token]);
  if (!l) throw new HttpError(404, 'link is invalid or was revoked');
  res.json(l);
}

shareRouter.post('/:token/accept', async (req, res) => {
  const l = await one<{ role: Role; board_id: string }>(
    'SELECT role, board_id FROM share_links WHERE token = $1 AND NOT revoked', [req.params.token]);
  if (!l) throw new HttpError(404, 'link is invalid or was revoked');
  const cur = await one<{ role: Role }>('SELECT role FROM board_members WHERE board_id = $1 AND user_id = $2', [l.board_id, req.user!.id]);
  const role = maxRole(cur?.role, l.role); // a link never downgrades existing access
  await query(`INSERT INTO board_members VALUES ($1, $2, $3)
               ON CONFLICT (board_id, user_id) DO UPDATE SET role = EXCLUDED.role`, [l.board_id, req.user!.id, role]);
  res.json({ board_id: l.board_id, role });
});
