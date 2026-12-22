import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

process.env.DATABASE_URL ??= 'postgres://localhost:5432/mirro_test';
const { migrate, pool, one } = await import('../src/db');
const { appendUpdate, compact, loadDocState } = await import('../src/docs/persistence');
const { createObject, objectsMap, updateObject } = await import('../src/docs/model');

let boardId = '';
beforeAll(async () => {
  await migrate();
  const u = await one(`INSERT INTO users (email, name, password_hash) VALUES ($1, 't', 'x') RETURNING id`, [`t-${Date.now()}@x`]);
  const w = await one(`INSERT INTO workspaces (name, owner_id) VALUES ('w', $1) RETURNING id`, [u.id]);
  boardId = (await one(`INSERT INTO boards (workspace_id, title, created_by) VALUES ($1, 'b', $2) RETURNING id`, [w.id, u.id])).id;
});
afterAll(() => pool.end());

describe('snapshots + incremental updates', () => {
  it('stores updates, compacts them into one snapshot, and reloads the same state', async () => {
    const doc = new Y.Doc();
    doc.on('update', (u: Uint8Array) => { void appendUpdate(boardId, u); });
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) doc.transact(() => ids.push(createObject(doc, { type: 'sticky', text: `n${i}` })));
    for (const id of ids.slice(0, 10)) doc.transact(() => updateObject(doc, id, { x: 42 }));
    await new Promise((r) => setTimeout(r, 300));

    const before = await one<{ n: string }>('SELECT count(*) AS n FROM board_updates WHERE board_id = $1', [boardId]);
    expect(Number(before!.n)).toBe(50);
    const r = await compact(boardId);
    expect(r.folded).toBe(50);
    const after = await one<{ n: string }>('SELECT count(*) AS n FROM board_updates WHERE board_id = $1', [boardId]);
    expect(Number(after!.n)).toBe(0);

    // A new update after the snapshot is applied on top of it.
    doc.transact(() => updateObject(doc, ids[39], { text: 'after snapshot' }));
    await new Promise((r) => setTimeout(r, 200));
    const { doc: loaded, pendingUpdates } = await loadDocState(boardId);
    expect(pendingUpdates).toBe(1);
    expect(objectsMap(loaded).size).toBe(40);
    expect(objectsMap(loaded).get(ids[0])!.get('x')).toBe(42);
    expect(objectsMap(loaded).get(ids[39])!.get('text')).toBe('after snapshot');
  });
});
