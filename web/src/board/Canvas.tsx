import { useCallback, useEffect, useRef, useState } from 'react';
import type { BoardStore } from './store';
import type { ViewState } from './view';
import { DEFAULT_COLORS, fontStack, type Obj, type ObjType } from './types';
import { boundsOf, contains, drawScene, fontSizeOf, handlePositions, hitTest, type Box } from './render';

export type Tool = 'select' | 'hand' | ObjType;

interface Props {
  store: BoardStore;
  view: ViewState;
  tool: Tool;
  setTool: (t: Tool) => void;
  selected: Set<string>;
  setSelected: (s: Set<string>) => void;
  canEdit: boolean;
  previewObjects?: Obj[] | null;
  onOpenComments?: (objectId: string) => void;
  /** Style the *next* freehand stroke is drawn with (see BoardPage's PenStyleBar). */
  penColor?: string;
  penWidth?: number;
}

type Drag =
  | { kind: 'pan'; sx: number; sy: number; cx: number; cy: number }
  | { kind: 'move'; wx: number; wy: number; orig: Map<string, { x: number; y: number }>; moved: boolean }
  | { kind: 'resize'; id: string; handle: number; orig: Box }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number; base: Set<string> }
  | { kind: 'create'; type: ObjType; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'connector'; from: string | null; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'drawing'; points: { x: number; y: number }[] };

const DEFAULT_SIZE: Record<ObjType, [number, number]> = {
  sticky: [160, 120], rect: [180, 100], ellipse: [160, 110], text: [220, 40], frame: [640, 420], connector: [1, 1], draw: [1, 1],
};
// A stroke keeps at most this many points (world-space samples before the minimum-
// distance filter below), well under the server's 20,000-number cap on `points`.
const MAX_STROKE_POINTS = 2000;

let clipboard: Obj[] = [];

