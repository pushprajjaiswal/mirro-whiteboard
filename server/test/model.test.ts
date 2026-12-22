import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createObject, deleteObject, listObjects, objectsMap, reconcileObjects, updateObject } from '../src/docs/model';

const sync = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
};

describe('CRDT object model', () => {
  it('concurrent edits to different fields of one object both survive', () => {
    const a = new Y.Doc(), b = new Y.Doc();
    const id = a.transact(() => createObject(a, { type: 'sticky', text: 'hi', x: 0, y: 0 }));
    sync(a, b);
    a.transact(() => updateObject(a, id, { x: 500 }));     // A moves it
    b.transact(() => updateObject(b, id, { text: 'edited' })); // B edits text, concurrently
    sync(a, b);
    for (const d of [a, b]) {
      const o = listObjects(d)[0];
      expect(o.x).toBe(500);
      expect(o.text).toBe('edited');
    }
  });

  it('concurrent writes to the same field converge to one winner on every replica', () => {
    const docs = [new Y.Doc(), new Y.Doc(), new Y.Doc()];
    const id = docs[0].transact(() => createObject(docs[0], { type: 'rect' }));
    sync(docs[0], docs[1]); sync(docs[0], docs[2]);
    docs.forEach((d, i) => d.transact(() => updateObject(d, id, { x: i * 100 })));
    sync(docs[0], docs[1]); sync(docs[1], docs[2]); sync(docs[0], docs[2]);
    const xs = docs.map((d) => listObjects(d)[0].x);
    expect(new Set(xs).size).toBe(1);
  });

  it('offline creations from two replicas are all kept after merge', () => {
    const a = new Y.Doc(), b = new Y.Doc();
    for (let i = 0; i < 50; i++) a.transact(() => createObject(a, { type: 'sticky', text: `a${i}` }));
    for (let i = 0; i < 50; i++) b.transact(() => createObject(b, { type: 'sticky', text: `b${i}` }));
    sync(a, b);
    expect(objectsMap(a).size).toBe(100);
    expect(objectsMap(b).size).toBe(100);
  });

  it('deleting a shape also deletes its connectors', () => {
    const d = new Y.Doc();
    const s1 = d.transact(() => createObject(d, { type: 'rect' }));
    const s2 = d.transact(() => createObject(d, { type: 'rect' }));
    d.transact(() => createObject(d, { type: 'connector', from: s1, to: s2 }));
    d.transact(() => deleteObject(d, s1));
    expect(listObjects(d).map((o) => o.id)).toEqual([s2]);
  });

  it('rejects unknown fields and non-numeric geometry', () => {
    const d = new Y.Doc();
    const id = d.transact(() => createObject(d, { type: 'sticky', x: 'abc' as any, evil: 'x' } as any));
    const o = listObjects(d)[0] as any;
    expect(o.x).toBe(0);
    expect(o.evil).toBeUndefined();
    expect(id).toBeTruthy();
  });

  it('reconcile turns a doc into a target state with minimal edits (version restore)', () => {
    const d = new Y.Doc();
    const keep = d.transact(() => createObject(d, { type: 'sticky', text: 'keep', x: 1 }));
    const snapshot = new Map(listObjects(d).map(({ id, ...f }) => [id, f as Record<string, unknown>]));
    d.transact(() => { updateObject(d, keep, { text: 'changed', x: 99 }); createObject(d, { type: 'rect' }); });
    d.transact(() => reconcileObjects(d, snapshot));
    const objs = listObjects(d);
    expect(objs).toHaveLength(1);
    expect(objs[0]).toMatchObject({ id: keep, text: 'keep', x: 1 });
  });
});
