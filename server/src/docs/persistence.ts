import * as Y from 'yjs';
import { pool, query, one } from '../db.js';
import { objectsMap } from './model.js';

/**
 * Storage model
 *  - board_snapshots: one row per board, the full encoded Yjs state up to update `upto_id`.
 *  - board_updates:   append-only incremental Yjs updates written after that snapshot.
 * Loading = apply snapshot, then every update with id > upto_id (Yjs updates are
 * commutative and idempotent, so order and duplicates don't matter).
 * Compaction folds updates into a fresh snapshot and deletes them, in one transaction.
 */
export async function loadDocState(boardId: string): Promise<{ doc: Y.Doc; pendingUpdates: number }> {
  const doc = new Y.Doc({ gc: true });
  const snap = await one<{ data: Buffer; upto_id: string }>(
    'SELECT data, upto_id FROM board_snapshots WHERE board_id = $1', [boardId]);
  const upto = snap ? snap.upto_id : '0';
  const ups = await query<{ data: Buffer }>(
    'SELECT data FROM board_updates WHERE board_id = $1 AND id > $2 ORDER BY id', [boardId, upto]);
  doc.transact(() => {
    if (snap) Y.applyUpdate(doc, new Uint8Array(snap.data));
    for (const u of ups.rows) Y.applyUpdate(doc, new Uint8Array(u.data));
  }, 'load');
  return { doc, pendingUpdates: ups.rowCount ?? 0 };
}

export async function appendUpdate(boardId: string, update: Uint8Array) {
  await query('INSERT INTO board_updates (board_id, data) VALUES ($1, $2)', [boardId, Buffer.from(update)]);
}

/**
 * Rebuild the snapshot from what is in the database (not from memory), so another
 * instance's not-yet-received updates are never dropped. Row lock serialises compactions.
 */
export async function compact(boardId: string) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM boards WHERE id = $1 FOR UPDATE', [boardId]);
    const snap = await client.query<{ data: Buffer; upto_id: string }>(
      'SELECT data, upto_id FROM board_snapshots WHERE board_id = $1', [boardId]);
    const upto = snap.rows[0]?.upto_id ?? '0';
    const ups = await client.query<{ id: string; data: Buffer }>(
      'SELECT id, data FROM board_updates WHERE board_id = $1 AND id > $2 ORDER BY id', [boardId, upto]);
    if (ups.rowCount === 0) { await client.query('COMMIT'); return { folded: 0 }; }
    const merged = Y.mergeUpdates([
      ...(snap.rows[0] ? [new Uint8Array(snap.rows[0].data)] : []),
      ...ups.rows.map((u) => new Uint8Array(u.data)),
    ]);
    // Re-encode through a Doc so deleted content is garbage-collected.
    const doc = new Y.Doc({ gc: true });
    Y.applyUpdate(doc, merged);
    const state = Y.encodeStateAsUpdate(doc);
    const newUpto = ups.rows[ups.rows.length - 1].id;
    await client.query(
      `INSERT INTO board_snapshots (board_id, data, upto_id, created_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (board_id) DO UPDATE SET data = EXCLUDED.data, upto_id = EXCLUDED.upto_id, created_at = now()`,
      [boardId, Buffer.from(state), newUpto]);
    await client.query('DELETE FROM board_updates WHERE board_id = $1 AND id <= $2', [boardId, newUpto]);
    await client.query('COMMIT');
    doc.destroy();
    return { folded: ups.rowCount ?? 0, bytes: state.byteLength };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function saveVersion(boardId: string, doc: Y.Doc, label: string, userId: string | null) {
  const state = Y.encodeStateAsUpdate(doc);
  const r = await one<{ id: string; created_at: string }>(
    `INSERT INTO board_versions (board_id, data, label, object_count, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at`,
    [boardId, Buffer.from(state), label, objectsMap(doc).size, userId]);
  return r!;
}

export async function loadVersionDoc(boardId: string, versionId: string) {
  const v = await one<{ data: Buffer }>(
    'SELECT data FROM board_versions WHERE board_id = $1 AND id = $2', [boardId, versionId]);
  if (!v) return null;
  const doc = new Y.Doc();
  Y.applyUpdate(doc, new Uint8Array(v.data));
  return doc;
}
