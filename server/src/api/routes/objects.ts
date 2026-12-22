import { Router } from 'express';
import { z } from 'zod';
import { requireBoardRole } from '../../permissions.js';
import { getRoom } from '../../docs/docManager.js';
import { createObject, deleteObject, listObjects, OBJECT_TYPES, updateObject } from '../../docs/model.js';
import { HttpError, parse } from '../util.js';

/**
 * REST access to board objects. Every write goes through the same in-memory Y.Doc the
 * websocket clients are synced to, as a normal Yjs transaction, so browsers see REST
 * changes live and REST writes merge with canvas edits exactly like two browsers would.
 */
export const objectsRouter = Router({ mergeParams: true });

const num = z.coerce.number().finite();
const fields = {
  x: num, y: num, w: num.min(1).max(100000), h: num.min(1).max(100000),
  text: z.string().max(10000), color: z.string().max(40), z: num,
  from: z.string().max(64).nullable(), to: z.string().max(64).nullable(), fontSize: num.min(4).max(400),
};
const createSchema = z.object({ type: z.enum(OBJECT_TYPES), ...fields }).partial().required({ type: true }).passthrough();
const patchSchema = z.object({ type: z.enum(OBJECT_TYPES), ...fields }).partial().passthrough();

objectsRouter.get('/', requireBoardRole('viewer'), async (req, res) => {
  const room = await getRoom(String(req.params.boardId));
  res.json({ objects: listObjects(room.doc) });
});

objectsRouter.post('/', requireBoardRole('editor'), async (req, res) => {
  const body = parse(createSchema, req.body);
  const room = await getRoom(String(req.params.boardId));
  const id = await room.transact((doc) => createObject(doc, body as any), { user: req.user!.id });
  res.status(201).json({ id });
});

objectsRouter.get('/:id', requireBoardRole('viewer'), async (req, res) => {
  const room = await getRoom(String(req.params.boardId));
  const o = listObjects(room.doc).find((x) => x.id === req.params.id);
  if (!o) throw new HttpError(404, 'object not found');
  res.json(o);
});

objectsRouter.patch('/:id', requireBoardRole('editor'), async (req, res) => {
  const body = parse(patchSchema, req.body);
  const room = await getRoom(String(req.params.boardId));
  const ok = await room.transact((doc) => updateObject(doc, String(req.params.id), body), { user: req.user!.id });
  if (!ok) throw new HttpError(404, 'object not found');
  res.json({ id: req.params.id, ok: true });
});

objectsRouter.delete('/:id', requireBoardRole('editor'), async (req, res) => {
  const room = await getRoom(String(req.params.boardId));
  const ok = await room.transact((doc) => deleteObject(doc, String(req.params.id)), { user: req.user!.id });
  if (!ok) throw new HttpError(404, 'object not found');
  res.json({ ok: true });
});