export function Canvas({ store, view, tool, setTool, selected, setSelected, canEdit, previewObjects, onOpenComments, penColor, penWidth }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const dirty = useRef(true);
  const spaceDown = useRef(false);
  const selRef = useRef(selected);
  selRef.current = selected;
  const penColorRef = useRef(penColor ?? DEFAULT_COLORS.draw);
  penColorRef.current = penColor ?? DEFAULT_COLORS.draw;
  const penWidthRef = useRef(penWidth ?? 2);
  penWidthRef.current = penWidth ?? 2;
  const [editing, setEditing] = useState<string | null>(null);
  const [, force] = useState(0);
  const lastCursorSent = useRef(0);

  const requestDraw = useCallback(() => { dirty.current = true; }, []);

  const list = () => (previewObjects ? previewObjects : store.sorted);
  const byId = () => (previewObjects ? new Map(previewObjects.map((o) => [o.id, o])) : store.objects);

  // ---- render loop: draw only when something changed ----
  useEffect(() => {
    let raf = 0;
    let previewMap: Map<string, Obj> | null = null;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!dirty.current) return;
      dirty.current = false;
      const c = canvasRef.current;
      if (!c) return;
      const ctx = c.getContext('2d')!;
      const dpr = window.devicePixelRatio || 1;
      const d = dragRef.current;
      const remoteSel = new Map<string, string>();
      const peers = store.peers();
      for (const p of peers) for (const id of p.selection ?? []) remoteSel.set(id, p.user.color);
      if (previewObjects && !previewMap) previewMap = new Map(previewObjects.map((o) => [o.id, o]));
      drawScene(ctx, previewObjects ?? store.sorted, previewMap ?? store.objects, view.cam, view.width, view.height, dpr, {
        selected: previewObjects ? new Set() : selRef.current,
        remoteSel: previewObjects ? new Map() : remoteSel,
        editingId: editing,
        commentCounts: previewObjects ? {} : store.commentCounts,
        marquee: d?.kind === 'marquee' ? normBox(d.x0, d.y0, d.x1, d.y1) : d?.kind === 'create' ? normBox(d.x0, d.y0, d.x1, d.y1) : null,
        connectorDraft: d?.kind === 'connector' ? { x1: d.x0, y1: d.y0, x2: d.x1, y2: d.y1 } : null,
        drawDraft: d?.kind === 'drawing' ? { points: d.points, color: penColorRef.current, strokeWidth: penWidthRef.current } : null,
      });
      // Live cursors, drawn in screen space.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      for (const p of peers) {
        if (!p.cursor) continue;
        const s = view.toScreen(p.cursor.x, p.cursor.y);
        if (s.x < -20 || s.y < -20 || s.x > view.width + 20 || s.y > view.height + 20) continue;
        drawCursor(ctx, s.x, s.y, p.user.color, p.user.name);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [store, view, editing, previewObjects]);

  useEffect(() => {
    const unsub = store.subscribe(requestDraw);
    const onAw = () => requestDraw();
    store.provider.awareness.on('change', onAw);
    const unsubView = view.subscribe(() => { requestDraw(); force((n) => n + 1); });
    return () => { unsub(); store.provider.awareness.off('change', onAw); unsubView(); };
  }, [store, view, requestDraw]);

  useEffect(() => { requestDraw(); store.setSelection(Array.from(selected)); }, [selected, store, requestDraw]);

  // ---- resize to container ----
  useEffect(() => {
    const el = wrapRef.current!;
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      view.width = r.width; view.height = r.height;
      const c = canvasRef.current!;
      c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
      c.style.width = `${r.width}px`; c.style.height = `${r.height}px`;
      requestDraw();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, requestDraw]);

  // ---- wheel: pan, ctrl/cmd + wheel (and trackpad pinch) zooms at the cursor ----
  useEffect(() => {
    const c = canvasRef.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) view.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.01));
      else {
        view.cam = { ...view.cam, x: view.cam.x + e.deltaX / view.cam.zoom, y: view.cam.y + e.deltaY / view.cam.zoom };
        view.changed();
      }
    };
    c.addEventListener('wheel', onWheel, { passive: false });
    return () => c.removeEventListener('wheel', onWheel);
  }, [view]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  };

  /** Selected objects + everything inside any selected frame move together. */
  const movingSet = (ids: Set<string>) => {
    const orig = new Map<string, { x: number; y: number }>();
    for (const id of ids) {
      const o = store.objects.get(id);
      if (!o || o.type === 'connector') continue;
      orig.set(id, { x: o.x, y: o.y });
      if (o.type === 'frame') {
        store.objects.forEach((c) => { if (c.id !== o.id && c.type !== 'connector' && contains(o, c)) orig.set(c.id, { x: c.x, y: c.y }); });
      }
    }
    return orig;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // The canvas never needs DOM focus: stop the browser's default mousedown focus change
    // (it would instantly blur a text editor we open below), and release any focused input
    // so keyboard shortcuts work after clicking the board.
    e.preventDefault();
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && !active.classList.contains('text-editor')) active.blur();
    if (editing) { setEditing(null); return; }
    (e.target as Element).setPointerCapture(e.pointerId);
    const { sx, sy } = local(e);
    const w = view.toWorld(sx, sy);
    if (e.button === 1 || e.button === 2 || tool === 'hand' || spaceDown.current || previewObjects) {
      dragRef.current = { kind: 'pan', sx, sy, cx: view.cam.x, cy: view.cam.y };
      return;
    }
    const objs = list();
    const map = byId();

    if (tool === 'select') {
      // Resize handle of a single selection?
      if (canEdit && selected.size === 1) {
        const o = store.objects.get([...selected][0]);
        if (o && o.type !== 'connector') {
          const hs = 10 / view.cam.zoom;
          const idx = handlePositions(o).findIndex(([hx, hy]) => Math.abs(w.x - hx) < hs && Math.abs(w.y - hy) < hs);
          if (idx >= 0) {
            store.stopCapturing();
            dragRef.current = { kind: 'resize', id: o.id, handle: idx, orig: { x: o.x, y: o.y, w: o.w, h: o.h } };
            return;
          }
        }
      }
      const hit = hitTest(objs, map, w.x, w.y, view.cam.zoom);
      if (hit) {
        let next = selected;
        if (e.shiftKey) {
          next = new Set(selected);
          if (next.has(hit.id)) next.delete(hit.id); else next.add(hit.id);
          setSelected(next);
        } else if (!selected.has(hit.id)) {
          next = new Set([hit.id]);
          setSelected(next);
        }
        if (canEdit) {
          store.stopCapturing();
          dragRef.current = { kind: 'move', wx: w.x, wy: w.y, orig: movingSet(next), moved: false };
        }
      } else {
        if (!e.shiftKey) setSelected(new Set());
        dragRef.current = { kind: 'marquee', x0: w.x, y0: w.y, x1: w.x, y1: w.y, base: e.shiftKey ? new Set(selected) : new Set() };
      }
      return;
    }

    if (!canEdit) return;
    if (tool === 'connector') {
      const hit = hitTest(objs, map, w.x, w.y, view.cam.zoom, { skipFrames: true });
      const from = hit && hit.type !== 'connector' ? hit : null;
      const c = from ? { x: from.x + from.w / 2, y: from.y + from.h / 2 } : w;
      dragRef.current = { kind: 'connector', from: from?.id ?? null, x0: c.x, y0: c.y, x1: w.x, y1: w.y };
      return;
    }
    if (tool === 'sticky' || tool === 'text') {
      const [dw, dh] = DEFAULT_SIZE[tool];
      const id = store.create({ type: tool, x: w.x - dw / 2, y: w.y - dh / 2, w: dw, h: dh });
      setSelected(new Set([id]));
      setTool('select');
      setEditing(id);
      return;
    }
    if (tool === 'draw') {
      dragRef.current = { kind: 'drawing', points: [w] };
      return;
    }
    dragRef.current = { kind: 'create', type: tool, x0: w.x, y0: w.y, x1: w.x, y1: w.y };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const { sx, sy } = local(e);
    const w = view.toWorld(sx, sy);
    const now = performance.now();
    if (!previewObjects && now - lastCursorSent.current > 40) { store.setCursor(w); lastCursorSent.current = now; }
    const d = dragRef.current;
    if (!d) return;
    switch (d.kind) {
      case 'pan':
        view.cam = { ...view.cam, x: d.cx - (sx - d.sx) / view.cam.zoom, y: d.cy - (sy - d.sy) / view.cam.zoom };
        view.changed();
        break;
      case 'move': {
        const dx = w.x - d.wx, dy = w.y - d.wy;
        if (!d.moved && Math.hypot(dx, dy) * view.cam.zoom < 3) return;
        d.moved = true;
        store.updateMany(Array.from(d.orig, ([id, p]) => [id, { x: Math.round(p.x + dx), y: Math.round(p.y + dy) }]));
        break;
      }
      case 'resize': {
        const o = d.orig;
        let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
        if (d.handle === 0 || d.handle === 2) x0 = Math.min(w.x, x1 - 20); else x1 = Math.max(w.x, x0 + 20);
        if (d.handle === 0 || d.handle === 1) y0 = Math.min(w.y, y1 - 20); else y1 = Math.max(w.y, y0 + 20);
        store.update(d.id, { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) });
        break;
      }
      case 'marquee': {
        d.x1 = w.x; d.y1 = w.y;
        const box = normBox(d.x0, d.y0, d.x1, d.y1);
        const next = new Set(d.base);
        for (const o of store.sorted) if (o.type !== 'connector' && o.type !== 'frame' && intersects(box, o)) next.add(o.id);
        // Frames only when fully enclosed, so dragging inside a frame selects its notes.
        for (const o of store.sorted) if (o.type === 'frame' && contains(box, o)) next.add(o.id);
        setSelected(next);
        requestDraw();
        break;
      }
      case 'create':
      case 'connector':
        d.x1 = w.x; d.y1 = w.y;
        requestDraw();
        break;
      case 'drawing': {
        const last = d.points[d.points.length - 1];
        // Sample by distance, not by event, so a slow stroke stays detailed and a fast
        // one doesn't bloat the point list -- and cap the total regardless.
        if (d.points.length < MAX_STROKE_POINTS && Math.hypot(w.x - last.x, w.y - last.y) >= 2 / view.cam.zoom) d.points.push(w);
        requestDraw();
        break;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    const { sx, sy } = local(e);
    const w = view.toWorld(sx, sy);
    if (d.kind === 'move' || d.kind === 'resize') store.stopCapturing();
    if (d.kind === 'create') {
      let box = normBox(d.x0, d.y0, d.x1, d.y1);
      if (box.w * view.cam.zoom < 8 || box.h * view.cam.zoom < 8) {
        const [dw, dh] = DEFAULT_SIZE[d.type];
        box = { x: d.x0 - dw / 2, y: d.y0 - dh / 2, w: dw, h: dh };
      }
      const id = store.create({ type: d.type, x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h), text: d.type === 'frame' ? 'Frame' : '' });
      setSelected(new Set([id]));
      setTool('select');
    }
    if (d.kind === 'drawing') {
      const box = boundsOf(d.points.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 })));
      // A tap with no real movement isn't a stroke -- drop it rather than leave a
      // same-size-as-cursor dot behind.
      if (box && d.points.length > 1 && (box.w > 1 || box.h > 1)) {
        const bw = Math.max(box.w, 1), bh = Math.max(box.h, 1);
        const points = d.points.flatMap((p) => [(p.x - box.x) / bw, (p.y - box.y) / bh]);
        const id = store.create({ type: 'draw', x: Math.round(box.x), y: Math.round(box.y), w: Math.round(bw), h: Math.round(bh), points, color: penColorRef.current, strokeWidth: penWidthRef.current });
        // Select it so the toolbar's color/stroke-width controls show up right away --
        // the tool itself stays on the pen (see below), so this just swaps which stroke
        // the controls apply to as soon as you draw the next one.
        setSelected(new Set([id]));
      }
      // Unlike the other shape tools, the pen stays active after a stroke: sketching is
      // naturally a multi-stroke gesture, so switching back to Select every time would
      // mean re-picking the pen before every line. Press V (or Escape) to stop drawing.
    }
    if (d.kind === 'connector') {
      const hit = hitTest(store.sorted, store.objects, w.x, w.y, view.cam.zoom, { skipFrames: true });
      const to = hit && hit.type !== 'connector' && hit.id !== d.from ? hit : null;
      if (!d.from && !to && Math.hypot(w.x - d.x0, w.y - d.y0) < 10) return;
      const id = store.create({
        type: 'connector', from: d.from, to: to?.id ?? null, text: '', color: DEFAULT_COLORS.connector,
        x: d.x0, y: d.y0, w: to ? 1 : w.x - d.x0, h: to ? 1 : w.y - d.y0,
      });
      setSelected(new Set([id]));
    }
    requestDraw();
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (!canEdit || previewObjects) return;
    const { sx, sy } = local(e);
    const w = view.toWorld(sx, sy);
    const hit = hitTest(store.sorted, store.objects, w.x, w.y, view.cam.zoom);
    if (hit) { setSelected(new Set([hit.id])); setEditing(hit.id); return; }
    const id = store.create({ type: 'sticky', x: w.x - 80, y: w.y - 60, w: 160, h: 120 });
    setSelected(new Set([id]));
    setEditing(id);
  };

  // ---- keyboard ----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.code === 'Space') { spaceDown.current = e.type === 'keydown'; return; }
      if (e.type !== 'keydown' || previewObjects) return;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') { e.preventDefault(); if (e.shiftKey) store.redo(); else store.undo(); return; }
      if (mod && key === 'y') { e.preventDefault(); store.redo(); return; }
      if (mod && key === 'a') { e.preventDefault(); setSelected(new Set(store.objects.keys())); return; }
      if (mod && key === 'c') { clipboard = [...selRef.current].map((id) => store.objects.get(id)!).filter(Boolean); return; }
      if (mod && (key === 'v' || key === 'd') && canEdit) {
        e.preventDefault();
        const src = key === 'd' ? [...selRef.current].map((id) => store.objects.get(id)!).filter(Boolean) : clipboard;
        if (!src.length) return;
        const ids = store.createMany(src.map((o) => ({ ...o, x: o.x + 30, y: o.y + 30, z: undefined })));
        setSelected(new Set(ids));
        return;
      }
      if ((key === 'delete' || key === 'backspace') && canEdit && selRef.current.size) {
        e.preventDefault(); store.remove(selRef.current); setSelected(new Set()); return;
      }
      if (key === 'escape') { setSelected(new Set()); setTool('select'); return; }
      if (key === 'enter' && canEdit && selRef.current.size === 1) { e.preventDefault(); setEditing([...selRef.current][0]); return; }
      if (key.startsWith('arrow') && canEdit && selRef.current.size) {
        e.preventDefault();
        const step = e.shiftKey ? 20 : 2;
        const dx = key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0;
        const dy = key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0;
        store.updateMany([...movingSet(selRef.current)].map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }]));
        return;
      }
      if (mod) {
        if (key === '=' || key === '+') { e.preventDefault(); view.zoomAt(view.width / 2, view.height / 2, 1.2); }
        if (key === '-') { e.preventDefault(); view.zoomAt(view.width / 2, view.height / 2, 1 / 1.2); }
        if (key === '0') { e.preventDefault(); view.fit(store.sorted); }
        return;
      }
      const tools: Record<string, Tool> = { v: 'select', h: 'hand', s: 'sticky', r: 'rect', o: 'ellipse', t: 'text', c: 'connector', f: 'frame', p: 'draw' };
      if (tools[key] && (canEdit || key === 'v' || key === 'h')) setTool(tools[key]);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); };
  }, [store, view, canEdit, setSelected, setTool, previewObjects]);

  const editObj = editing ? store.objects.get(editing) : null;
  useEffect(() => { if (editing && !store.objects.has(editing)) setEditing(null); });

  const cursor = previewObjects || tool === 'hand' ? 'grab' : tool === 'select' ? 'default' : 'crosshair';

  return (
    <div ref={wrapRef} className="canvas-wrap" onContextMenu={(e) => e.preventDefault()}>
      <canvas
        ref={canvasRef}
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => store.setCursor(null)}
        onDoubleClick={onDoubleClick}
        data-testid="board-canvas"
      />
      {editObj && <TextEditor obj={editObj} view={view} onChange={(text) => store.update(editObj.id, { text })} onDone={() => { store.stopCapturing(); setEditing(null); }} />}
      {!previewObjects && selected.size === 1 && onOpenComments && !editing && (() => {
        const o = store.objects.get([...selected][0]);
        if (!o || o.type === 'connector') return null;
        const s = view.toScreen(o.x + o.w, o.y);
        return <button className="obj-comment-btn" style={{ left: s.x + 14, top: s.y - 14 }} onClick={() => onOpenComments(o.id)} title="Comment on this object">💬</button>;
      })()}
    </div>
  );
}

