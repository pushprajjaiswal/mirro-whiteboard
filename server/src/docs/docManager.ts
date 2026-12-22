import * as Y from 'yjs';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import type { WebSocket } from 'ws';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { appendUpdate, compact, loadDocState, saveVersion } from './persistence.js';
import { publish, subscribeBoard, unsubscribeBoard } from './redisBus.js';

export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;

const AUTO_VERSION_MS = 10 * 60 * 1000;
const IDLE_UNLOAD_MS = 60 * 1000;

export interface Conn {
  ws: WebSocket;
  userId: string;
  readonly: boolean;
  awarenessIds: Set<number>;
}

/** An in-memory, live copy of one board's Y.Doc plus everyone connected to it. */
export class BoardRoom {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly conns = new Set<Conn>();
  private pending: Uint8Array[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private updatesSinceCompact: number;
  private compacting = false;
  private lastVersionAt: number;
  private dirtySinceVersion = false;
  private idleTimer: NodeJS.Timeout | null = null;
  lastActivity = Date.now();

  constructor(readonly boardId: string, doc: Y.Doc, pendingUpdates: number, lastVersionAt: number) {
    this.doc = doc;
    this.updatesSinceCompact = pendingUpdates;
    this.lastVersionAt = lastVersionAt;
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.awareness.setLocalState(null); // the server itself has no cursor

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      this.lastActivity = Date.now();
      this.broadcast(encodeSyncUpdate(update), origin);
      if (origin === 'redis' || origin === 'load') return;
      publish(boardId, 'u', update);
      this.dirtySinceVersion = true;
      this.pending.push(update);
      this.scheduleFlush();
    });

    this.awareness.on('update', ({ added, updated, removed }: AwarenessChange, origin: unknown) => {
      const changed = added.concat(updated, removed);
      if (origin && typeof origin === 'object' && 'awarenessIds' in (origin as Conn)) {
        const c = origin as Conn;
        added.forEach((id) => c.awarenessIds.add(id));
        removed.forEach((id) => c.awarenessIds.delete(id));
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      const payload = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed);
      encoding.writeVarUint8Array(enc, payload);
      this.broadcast(encoding.toUint8Array(enc), null);
      if (origin !== 'redis') publish(boardId, 'a', payload);
    });
  }

  private broadcast(msg: Uint8Array, except: unknown) {
    for (const c of this.conns) {
      if (c === except) continue;
      if (c.ws.readyState === 1) c.ws.send(msg, (err) => err && c.ws.close());
    }
  }

  applyRemote(kind: 'u' | 'a', data: Uint8Array) {
    if (kind === 'u') Y.applyUpdate(this.doc, data, 'redis');
    else awarenessProtocol.applyAwarenessUpdate(this.awareness, data, 'redis');
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => { this.flushTimer = null; void this.flush(); }, 40);
  }

  /** Persist every buffered update as one merged row. Resolves when it is durable. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      if (this.pending.length === 0) return;
      const batch = this.pending;
      this.pending = [];
      const merged = batch.length === 1 ? batch[0] : Y.mergeUpdates(batch);
      try {
        await appendUpdate(this.boardId, merged);
      } catch (e) {
        console.error('[persist] append failed, will retry', e);
        this.pending.unshift(merged);
        this.scheduleFlush();
        return;
      }
      this.updatesSinceCompact += 1;
      await query('UPDATE boards SET updated_at = now() WHERE id = $1', [this.boardId]).catch(() => {});
      if (this.updatesSinceCompact >= config.compactEvery) void this.compactNow();
      if (this.dirtySinceVersion && Date.now() - this.lastVersionAt > AUTO_VERSION_MS) {
        this.lastVersionAt = Date.now();
        this.dirtySinceVersion = false;
        await saveVersion(this.boardId, this.doc, 'Autosave', null).catch((e) => console.error(e));
      }
    });
    return this.flushing;
  }

  async compactNow() {
    if (this.compacting) return;
    this.compacting = true;
    try {
      await this.flush();
      const r = await compact(this.boardId);
      this.updatesSinceCompact = 0;
      if (r.folded) console.log(`[compact] board ${this.boardId}: folded ${r.folded} updates -> ${r.bytes} bytes`);
    } catch (e) {
      console.error('[compact] failed', e);
    } finally {
      this.compacting = false;
    }
  }

  /** Apply a server-side edit (REST API, AI worker, restore) as one CRDT transaction. */
  async transact<T>(fn: (doc: Y.Doc) => T, origin: unknown = 'server'): Promise<T> {
    const result = this.doc.transact(() => fn(this.doc), origin);
    await this.flush();
    return result;
  }

  addConn(c: Conn) {
    this.conns.add(c);
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
  }

  removeConn(c: Conn) {
    this.conns.delete(c);
    awarenessProtocol.removeAwarenessStates(this.awareness, Array.from(c.awarenessIds), null);
    this.maybeScheduleUnload();
  }

  maybeScheduleUnload() {
    if (this.conns.size > 0 || this.idleTimer) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.conns.size === 0 && Date.now() - this.lastActivity >= IDLE_UNLOAD_MS - 100) void unloadRoom(this.boardId);
      else this.maybeScheduleUnload();
    }, IDLE_UNLOAD_MS);
  }

  async destroy() {
    await this.flush();
    if (this.updatesSinceCompact > 0) await this.compactNow();
    this.awareness.destroy();
    this.doc.destroy();
  }
}

interface AwarenessChange { added: number[]; updated: number[]; removed: number[] }

export function encodeSyncUpdate(update: Uint8Array) {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeUpdate(enc, update);
  return encoding.toUint8Array(enc);
}

const rooms = new Map<string, Promise<BoardRoom>>();

export function getRoom(boardId: string): Promise<BoardRoom> {
  let p = rooms.get(boardId);
  if (!p) {
    p = (async () => {
      const { doc, pendingUpdates } = await loadDocState(boardId);
      const v = await one<{ t: string }>(
        'SELECT extract(epoch from max(created_at)) * 1000 AS t FROM board_versions WHERE board_id = $1', [boardId]);
      const room = new BoardRoom(boardId, doc, pendingUpdates, v?.t ? Number(v.t) : 0);
      await subscribeBoard(boardId, (kind, data) => room.applyRemote(kind, data));
      room.maybeScheduleUnload();
      return room;
    })();
    rooms.set(boardId, p);
    p.catch(() => rooms.delete(boardId));
  }
  return p;
}

/**
 * Force a reconnect for one user's live socket(s) on a board, so a role change or
 * removal takes effect immediately instead of only on the socket's next natural
 * reconnect. The reconnect re-runs the upgrade handler's auth/role check, which
 * picks up the new (or revoked) role.
 *
 * Only reaches sockets on this instance. Under REDIS_URL scale-out, a removed
 * user connected to a different instance keeps that socket until it next
 * reconnects on its own; closing it from every instance would need a small
 * "kick" message on the Redis bus, not implemented here.
 */
export function dropUserConnections(boardId: string, userId: string) {
  const p = rooms.get(boardId);
  if (!p) return;
  void p.then((room) => {
    for (const c of room.conns) if (c.userId === userId) c.ws.close(4001, 'board access changed');
  }).catch(() => {});
}

export async function unloadRoom(boardId: string) {
  const p = rooms.get(boardId);
  if (!p) return;
  rooms.delete(boardId);
  const room = await p;
  await unsubscribeBoard(boardId);
  await room.destroy();
}

export async function shutdownRooms() {
  await Promise.all(Array.from(rooms.keys()).map((id) => unloadRoom(id).catch(() => {})));
}

export const loadedRoomCount = () => rooms.size;
