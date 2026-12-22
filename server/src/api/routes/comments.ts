import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../../db.js';
import { atLeast, boardRole, requireBoardRole } from '../../permissions.js';
import { getRoom } from '../../docs/docManager.js';
import { metaMap } from '../../docs/model.js';
import { HttpError, noNul, parse } from '../util.js';

export const commentsRouter = Router({ mergeParams: true });
export const notificationsRouter = Router();

// Mentions are written by the client as @[Display Name](user-uuid).
const MENTION_RE = /@\[([^\]]{1,80})\]\(([0-9a-f-]{36})\)/gi;

/** Push the per-object open comment count into the CRDT so every canvas updates its badges live. */
export async function refreshCommentCounts(boardId: string) {
  const r = await query<{ object_id: string; n: string }>(
    `SELECT object_id, count(*) AS n FROM comments
      WHERE board_id = $1 AND object_id IS NOT NULL AND NOT resolved GROUP BY object_id`, [boardId]);
  const counts: Record<string, number> = {};
  for (const row of r.rows) counts[row.object_id] = Number(row.n);
  const room = await getRoom(boardId);
  await room.transact((doc) => {
    metaMap(doc).set('commentCounts', counts);
    metaMap(doc).set('commentsRev', Date.now());
  }, 'server');
}

export async function addComment(opts: {
  boardId: string; authorId: string; authorName: string; body: string; objectId?: string | null; parentId?: string | null;
}) {
  const c = await one(
    `INSERT INTO comments (board_id, object_id, parent_id, author_id, body) VALUES ($1, $2, $3, $4, $5)
     RETURNING id, board_id, object_id, parent_id, author_id, body, resolved, created_at`,
    [opts.boardId, opts.objectId ?? null, opts.parentId ?? null, opts.authorId, opts.body]);

  // Notify: everyone mentioned (if they can see the board) + earlier participants in the thread.
  const notify = new Map<string, string>();
  for (const m of opts.body.matchAll(MENTION_RE)) {
    notify.set(m[2], `${opts.authorName} mentioned you: "${opts.body.replace(MENTION_RE, '@$1').slice(0, 120)}"`);
  }
  if (opts.parentId) {
    const thread = await query<{ author_id: string }>(
      'SELECT DISTINCT author_id FROM comments WHERE id = $1 OR parent_id = $1', [opts.parentId]);
    for (const t of thread.rows) if (!notify.has(t.author_id)) {
      notify.set(t.author_id, `${opts.authorName} replied: "${opts.body.replace(MENTION_RE, '@$1').slice(0, 120)}"`);
    }
  }
  notify.delete(opts.authorId);
  for (const [userId, message] of notify) {
    if (!(await boardRole(userId, opts.boardId))) continue;
    await query(
      `INSERT INTO notifications (user_id, board_id, comment_id, kind, message) VALUES ($1, $2, $3, 'mention', $4)`,
      [userId, opts.boardId, c.id, message]);
  }
  await refreshCommentCounts(opts.boardId);
  return c;
}

commentsRouter.get('/', requireBoardRole('viewer'), async (req, res) => {
  const r = await query(
    `SELECT c.id, c.object_id, c.parent_id, c.body, c.resolved, c.created_at, c.author_id, u.name AS author_name, u.is_bot
       FROM comments c JOIN users u ON u.id = c.author_id
      WHERE c.board_id = $1 ORDER BY c.created_at`, [req.params.boardId]);
  res.json({ comments: r.rows });
});

commentsRouter.post('/', requireBoardRole('commenter'), async (req, res) => {
  const b = parse(z.object({
    body: z.string().trim().min(1).max(4000).refine(...noNul),
    object_id: z.string().max(64).nullish(),
    parent_id: z.string().uuid().nullish(),
  }), req.body);
  if (b.parent_id) {
    const p = await one('SELECT 1 FROM comments WHERE id = $1 AND board_id = $2', [b.parent_id, req.params.boardId]);
    if (!p) throw new HttpError(404, 'parent comment not found');
  }
  const c = await addComment({
    boardId: String(req.params.boardId), authorId: req.user!.id, authorName: req.user!.name,
    body: b.body, objectId: b.object_id, parentId: b.parent_id,
  });
  res.status(201).json({ comment: { ...c, author_name: req.user!.name } });
});

commentsRouter.patch('/:commentId', requireBoardRole('commenter'), async (req, res) => {
  const b = parse(z.object({ resolved: z.boolean().optional(), body: z.string().trim().min(1).max(4000).refine(...noNul).optional() }), req.body);
  const c = await one<{ author_id: string }>('SELECT author_id FROM comments WHERE id = $1 AND board_id = $2',
    [req.params.commentId, req.params.boardId]);
  if (!c) throw new HttpError(404, 'comment not found');
  if (b.body !== undefined) {
    if (c.author_id !== req.user!.id) throw new HttpError(403, 'only the author can edit a comment');
    await query('UPDATE comments SET body = $1 WHERE id = $2', [b.body, req.params.commentId]);
  }
  if (b.resolved !== undefined) await query('UPDATE comments SET resolved = $1 WHERE id = $2', [b.resolved, req.params.commentId]);
  await refreshCommentCounts(String(req.params.boardId));
  res.json({ ok: true });
});

commentsRouter.delete('/:commentId', requireBoardRole('commenter'), async (req, res) => {
  const c = await one<{ author_id: string }>('SELECT author_id FROM comments WHERE id = $1 AND board_id = $2',
    [req.params.commentId, req.params.boardId]);
  if (!c) throw new HttpError(404, 'comment not found');
  if (c.author_id !== req.user!.id && !atLeast((req as any).role, 'owner')) throw new HttpError(403, 'not allowed');
  await query('DELETE FROM comments WHERE id = $1', [req.params.commentId]);
  await refreshCommentCounts(String(req.params.boardId));
  res.json({ ok: true });
});

notificationsRouter.get('/', async (req, res) => {
  const r = await query(
    `SELECT n.id, n.kind, n.message, n.read, n.created_at, n.board_id, n.comment_id, c.object_id
       FROM notifications n LEFT JOIN comments c ON c.id = n.comment_id
      WHERE n.user_id = $1 ORDER BY n.created_at DESC LIMIT 50`, [req.user!.id]);
  const unread = await one<{ n: string }>('SELECT count(*) AS n FROM notifications WHERE user_id = $1 AND NOT read', [req.user!.id]);
  res.json({ notifications: r.rows, unread: Number(unread?.n ?? 0) });
});

notificationsRouter.post('/read', async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.string().uuid()).optional() }), req.body ?? {});
  if (b.ids?.length) await query('UPDATE notifications SET read = true WHERE user_id = $1 AND id = ANY($2)', [req.user!.id, b.ids]);
  else await query('UPDATE notifications SET read = true WHERE user_id = $1', [req.user!.id]);
  res.json({ ok: true });
});