function TextEditor({ obj, view, onChange, onDone }: { obj: Obj; view: ViewState; onChange: (t: string) => void; onDone: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const opened = useRef(0);
  useEffect(() => {
    opened.current = performance.now();
    const t = ref.current!;
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
  }, [obj.id]);
  const s = view.toScreen(obj.x, obj.y);
  const z = view.cam.zoom;
  const isFrame = obj.type === 'frame';
  const isConnector = obj.type === 'connector';
  const pad = obj.type === 'sticky' ? 12 : obj.type === 'text' ? 0 : 10;
  const style: React.CSSProperties = isConnector
    ? { left: view.width / 2 - 120, top: 80, width: 240, height: 34, fontSize: 14, background: '#fff', border: '1px solid #c7d2fe', padding: 6 }
    : {
      left: s.x, top: s.y, width: obj.w * z, height: isFrame ? 40 * z : Math.max(obj.h, 30) * z,
      fontSize: fontSizeOf(obj) * z, lineHeight: 1.3, padding: pad * z,
      textAlign: obj.textAlign ?? (obj.type === 'rect' || obj.type === 'ellipse' ? 'center' : 'left'),
      fontWeight: isFrame ? 600 : 400,
      fontFamily: obj.type === 'text' ? fontStack(obj.fontFamily) : undefined,
    };
  return (
    <textarea
      ref={ref}
      className="text-editor"
      style={style}
      defaultValue={obj.text}
      placeholder={isConnector ? 'Connector label' : 'Type…'}
      onChange={(e) => onChange(e.target.value)}
      onBlur={(e) => {
        // A blur in the same instant the editor opened is the creating click itself: keep editing.
        if (performance.now() - opened.current < 150) { e.target.focus(); return; }
        onDone();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); onDone(); }
        if (e.key === 'Enter' && (isFrame || isConnector)) { e.preventDefault(); onDone(); }
        e.stopPropagation();
      }}
    />
  );
}

function drawCursor(ctx: CanvasRenderingContext2D, x: number, y: number, color: string, name: string) {
  ctx.fillStyle = color;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, y); ctx.lineTo(x, y + 17); ctx.lineTo(x + 4.5, y + 13); ctx.lineTo(x + 8, y + 20);
  ctx.lineTo(x + 10.5, y + 19); ctx.lineTo(x + 7.5, y + 12); ctx.lineTo(x + 13, y + 12); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.font = '600 12px Inter, system-ui, sans-serif';
  const tw = ctx.measureText(name).width;
  ctx.beginPath();
  ctx.roundRect(x + 12, y + 18, tw + 12, 20, 6);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(name, x + 18, y + 28.5);
}

function normBox(x0: number, y0: number, x1: number, y1: number): Box {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}
const intersects = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
export { boundsOf };
