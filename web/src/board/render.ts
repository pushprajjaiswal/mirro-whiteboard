import type { Camera, FontFamily, Obj } from './types';
import { fontStack } from './types';

/**
 * Immediate-mode canvas renderer. Each frame we walk the z-sorted object list once,
 * skip anything outside the viewport, and draw the rest. Wrapped text lines are cached
 * per (text, width, font) so the expensive measureText work happens once per edit, not
 * once per frame. At low zoom text is replaced by grey bars (level of detail), which
 * keeps panning smooth on boards with thousands of objects.
 */
const FONT = fontStack('normal');
const measureCtx = document.createElement('canvas').getContext('2d')!;
const wrapCache = new Map<string, string[]>();

export function wrapText(text: string, maxWidth: number, fontSize: number, bold = false, family?: FontFamily): string[] {
  const key = `${family ?? ''}|${fontSize}|${bold ? 1 : 0}|${Math.round(maxWidth)}|${text}`;
  const hit = wrapCache.get(key);
  if (hit) return hit;
  measureCtx.font = `${bold ? '600 ' : ''}${fontSize}px ${fontStack(family)}`;
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    const words = para.split(/(\s+)/);
    let line = '';
    for (const w of words) {
      const test = line + w;
      if (measureCtx.measureText(test).width > maxWidth && line.trim()) {
        lines.push(line.trimEnd());
        line = w.trimStart();
        // Break very long words.
        while (measureCtx.measureText(line).width > maxWidth && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && measureCtx.measureText(line.slice(0, cut)).width > maxWidth) cut--;
          lines.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else line = test;
    }
    lines.push(line);
  }
  if (wrapCache.size > 20000) wrapCache.clear();
  wrapCache.set(key, lines);
  return lines;
}

export const fontSizeOf = (o: Obj) => o.fontSize ?? (o.type === 'text' ? 18 : o.type === 'frame' ? 16 : 14);

