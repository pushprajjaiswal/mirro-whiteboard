import { jsPDF } from 'jspdf';
import type { Obj } from './types';
import { fontStack } from './types';
import { boundsOf, connectorPoints, drawPoints, drawScene, fontSizeOf, wrapText } from './render';

const PAD = 40;

function contentBounds(list: Obj[], byId: Map<string, Obj>) {
  const boxes = list.filter((o) => o.type !== 'connector');
  return boundsOf(boxes.length ? boxes : list) ?? { x: 0, y: 0, w: 100, h: 100 };
  void byId;
}

/** Render the whole board (or a selection) to an offscreen canvas with the same renderer as the screen. */
export function renderToCanvas(list: Obj[], byId: Map<string, Obj>, maxSide = 8000) {
  const b = contentBounds(list, byId);
  const w = b.w + PAD * 2, h = b.h + PAD * 2;
  const scale = Math.min(2, maxSide / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.ceil(w * scale); c.height = Math.ceil(h * scale);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  // Renderer draws in CSS px * dpr; use dpr = scale and a camera at the content origin.
  drawScene(ctx, list, byId, { x: b.x - PAD, y: b.y - PAD, zoom: 1 }, w, h, scale, {
    selected: new Set(), remoteSel: new Map(), editingId: null, commentCounts: {}, showGrid: false,
  });
  // drawScene clears with transparent; paint white behind it.
  ctx.globalCompositeOperation = 'destination-over';
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.globalCompositeOperation = 'source-over';
  return { canvas: c, width: w, height: h };
}

function download(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}

export function exportPNG(list: Obj[], byId: Map<string, Obj>, name: string) {
  const { canvas } = renderToCanvas(list, byId);
  canvas.toBlob((blob) => { if (blob) { const u = URL.createObjectURL(blob); download(u, `${name}.png`); setTimeout(() => URL.revokeObjectURL(u), 5000); } }, 'image/png');
}

export function exportPDF(list: Obj[], byId: Map<string, Obj>, name: string) {
  const { canvas, width, height } = renderToCanvas(list, byId, 5000);
  const pdf = new jsPDF({ orientation: width > height ? 'landscape' : 'portrait', unit: 'px', format: [width, height], hotfixes: ['px_scaling'] });
  pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, width, height);
  pdf.save(`${name}.pdf`);
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Coordinates/sizes end up in SVG attributes too; a field written directly into the
// Yjs doc (bypassing the REST validation) isn't guaranteed to still be a number, so
// force one here rather than trust the type system at the export boundary.
const num = (n: unknown) => (Number.isFinite(n) ? (n as number) : 0);

/** True vector export: every object becomes SVG elements (text stays selectable). */
export function toSVG(list: Obj[], byId: Map<string, Obj>) {
  const b = contentBounds(list, byId);
  const parts: string[] = [];
  const text = (o: Obj, x: number, y: number, w: number, h: number, align: 'start' | 'middle' | 'end', bold = false) => {
    if (!o.text) return '';
    const fs = fontSizeOf(o);
    const lines = wrapText(o.text, w, fs, bold, o.fontFamily);
    const lh = fs * 1.3;
    const max = o.type === 'text' ? lines.length : Math.max(1, Math.floor(h / lh));
    const shown = lines.slice(0, max);
    const y0 = align === 'middle' ? y + Math.max(0, (h - shown.length * lh) / 2) : y;
    const tx = align === 'middle' ? x + w / 2 : align === 'end' ? x + w : x;
    return `<text font-family="${esc(fontStack(o.fontFamily))}" font-size="${fs}" ${bold ? 'font-weight="600"' : ''} fill="#0F172A" text-anchor="${align}">` +
      shown.map((l, i) => `<tspan x="${tx}" y="${y0 + i * lh + fs}">${esc(l)}</tspan>`).join('') + '</text>';
  };
  for (const o of list) {
    const x = num(o.x), y = num(o.y), w = num(o.w), h = num(o.h);
    switch (o.type) {
      case 'frame':
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${esc(o.color || '#F8FAFC')}" stroke="#CBD5E1" stroke-width="1.5"/>`);
        parts.push(text(o, x + 14, y + 12, w - 28, 40, 'start', true)); break;
      case 'sticky':
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${esc(o.color || '#FFE58A')}"/>`);
        parts.push(text(o, x + 12, y + 12, w - 24, h - 24, 'start')); break;
      case 'rect':
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="${esc(o.color || '#DCEBFF')}" stroke="#64748B" stroke-width="1.5"/>`);
        parts.push(text(o, x + 10, y + 8, w - 20, h - 16, 'middle')); break;
      case 'ellipse':
        parts.push(`<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${esc(o.color || '#E3F7E8')}" stroke="#64748B" stroke-width="1.5"/>`);
        parts.push(text(o, x + w * 0.15, y + h * 0.15, w * 0.7, h * 0.7, 'middle')); break;
      case 'text':
        parts.push(text(o, x, y, w, h, o.textAlign === 'right' ? 'end' : o.textAlign === 'center' ? 'middle' : 'start')); break;
      case 'draw': {
        const pts = drawPoints(o);
        if (pts.length < 2) break;
        const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${num(p.x)} ${num(p.y)}`).join(' ');
        parts.push(`<path d="${d}" fill="none" stroke="${esc(o.color || '#1E293B')}" stroke-width="${num(o.strokeWidth) || 2}" stroke-linecap="round" stroke-linejoin="round"/>`);
        break;
      }
      case 'connector': {
        const p = connectorPoints(o, byId);
        if (!p) break;
        const color = o.color && o.color !== 'transparent' ? o.color : '#475569';
        parts.push(`<line x1="${num(p.x1)}" y1="${num(p.y1)}" x2="${num(p.x2)}" y2="${num(p.y2)}" stroke="${esc(color)}" stroke-width="1.75" marker-end="url(#arrow)"/>`);
        if (o.text) parts.push(`<text x="${(num(p.x1) + num(p.x2)) / 2}" y="${(num(p.y1) + num(p.y2)) / 2 + 4}" font-family="Inter, system-ui, sans-serif" font-size="12" text-anchor="middle" fill="#334155" paint-order="stroke" stroke="#fff" stroke-width="4">${esc(o.text)}</text>`);
        break;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.x - PAD} ${b.y - PAD} ${b.w + PAD * 2} ${b.h + PAD * 2}" width="${b.w + PAD * 2}" height="${b.h + PAD * 2}">` +
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#475569"/></marker></defs>` +
    `<rect x="${b.x - PAD}" y="${b.y - PAD}" width="${b.w + PAD * 2}" height="${b.h + PAD * 2}" fill="#fff"/>${parts.join('')}</svg>`;
}

export function exportSVG(list: Obj[], byId: Map<string, Obj>, name: string) {
  const url = URL.createObjectURL(new Blob([toSVG(list, byId)], { type: 'image/svg+xml' }));
  download(url, `${name}.svg`);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
