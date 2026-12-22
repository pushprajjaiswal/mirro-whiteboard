import { Router } from 'express';
import { z } from 'zod';
import { one, query } from '../../db.js';
import { boardRole, requireBoardRole } from '../../permissions.js';
import { config } from '../../config.js';
import { applyAiEdit, botUserId } from '../../ai/apply.js';
import { getRoom } from '../../docs/docManager.js';
import { aiRunsMap } from '../../docs/model.js';
import { addComment, refreshCommentCounts } from './comments.js';
import { HttpError, parse, uuidRe } from '../util.js';

export const aiRouter = Router({ mergeParams: true });
export const aiJobsRouter = Router();
export const internalRouter = Router();

const inputs = {
  cluster: z.object({ objectIds: z.array(z.string()).min(1).max(500) }),
  diagram: z.object({ prompt: z.string().trim().min(3).max(2000), x: z.number().default(0), y: z.number().default(0) }),
  summary: z.object({}).passthrough(),
  critique: z.object({ objectIds: z.array(z.string()).max(1000).optional() }),
};
type Kind = keyof typeof inputs;

interface StoredAiRun {
  commentsOnly?: boolean; undone: boolean;
  comments?: { object_id: string | null; body: string }[]; commentIds?: string[];
  [key: string]: unknown;
}

/**
 * Comments live in Postgres, not the CRDT (see ARCHITECTURE.md), so a comment-only AI
 * run (Critique) can't be undone as a pure client-side Yjs transaction like object
 * edits are. These two routes delete/recreate the run's comments server-side, then
 * flip `undone` on the same aiRuns entry so every client's AI panel updates in sync,
 * exactly as if it were an ordinary CRDT-driven undo.
 */
aiRouter.post('/runs/:jobId/undo', requireBoardRole('editor'), async (req, res) => {
  const boardId = String(req.params.boardId);
  const jobId = String(req.params.jobId);
  const room = await getRoom(boardId);
  const run = aiRunsMap(room.doc).get(jobId) as StoredAiRun | undefined;
  if (!run || !run.commentsOnly) throw new HttpError(404, 'nothing to undo for this run');
  if (run.undone) throw new HttpError(400, 'already undone');
  const ids = run.commentIds ?? [];
  if (ids.length) await query('DELETE FROM comments WHERE id = ANY($1) AND board_id = $2', [ids, boardId]);
  await refreshCommentCounts(boardId);
  await room.transact((doc) => aiRunsMap(doc).set(jobId, { ...run, undone: true, commentIds: [] }), 'server');
  res.json({ ok: true });
});

aiRouter.post('/runs/:jobId/redo', requireBoardRole('editor'), async (req, res) => {
  const boardId = String(req.params.boardId);
  const jobId = String(req.params.jobId);
  const room = await getRoom(boardId);
  const run = aiRunsMap(room.doc).get(jobId) as StoredAiRun | undefined;
  if (!run || !run.commentsOnly) throw new HttpError(404, 'nothing to redo for this run');
  if (!run.undone) throw new HttpError(400, 'not undone');
  const bot = await botUserId();
  const ids: string[] = [];
  for (const c of run.comments ?? []) {
    const posted = await addComment({ boardId, authorId: bot, authorName: 'Mirro AI', body: c.body, objectId: c.object_id });
    ids.push(posted.id);
  }
  await room.transact((doc) => aiRunsMap(doc).set(jobId, { ...run, undone: false, commentIds: ids }), 'server');
  res.json({ ok: true });
});

aiRouter.post('/:kind', requireBoardRole('commenter'), async (req, res) => {
  const kind = String(req.params.kind) as Kind;
  if (!(kind in inputs)) throw new HttpError(404, 'unknown AI action');
  // Critique only leaves comments, so commenters may run it; the rest edit the board.
  if (kind !== 'critique' && (req as any).role === 'commenter') throw new HttpError(403, 'requires editor role');
  const input = parse(inputs[kind], req.body ?? {});
  const job = await one(
    `INSERT INTO ai_jobs (board_id, user_id, kind, input) VALUES ($1, $2, $3, $4)
     RETURNING id, kind, status, progress, message, created_at`,
    [req.params.boardId, req.user!.id, kind, JSON.stringify(input)]);
  res.status(202).json({ job });
});

aiRouter.get('/', requireBoardRole('viewer'), async (req, res) => {
  const r = await query(
    `SELECT j.id, j.kind, j.status, j.progress, j.message, j.error, j.created_at, u.name AS user_name
       FROM ai_jobs j JOIN users u ON u.id = j.user_id WHERE j.board_id = $1 ORDER BY j.created_at DESC LIMIT 30`,
    [req.params.boardId]);
  res.json({ jobs: r.rows });
});

aiJobsRouter.get('/:jobId', async (req, res) => {
  if (!uuidRe.test(String(req.params.jobId))) throw new HttpError(404, 'job not found');
  const job = await one(`SELECT id, board_id, kind, status, progress, message, error, result, created_at, updated_at
                           FROM ai_jobs WHERE id = $1`, [req.params.jobId]);
  if (!job || !(await boardRole(req.user!.id, job.board_id))) throw new HttpError(404, 'job not found');
  res.json({ job });
});

internalRouter.post('/boards/:boardId/ai-apply', async (req, res) => {
  if (req.headers['x-internal-secret'] !== config.internalSecret) throw new HttpError(403, 'forbidden');
  await applyAiEdit(String(req.params.boardId), req.body.job, req.body.edit);
  res.json({ ok: true });
});