export interface Box { x: number; y: number; w: number; h: number }
export const center = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/** Where the line from the box centre towards (tx, ty) leaves the shape. */
export function clipToShape(o: Obj, tx: number, ty: number) {
  const c = center(o);
  const dx = tx - c.x, dy = ty - c.y;
  if (dx === 0 && dy === 0) return c;
  if (o.type === 'ellipse') {
    const a = o.w / 2, b = o.h / 2;
    const t = 1 / Math.sqrt((dx * dx) / (a * a) + (dy * dy) / (b * b));
    return { x: c.x + dx * t, y: c.y + dy * t };
  }
  const sx = dx !== 0 ? (o.w / 2) / Math.abs(dx) : Infinity;
  const sy = dy !== 0 ? (o.h / 2) / Math.abs(dy) : Infinity;
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

export function connectorPoints(c: Obj, objects: Map<string, Obj>) {
  const a = c.from ? objects.get(c.from) : undefined;
  const b = c.to ? objects.get(c.to) : undefined;
  if ((c.from && !a) || (c.to && !b)) return null;
  const pa = a ? center(a) : { x: c.x, y: c.y };
  const pb = b ? center(b) : { x: c.x + c.w, y: c.y + c.h };
  const p1 = a ? clipToShape(a, pb.x, pb.y) : pa;
  const p2 = b ? clipToShape(b, pa.x, pa.y) : pb;
  return { x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export interface RenderOpts {
  selected: Set<string>;
  remoteSel: Map<string, string>;
  editingId: string | null;
  commentCounts: Record<string, number>;
  hoverId?: string | null;
  connectorDraft?: { x1: number; y1: number; x2: number; y2: number } | null;
  marquee?: Box | null;
  showGrid?: boolean;
  /** In-progress freehand stroke, in world space, not yet committed to the store. */
  drawDraft?: { points: { x: number; y: number }[]; color: string; strokeWidth: number } | null;
}

export function drawScene(
  ctx: CanvasRenderingContext2D, list: Obj[], byId: Map<string, Obj>, cam: Camera,
  width: number, height: number, dpr: number, opts: RenderOpts,
) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  if (opts.showGrid !== false) drawGrid(ctx, cam, width, height);

  ctx.setTransform(dpr * cam.zoom, 0, 0, dpr * cam.zoom, -cam.x * cam.zoom * dpr, -cam.y * cam.zoom * dpr);
  const vx0 = cam.x, vy0 = cam.y, vx1 = cam.x + width / cam.zoom, vy1 = cam.y + height / cam.zoom;
  const lod = cam.zoom < 0.35; // low detail when zoomed far out
  let visible = 0;
  for (const o of list) {
    if (o.type === 'connector') {
      const p = connectorPoints(o, byId);
      if (!p) continue;
      if (Math.max(p.x1, p.x2) < vx0 || Math.min(p.x1, p.x2) > vx1 || Math.max(p.y1, p.y2) < vy0 || Math.min(p.y1, p.y2) > vy1) continue;
      drawConnector(ctx, o, p, cam.zoom, lod, opts.selected.has(o.id));
      continue;
    }
    if (o.x > vx1 || o.y > vy1 || o.x + o.w < vx0 || o.y + o.h < vy0) continue;
    visible++;
    drawObject(ctx, o, cam.zoom, lod && visible > 0, o.id === opts.editingId);
  }

  if (opts.drawDraft) strokePath(ctx, opts.drawDraft.points, opts.drawDraft.color, opts.drawDraft.strokeWidth, cam.zoom);

  if (opts.connectorDraft) {
    const d = opts.connectorDraft;
    ctx.strokeStyle = '#4F46E5';
    ctx.lineWidth = 2 / cam.zoom;
    ctx.setLineDash([6 / cam.zoom, 4 / cam.zoom]);
    ctx.beginPath(); ctx.moveTo(d.x1, d.y1); ctx.lineTo(d.x2, d.y2); ctx.stroke();
    ctx.setLineDash([]);
  }

  // Remote selections in each collaborator's colour.
  ctx.lineWidth = 2 / cam.zoom;
  opts.remoteSel.forEach((color, id) => {
    const o = byId.get(id);
    if (!o || o.type === 'connector' || opts.selected.has(id)) return;
    ctx.strokeStyle = color;
    ctx.strokeRect(o.x - 3 / cam.zoom, o.y - 3 / cam.zoom, o.w + 6 / cam.zoom, o.h + 6 / cam.zoom);
  });

  // Comment badges.
  for (const [id, n] of Object.entries(opts.commentCounts)) {
    const o = byId.get(id);
    if (!o || !n || o.type === 'connector') continue;
    const r = 10 / cam.zoom;
    const bx = o.x + o.w, by = o.y;
    if (bx < vx0 || bx > vx1 || by < vy0 || by > vy1) continue;
    ctx.fillStyle = '#4F46E5';
    ctx.beginPath(); ctx.arc(bx, by, r, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = `600 ${11 / cam.zoom}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(String(n), bx, by + 0.5 / cam.zoom);
  }

  // Local selection with resize handles.
  ctx.lineWidth = 1.5 / cam.zoom;
  ctx.strokeStyle = '#4F46E5';
  const sel = Array.from(opts.selected).map((id) => byId.get(id)).filter((o): o is Obj => !!o && o.type !== 'connector');
  for (const o of sel) ctx.strokeRect(o.x, o.y, o.w, o.h);
  if (sel.length === 1) {
    const o = sel[0];
    const hs = 8 / cam.zoom;
    ctx.fillStyle = '#fff';
    for (const [hx, hy] of handlePositions(o)) {
      ctx.fillRect(hx - hs / 2, hy - hs / 2, hs, hs);
      ctx.strokeRect(hx - hs / 2, hy - hs / 2, hs, hs);
    }
  }

  if (opts.marquee) {
    const m = opts.marquee;
    ctx.fillStyle = 'rgba(79,70,229,0.08)';
    ctx.strokeStyle = 'rgba(79,70,229,0.6)';
    ctx.lineWidth = 1 / cam.zoom;
    ctx.fillRect(m.x, m.y, m.w, m.h);
    ctx.strokeRect(m.x, m.y, m.w, m.h);
  }
}

export function handlePositions(o: Box): [number, number][] {
  return [[o.x, o.y], [o.x + o.w, o.y], [o.x, o.y + o.h], [o.x + o.w, o.y + o.h]];
}

function drawGrid(ctx: CanvasRenderingContext2D, cam: Camera, width: number, height: number) {
  let step = 40 * cam.zoom;
  while (step < 16) step *= 4;
  const ox = (-cam.x * cam.zoom) % step;
  const oy = (-cam.y * cam.zoom) % step;
  ctx.fillStyle = '#D6DAE1';
  for (let x = ox; x < width; x += step) for (let y = oy; y < height; y += step) ctx.fillRect(x, y, 1.5, 1.5);
}

/** A smoothed line through world-space points, quadratic-curved through each pair so a
 * freehand stroke doesn't look like a jagged polyline. */
function strokePath(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], color: string, strokeWidth: number, zoom: number) {
  if (pts.length < 2) return;
  ctx.strokeStyle = color;
  ctx.lineWidth = strokeWidth / Math.max(zoom, 0.2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
  ctx.stroke();
}

export function drawPoints(o: Obj): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  const p = o.points ?? [];
  for (let i = 0; i + 1 < p.length; i += 2) pts.push({ x: o.x + p[i] * o.w, y: o.y + p[i + 1] * o.h });
  return pts;
}

export function drawObject(ctx: CanvasRenderingContext2D, o: Obj, zoom: number, lod: boolean, editing: boolean) {
  const fs = fontSizeOf(o);
  switch (o.type) {
    case 'draw': {
      strokePath(ctx, drawPoints(o), o.color || '#1E293B', o.strokeWidth ?? 2, zoom);
      return;
    }
    case 'frame': {
      ctx.fillStyle = o.color || '#F8FAFC';
      roundRect(ctx, o.x, o.y, o.w, o.h, 10);
      ctx.fill();
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1.5 / Math.max(zoom, 0.2);
      ctx.stroke();
      if (!editing) drawLabel(ctx, o.text || 'Frame', o.x + 14, o.y + 12, o.w - 28, 40, fs, zoom, lod, 'left', true, '#334155');
      return;
    }
    case 'sticky': {
      if (!lod) {
        ctx.fillStyle = 'rgba(15,23,42,0.08)';
        ctx.fillRect(o.x + 2, o.y + 4, o.w, o.h);
      }
      ctx.fillStyle = o.color || '#FFE58A';
      ctx.fillRect(o.x, o.y, o.w, o.h);
      if (!editing) drawLabel(ctx, o.text, o.x + 12, o.y + 12, o.w - 24, o.h - 24, fs, zoom, lod, 'left', false, '#1E293B');
      return;
    }
    case 'rect': {
      ctx.fillStyle = o.color || '#DCEBFF';
      roundRect(ctx, o.x, o.y, o.w, o.h, 8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(15,23,42,0.35)';
      ctx.lineWidth = 1.5 / Math.max(zoom, 0.5);
      ctx.stroke();
      if (!editing) drawLabel(ctx, o.text, o.x + 10, o.y + 8, o.w - 20, o.h - 16, fs, zoom, lod, 'center', false, '#0F172A');
      return;
    }
    case 'ellipse': {
      ctx.fillStyle = o.color || '#E3F7E8';
      ctx.beginPath();
      ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(15,23,42,0.35)';
      ctx.lineWidth = 1.5 / Math.max(zoom, 0.5);
      ctx.stroke();
      if (!editing) drawLabel(ctx, o.text, o.x + o.w * 0.15, o.y + o.h * 0.15, o.w * 0.7, o.h * 0.7, fs, zoom, lod, 'center', false, '#0F172A');
      return;
    }
    case 'text': {
      if (o.color && o.color !== 'transparent') { ctx.fillStyle = o.color; ctx.fillRect(o.x, o.y, o.w, o.h); }
      if (!editing) drawLabel(ctx, o.text || 'Text', o.x, o.y, o.w, o.h, fs, zoom, lod, o.textAlign || 'left', false, o.text ? '#0F172A' : '#94A3B8', true, o.fontFamily);
      return;
    }
  }
}

function drawLabel(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, w: number, h: number, fs: number,
  zoom: number, lod: boolean, align: 'left' | 'center' | 'right', bold: boolean, color: string, noClip = false,
  family?: FontFamily,
) {
  if (!text || w <= 4) return;
  const lines = wrapText(text, w, fs, bold, family);
  const lh = fs * 1.3;
  const maxLines = noClip ? lines.length : Math.max(1, Math.floor(h / lh));
  const shown = lines.slice(0, maxLines);
  const total = shown.length * lh;
  const startY = align === 'center' ? y + Math.max(0, (h - total) / 2) : y;
  const boxForLine = (lw: number) => (align === 'center' ? x + (w - lw) / 2 : align === 'right' ? x + w - lw : x);
  if (lod || fs * zoom < 4) {
    ctx.fillStyle = 'rgba(15,23,42,0.18)';
    shown.forEach((l, i) => {
      if (!l) return;
      const lw = Math.min(w, l.length * fs * 0.5);
      ctx.fillRect(boxForLine(lw), startY + i * lh + fs * 0.25, lw, fs * 0.55);
    });
    return;
  }
  ctx.fillStyle = color;
  ctx.font = `${bold ? '600 ' : ''}${fs}px ${fontStack(family)}`;
  ctx.textBaseline = 'top';
  ctx.textAlign = align;
  const tx = align === 'center' ? x + w / 2 : align === 'right' ? x + w : x;
  shown.forEach((l, i) => {
    let s = l;
    if (i === maxLines - 1 && lines.length > maxLines) s = `${l.slice(0, Math.max(0, l.length - 1))}…`;
    ctx.fillText(s, tx, startY + i * lh);
  });
  ctx.textAlign = 'left';
}

function drawConnector(ctx: CanvasRenderingContext2D, o: Obj, p: { x1: number; y1: number; x2: number; y2: number }, zoom: number, lod: boolean, selected: boolean) {
  const color = selected ? '#4F46E5' : o.color && o.color !== 'transparent' ? o.color : '#475569';
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = (selected ? 2.5 : 1.75) / Math.min(1, Math.max(zoom, 0.3));
  ctx.beginPath(); ctx.moveTo(p.x1, p.y1); ctx.lineTo(p.x2, p.y2); ctx.stroke();
  const ang = Math.atan2(p.y2 - p.y1, p.x2 - p.x1);
  const ah = 12;
  ctx.beginPath();
  ctx.moveTo(p.x2, p.y2);
  ctx.lineTo(p.x2 - ah * Math.cos(ang - 0.4), p.y2 - ah * Math.sin(ang - 0.4));
  ctx.lineTo(p.x2 - ah * Math.cos(ang + 0.4), p.y2 - ah * Math.sin(ang + 0.4));
  ctx.closePath(); ctx.fill();
  if (o.text && !lod) {
    const mx = (p.x1 + p.x2) / 2, my = (p.y1 + p.y2) / 2;
    ctx.font = `12px ${FONT}`;
    const tw = ctx.measureText(o.text).width;
    ctx.fillStyle = '#fff';
    ctx.fillRect(mx - tw / 2 - 4, my - 9, tw + 8, 18);
    ctx.fillStyle = '#334155';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(o.text, mx, my);
    ctx.textAlign = 'left';
  }
}

// ---------------- hit testing ----------------
function distToSegment(px: number, py: number, p: { x1: number; y1: number; x2: number; y2: number }) {
  const dx = p.x2 - p.x1, dy = p.y2 - p.y1;
  const len = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((px - p.x1) * dx + (py - p.y1) * dy) / len));
  return Math.hypot(px - (p.x1 + t * dx), py - (p.y1 + t * dy));
}

/** Topmost object under a world point. Frames are only "hit" when nothing above them is. */
export function hitTest(list: Obj[], byId: Map<string, Obj>, x: number, y: number, zoom: number, opts: { skipFrames?: boolean } = {}): Obj | null {
  for (let i = list.length - 1; i >= 0; i--) {
    const o = list[i];
    if (o.type === 'connector') {
      const p = connectorPoints(o, byId);
      if (p && distToSegment(x, y, p) < 8 / zoom) return o;
      continue;
    }
    if (o.type === 'frame' && opts.skipFrames) continue;
    if (x >= o.x && x <= o.x + o.w && y >= o.y && y <= o.y + o.h) return o;
  }
  return null;
}

export function boundsOf(list: Box[]): Box | null {
  if (!list.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const o of list) { x0 = Math.min(x0, o.x); y0 = Math.min(y0, o.y); x1 = Math.max(x1, o.x + o.w); y1 = Math.max(y1, o.y + o.h); }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const contains = (outer: Box, inner: Box) =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
