import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { IndexeddbPersistence } from 'y-indexeddb';
import { wsUrl, colorFor, type User } from '../api';
import { DEFAULT_COLORS, type AiRun, type Obj, type ObjType } from './types';

export type ConnStatus = 'connecting' | 'connected' | 'disconnected';
export interface Peer { clientId: number; user: { id: string; name: string; color: string }; cursor?: { x: number; y: number } | null; selection?: string[] }

type HistEntry = { kind: 'y' } | { kind: 'ai'; runId: string };

/**
 * Client-side owner of one board's Y.Doc.
 *  - syncs with the server over y-websocket (auto-reconnect, merges offline edits on reconnect)
 *  - caches the doc in IndexedDB so the board opens instantly and edits survive a reload while offline
 *  - keeps a plain-object mirror of every object for fast rendering
 *  - owns per-user undo/redo: Y.UndoManager only tracks transactions with *this* client's
 *    origin, so Ctrl+Z never reverts someone else's work. AI runs this user started are
 *    interleaved in the same history and undone via their recorded inverse.
 */
export class BoardStore {
  readonly doc = new Y.Doc();
  readonly objectsY = this.doc.getMap<Y.Map<unknown>>('objects');
  readonly aiRunsY = this.doc.getMap<AiRun>('aiRuns');
  readonly metaY = this.doc.getMap<unknown>('meta');
  readonly provider: WebsocketProvider;
  readonly idb: IndexeddbPersistence;
  readonly undoManager: Y.UndoManager;
  readonly objects = new Map<string, Obj>();
  /** Bumped on every change so React/canvas know to re-render. */
  version = 0;
  status: ConnStatus = 'connecting';
  synced = false;
  loadMs: number | null = null;
  private sortedCache: Obj[] | null = null;
  private listeners = new Set<() => void>();
  private hist: HistEntry[] = [];
  private redoHist: HistEntry[] = [];
  private inHistoryOp = false;
  private readonly started = Date.now();
  readonly localOrigin = { local: true };
  private readonly aiOrigin = { aiUndo: true };

  constructor(readonly boardId: string, readonly user: User, token: string, readonly canEdit: boolean) {
    const t0 = performance.now();
    this.idb = new IndexeddbPersistence(`mirro:${user.id}:${boardId}`, this.doc);
    this.provider = new WebsocketProvider(wsUrl(), boardId, this.doc, { params: { token }, disableBc: true, maxBackoffTime: 4000 });
    this.provider.on('status', ({ status }: { status: ConnStatus }) => { this.status = status; this.emit(); });
    this.provider.on('sync', (s: boolean) => {
      if (s && !this.synced) this.loadMs = Math.round(performance.now() - t0);
      this.synced = s;
      this.emit();
    });
    this.provider.on('connection-close', (e: CloseEvent | null) => {
      // 1008/4401: permission problems shouldn't spin forever.
      if (e && (e.code === 1008 || e.code === 4401)) this.provider.disconnect();
    });

    this.provider.awareness.setLocalStateField('user', { id: user.id, name: user.name, color: colorFor(user.id) });

    this.objectsY.observeDeep((events) => {
      const changed = new Set<string>();
      for (const ev of events) {
        if (ev.target === this.objectsY) ev.changes.keys.forEach((_c, key) => changed.add(key));
        else changed.add(String(ev.path[0]));
      }
      for (const id of changed) {
        const m = this.objectsY.get(id);
        if (!m) this.objects.delete(id);
        else this.objects.set(id, { ...(m.toJSON() as Obj), id });
      }
      this.sortedCache = null;
      this.emit();
    });

    this.aiRunsY.observe((ev) => {
      ev.changes.keys.forEach((c, key) => {
        if (c.action !== 'add') return;
        const run = this.aiRunsY.get(key);
        // An AI run I started lands in *my* undo history so Ctrl+Z reverts it.
        if (run && run.by === user.id && run.at > this.started - 2000 && !run.commentsOnly) {
          this.hist.push({ kind: 'ai', runId: key });
          this.redoHist = [];
        }
      });
      this.emit();
    });
    this.metaY.observe(() => this.emit());

    this.undoManager = new Y.UndoManager(this.objectsY, { trackedOrigins: new Set([this.localOrigin]), captureTimeout: 500 });
    this.undoManager.on('stack-item-added', (e: { type: 'undo' | 'redo' }) => {
      if (this.inHistoryOp || e.type !== 'undo') return;
      this.hist.push({ kind: 'y' });
      this.redoHist = [];
    });
    this.idb.on('synced', () => { this.emit(); });
  }

  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit() { this.version++; this.listeners.forEach((l) => l()); }

  destroy() {
    this.provider.awareness.setLocalState(null);
    this.provider.destroy();
    void this.idb.destroy();
    this.doc.destroy();
  }

  /** Objects sorted by z (frames first, connectors next, then shapes). */
  get sorted(): Obj[] {
    if (!this.sortedCache) {
      const layer = (o: Obj) => (o.type === 'frame' ? 0 : o.type === 'connector' ? 1 : 2);
      this.sortedCache = Array.from(this.objects.values()).sort((a, b) => layer(a) - layer(b) || (a.z ?? 0) - (b.z ?? 0));
    }
    return this.sortedCache;
  }

  get commentCounts(): Record<string, number> { return (this.metaY.get('commentCounts') as Record<string, number>) ?? {}; }
  get commentsRev(): number { return (this.metaY.get('commentsRev') as number) ?? 0; }
  get aiRuns(): AiRun[] { return Array.from(this.aiRunsY.values()).sort((a, b) => b.at - a.at); }

