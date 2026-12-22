import * as Y from 'yjs';
import { randomUUID } from 'node:crypto';

/**
 * Board document layout (one Y.Doc per board):
 *   objects:  Y.Map<id, Y.Map<field, value>>   every canvas object, one nested map each
 *   aiRuns:   Y.Map<jobId, plain object>       what each AI edit did, so anyone can undo/redo it
 *   meta:     Y.Map                            commentCounts etc. written by the server
 *
 * Each object is its own Y.Map, so two users editing different fields of the same
 * object (one moves it, one edits text) both win. Concurrent writes to the *same*
 * field resolve deterministically (Yjs: higher clientID wins for the concurrent op).
 */
export const OBJECT_TYPES = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame', 'draw'] as const;
export type ObjectType = (typeof OBJECT_TYPES)[number];

export const EDITABLE_FIELDS = [
  'type', 'x', 'y', 'w', 'h', 'text', 'color', 'z', 'from', 'to', 'fontSize', 'label',
  'points', 'fontFamily', 'textAlign', 'strokeWidth',
] as const;

export interface BoardObject {
  id: string;
  type: ObjectType;
  x: number; y: number; w: number; h: number;
  text: string;
  color?: string;
  z?: number;
  from?: string | null;
  to?: string | null;
  fontSize?: number;
  // Freehand ('draw') strokes: points are [x0,y0,x1,y1,...] as fractions of w/h, so
  // resizing the object rescales the stroke the same way it rescales any other shape.
  points?: number[];
  strokeWidth?: number;
  fontFamily?: 'hand' | 'normal' | 'code';
  textAlign?: 'left' | 'center' | 'right';
  [k: string]: unknown;
}

export const DEFAULT_COLORS: Record<ObjectType, string> = {
  sticky: '#FFE58A', rect: '#DCEBFF', ellipse: '#E3F7E8', text: 'transparent',
  connector: '#475569', frame: '#F8FAFC', draw: '#1E293B',
};

export const objectsMap = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>('objects');
export const aiRunsMap = (doc: Y.Doc) => doc.getMap<unknown>('aiRuns');
export const metaMap = (doc: Y.Doc) => doc.getMap<unknown>('meta');

export function readObject(id: string, m: Y.Map<unknown>): BoardObject {
  const o = m.toJSON() as BoardObject;
  o.id = id;
  return o;
}

export function listObjects(doc: Y.Doc): BoardObject[] {
  const out: BoardObject[] = [];
  objectsMap(doc).forEach((m, id) => out.push(readObject(id, m)));
  return out;
}

function sanitize(fields: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const k of EDITABLE_FIELDS) {
    if (!(k in fields)) continue;
    const v = fields[k];
    if (['x', 'y', 'w', 'h', 'z', 'fontSize', 'strokeWidth'].includes(k)) {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = n;
    } else if (k === 'points') {
      if (Array.isArray(v) && v.length <= 20000 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) out[k] = v;
    } else if (v === null || typeof v === 'string') {
      out[k] = v;
    }
  }
  return out;
}

/** Must be called inside doc.transact. */
export function createObject(doc: Y.Doc, input: Partial<BoardObject> & { type: ObjectType }, id: string = randomUUID()) {
  const objects = objectsMap(doc);
  const m = new Y.Map<unknown>();
  const f = sanitize(input as Record<string, unknown>);
  const base: Record<string, unknown> = {
    type: input.type,
    x: 0, y: 0,
    w: input.type === 'text' ? 200 : input.type === 'frame' ? 600 : 160,
    h: input.type === 'text' ? 40 : input.type === 'frame' ? 400 : 120,
    text: '',
    color: DEFAULT_COLORS[input.type],
    z: input.type === 'frame' ? -1_000_000 + Date.now() / 1e7 : Date.now() / 1e3,
    ...f,
  };
  for (const [k, v] of Object.entries(base)) m.set(k, v);
  objects.set(id, m);
  return id;
}

/** Must be called inside doc.transact. Returns false if the object doesn't exist. */
export function updateObject(doc: Y.Doc, id: string, fields: Record<string, unknown>) {
  const m = objectsMap(doc).get(id);
  if (!m) return false;
  const f = sanitize(fields);
  if ('type' in f && !OBJECT_TYPES.includes(f.type as ObjectType)) delete f.type;
  for (const [k, v] of Object.entries(f)) {
    if (m.get(k) !== v) m.set(k, v);
  }
  return true;
}

export function deleteObject(doc: Y.Doc, id: string) {
  const objects = objectsMap(doc);
  if (!objects.has(id)) return false;
  objects.delete(id);
  // Drop connectors that pointed at it so nothing dangles.
  objects.forEach((m, cid) => {
    if (m.get('type') === 'connector' && (m.get('from') === id || m.get('to') === id)) objects.delete(cid);
  });
  return true;
}

/**
 * Make `doc` look like `target` using the smallest set of CRDT operations:
 * delete objects missing from target, add ones that are new, and rewrite only fields
 * that differ. Used by version restore and by AI undo, so the change is an ordinary
 * edit that merges with anything happening concurrently.
 */
export function reconcileObjects(doc: Y.Doc, target: Map<string, Record<string, unknown>>) {
  const objects = objectsMap(doc);
  for (const id of Array.from(objects.keys())) if (!target.has(id)) objects.delete(id);
  for (const [id, fields] of target) {
    const m = objects.get(id);
    if (!m) {
      const nm = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(fields)) if (k !== 'id') nm.set(k, v);
      objects.set(id, nm);
      continue;
    }
    for (const k of Array.from(m.keys())) if (!(k in fields)) m.delete(k);
    for (const [k, v] of Object.entries(fields)) if (k !== 'id' && m.get(k) !== v) m.set(k, v);
  }
}
