import { getRoom } from '../docs/docManager.js';
import { aiRunsMap, createObject, objectsMap, updateObject, type ObjectType } from '../docs/model.js';
import { one } from '../db.js';
import { hashPassword } from '../auth.js';
import { randomBytes } from 'node:crypto';
import { addComment } from '../api/routes/comments.js';
import type { AiEdit } from './types.js';

let botId: string | null = null;
export async function botUserId() {
  if (botId) return botId;
  const existing = await one<{ id: string }>(`SELECT id FROM users WHERE email = 'ai@mirro.bot'`);
  botId = existing?.id ?? (await one<{ id: string }>(
    `INSERT INTO users (email, name, password_hash, is_bot) VALUES ('ai@mirro.bot', 'Mirro AI', $1, true)
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    [await hashPassword(randomBytes(24).toString('hex'))]))!.id;
  return botId;
}

/**
 * Land an AI result on the board as ONE ordinary Yjs transaction, so it syncs to every
 * client like a human edit. In the same transaction we record an `aiRuns` entry holding
 * the created objects and the previous values of every field it changed. Any editor's
 * client can then undo (delete created, restore previous values) or redo it, and that
 * undo is itself a CRDT edit, so it reaches everyone too.
 */
export async function applyAiEdit(boardId: string, job: { id: string; kind: string; user_id: string }, edit: AiEdit) {
  const room = await getRoom(boardId);
  const by = await one<{ name: string }>('SELECT name FROM users WHERE id = $1', [job.user_id]);
  // Post comments first so their ids can be recorded on the aiRuns entry below --
  // without them, a later "undo" has no way to find which comments this run created.
  const commentIds: string[] = [];
  if (edit.comments?.length) {
    const bot = await botUserId();
    for (const c of edit.comments) {
      const posted = await addComment({ boardId, authorId: bot, authorName: 'Mirro AI', body: c.body, objectId: c.object_id });
      commentIds.push(posted.id);
    }
  }
  if (edit.create.length || edit.update.length) {
    await room.transact((doc) => {
      const objects = objectsMap(doc);
      const before: Record<string, Record<string, unknown>> = {};
      const after: Record<string, Record<string, unknown>> = {};
      for (const u of edit.update) {
        const m = objects.get(u.id);
        if (!m) continue;
        before[u.id] = Object.fromEntries(Object.keys(u.fields).map((k) => [k, m.get(k) ?? null]));
        after[u.id] = u.fields;
        updateObject(doc, u.id, u.fields);
      }
      for (const c of edit.create) createObject(doc, c as any as { type: ObjectType }, String(c.id));
      aiRunsMap(doc).set(job.id, {
        id: job.id, kind: job.kind, label: edit.label, by: job.user_id, byName: by?.name ?? 'someone', at: Date.now(),
        created: edit.create, before, after, undone: false,
        comments: edit.comments ?? [], commentIds,
      });
    }, { ai: job.id });
  } else {
    await room.transact((doc) => aiRunsMap(doc).set(job.id, {
      id: job.id, kind: job.kind, label: edit.label, by: job.user_id, byName: by?.name ?? 'someone', at: Date.now(),
      created: [], before: {}, after: {}, undone: false, commentsOnly: true,
      comments: edit.comments ?? [], commentIds,
    }), { ai: job.id });
  }
}