  // ---------- edits (all tagged with this user's origin so they're undoable by them only) ----------
  transact(fn: () => void) { if (this.canEdit) this.doc.transact(fn, this.localOrigin); }

  create(o: Partial<Obj> & { type: ObjType }): string {
    const id = crypto.randomUUID();
    this.transact(() => this.createRaw(id, o));
    return id;
  }

  private createRaw(id: string, o: Partial<Obj> & { type: ObjType }) {
    const m = new Y.Map<unknown>();
    const base: Record<string, unknown> = {
      x: 0, y: 0, w: 160, h: 120, text: '', color: DEFAULT_COLORS[o.type],
      z: o.type === 'frame' ? -1_000_000 + Date.now() / 1e7 : this.topZ() + 1, ...o,
    };
    delete base.id;
    for (const [k, v] of Object.entries(base)) if (v !== undefined) m.set(k, v);
    this.objectsY.set(id, m);
  }

  createMany(list: (Partial<Obj> & { type: ObjType })[]): string[] {
    const ids: string[] = [];
    const idMap = new Map<string, string>();
    list.forEach((o) => { const id = crypto.randomUUID(); if (o.id) idMap.set(o.id, id); ids.push(id); });
    this.transact(() => list.forEach((o, i) => {
      const fixed = { ...o };
      if (fixed.from && idMap.has(fixed.from)) fixed.from = idMap.get(fixed.from)!;
      if (fixed.to && idMap.has(fixed.to)) fixed.to = idMap.get(fixed.to)!;
      this.createRaw(ids[i], fixed);
    }));
    return ids;
  }

  update(id: string, fields: Partial<Obj>) { this.updateMany([[id, fields]]); }

  updateMany(changes: [string, Partial<Obj>][]) {
    this.transact(() => {
      for (const [id, fields] of changes) {
        const m = this.objectsY.get(id);
        if (!m) continue;
        for (const [k, v] of Object.entries(fields)) if (m.get(k) !== v) m.set(k, v);
      }
    });
  }

  remove(ids: Iterable<string>) {
    const set = new Set(ids);
    this.transact(() => {
      // Connectors attached to a deleted object go too.
      this.objectsY.forEach((m, id) => {
        if (m.get('type') === 'connector' && (set.has(m.get('from') as string) || set.has(m.get('to') as string))) set.add(id);
      });
      set.forEach((id) => this.objectsY.delete(id));
    });
  }

  topZ() { let z = 0; this.objects.forEach((o) => { if (o.type !== 'frame' && (o.z ?? 0) > z) z = o.z ?? 0; }); return z; }

  stopCapturing() { this.undoManager.stopCapturing(); }

  // ---------- undo / redo ----------
  get canUndo() { return this.hist.length > 0; }
  get canRedo() { return this.redoHist.length > 0; }

  undo() {
    const e = this.hist.pop();
    if (!e) return;
    this.inHistoryOp = true;
    try {
      if (e.kind === 'y') this.undoManager.undo();
      else this.undoAiRun(e.runId);
    } finally { this.inHistoryOp = false; }
    this.redoHist.push(e);
    this.emit();
  }

  redo() {
    const e = this.redoHist.pop();
    if (!e) return;
    this.inHistoryOp = true;
    try {
      if (e.kind === 'y') this.undoManager.redo();
      else this.redoAiRun(e.runId);
    } finally { this.inHistoryOp = false; }
    this.hist.push(e);
    this.emit();
  }

  /**
   * Revert an AI run using the inverse recorded with it: delete the objects it created
   * and put back the previous value of every field it changed. This is a normal CRDT
   * edit, so it reaches every client; anyone with edit rights can do it from the AI panel.
   */
  undoAiRun(runId: string) {
    const run = this.aiRunsY.get(runId);
    if (!run || run.undone || !this.canEdit) return;
    this.doc.transact(() => {
      for (const o of run.created) this.objectsY.delete(o.id);
      for (const [id, prev] of Object.entries(run.before)) {
        const m = this.objectsY.get(id);
        if (!m) continue;
        for (const [k, v] of Object.entries(prev)) (v === null ? m.delete(k) : m.set(k, v));
      }
      this.aiRunsY.set(runId, { ...run, undone: true });
    }, this.aiOrigin);
  }

  redoAiRun(runId: string) {
    const run = this.aiRunsY.get(runId);
    if (!run || !run.undone || !this.canEdit) return;
    this.doc.transact(() => {
      for (const o of run.created) this.createRaw(o.id, o);
      for (const [id, next] of Object.entries(run.after)) {
        const m = this.objectsY.get(id);
        if (!m) continue;
        for (const [k, v] of Object.entries(next)) m.set(k, v);
      }
      this.aiRunsY.set(runId, { ...run, undone: false });
    }, this.aiOrigin);
  }

  // ---------- presence ----------
  setCursor(p: { x: number; y: number } | null) { this.provider.awareness.setLocalStateField('cursor', p); }
  setSelection(ids: string[]) { this.provider.awareness.setLocalStateField('selection', ids); }

  peers(): Peer[] {
    const out: Peer[] = [];
    this.provider.awareness.getStates().forEach((s, clientId) => {
      if (clientId === this.doc.clientID || !s.user) return;
      out.push({ clientId, ...(s as Omit<Peer, 'clientId'>) });
    });
    return out;
  }
}
