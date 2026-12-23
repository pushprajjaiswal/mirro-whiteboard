import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db.js';
import { requireBoardRole } from '../../permissions.js';
import { getRoom } from '../../docs/docManager.js';
import { listObjects, objectsMap, reconcileObjects } from '../../docs/model.js';
import { loadVersionDoc, saveVersion } from '../../docs/persistence.js';
import { digitsRe, HttpError, noNul, parse } from '../util.js';

export const versionsRouter = Router({ mergeParams: true });

versionsRouter.get('/', requireBoardRole('viewer'), async (req, res) => {
  const r = await query(
    `SELECT v.id, v.label, v.object_count, v.created_at, u.name AS created_by_name
       FROM board_versions v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.board_id = $1 ORDER BY v.id DESC LIMIT 100`, [req.params.boardId]);
  res.json({ versions: r.rows });
});

versionsRouter.post('/', requireBoardRole('editor'), async (req, res) => {
  const b = parse(z.object({ label: z.string().min(1).max(120).refine(...noNul).default('Saved version') }), req.body ?? {});
  const room = await getRoom(String(req.params.boardId));
  await room.flush();
  const v = await saveVersion(room.boardId, room.doc, b.label, req.user!.id);
  res.status(201).json({ version: v });
});

versionsRouter.get('/:versionId/objects', requireBoardRole('viewer'), async (req, res) => {
  if (!digitsRe.test(String(req.params.versionId))) throw new HttpError(404, 'version not found');
  const doc = await loadVersionDoc(String(req.params.boardId), String(req.params.versionId));
  if (!doc) throw new HttpError(404, 'version not found');
  res.json({ objects: listObjects(doc) });
  doc.destroy();
});

/**
 * Restore = save the current state as a safety version, then apply a minimal diff
 * that turns the live document into the old one. It is a forward CRDT edit (not a
 * rewind of history), so connected clients just receive it like any other change,
 * offline clients merge it on reconnect, and the restore itself is undoable.
 */
versionsRouter.post('/:versionId/restore', requireBoardRole('editor'), async (req, res) => {
  const boardId = String(req.params.boardId);
  if (!digitsRe.test(String(req.params.versionId))) throw new HttpError(404, 'version not found');
  const old = await loadVersionDoc(boardId, String(req.params.versionId));
  if (!old) throw new HttpError(404, 'version not found');
  const room = await getRoom(boardId);
  await room.flush();
  await saveVersion(boardId, room.doc, 'Before restore', req.user!.id);
  const target = new Map<string, Record<string, unknown>>();
  objectsMap(old).forEach((m, id) => target.set(id, m.toJSON()));
  await room.transact((doc) => reconcileObjects(doc, target), { restore: req.params.versionId, user: req.user!.id });
  old.destroy();
  res.json({ ok: true, objects: target.size });
});
