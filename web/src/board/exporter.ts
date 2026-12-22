import { jsPDF } from 'jspdf';
import type { Obj } from './types';
import { boundsOf, connectorPoints, drawScene, fontSizeOf, wrapText } from './render';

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

/** True vector export: every object becomes SVG elements (text stays selectable). */
export function toSVG(list: Obj[], byId: Map<string, Obj>) {
  const b = contentBounds(list, byId);
  const parts: string[] = [];
  const text = (o: Obj, x: number, y: number, w: number, h: number, align: 'start' | 'middle', bold = false) => {
    if (!o.text) return '';
    const fs = fontSizeOf(o);
    const lines = wrapText(o.text, w, fs, bold);
    const lh = fs * 1.3;
    const max = o.type === 'text' ? lines.length : Math.max(1, Math.floor(h / lh));
    const shown = lines.slice(0, max);
    const y0 = align === 'middle' ? y + Math.max(0, (h - shown.length * lh) / 2) : y;
    const tx = align === 'middle' ? x + w / 2 : x;
    return `<text font-family="Inter, system-ui, sans-serif" font-size="${fs}" ${bold ? 'font-weight="600"' : ''} fill="#0F172A" text-anchor="${align}">` +
      shown.map((l, i) => `<tspan x="${tx}" y="${y0 + i * lh + fs}">${esc(l)}</tspan>`).join('') + '</text>';
  };
  for (const o of list) {
    switch (o.type) {
      case 'frame':
        parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="10" fill="${o.color || '#F8FAFC'}" stroke="#CBD5E1" stroke-width="1.5"/>`);
        parts.push(text(o, o.x + 14, o.y + 12, o.w - 28, 40, 'start', true)); break;
      case 'sticky':
        parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${o.color || '#FFE58A'}"/>`);
        parts.push(text(o, o.x + 12, o.y + 12, o.w - 24, o.h - 24, 'start')); break;
      case 'rect':
        parts.push(`<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="8" fill="${o.color || '#DCEBFF'}" stroke="#64748B" stroke-width="1.5"/>`);
        parts.push(text(o, o.x + 10, o.y + 8, o.w - 20, o.h - 16, 'middle')); break;
      case 'ellipse':
        parts.push(`<ellipse cx="${o.x + o.w / 2}" cy="${o.y + o.h / 2}" rx="${o.w / 2}" ry="${o.h / 2}" fill="${o.color || '#E3F7E8'}" stroke="#64748B" stroke-width="1.5"/>`);
        parts.push(text(o, o.x + o.w * 0.15, o.y + o.h * 0.15, o.w * 0.7, o.h * 0.7, 'middle')); break;
      case 'text':
        parts.push(text(o, o.x, o.y, o.w, o.h, 'start')); break;
      case 'connector': {
        const p = connectorPoints(o, byId);
        if (!p) break;
        const color = o.color && o.color !== 'transparent' ? o.color : '#475569';
        parts.push(`<line x1="${p.x1}" y1="${p.y1}" x2="${p.x2}" y2="${p.y2}" stroke="${color}" stroke-width="1.75" marker-end="url(#arrow)"/>`);
        if (o.text) parts.push(`<text x="${(p.x1 + p.x2) / 2}" y="${(p.y1 + p.y2) / 2 + 4}" font-family="Inter, system-ui, sans-serif" font-size="12" text-anchor="middle" fill="#334155" paint-order="stroke" stroke="#fff" stroke-width="4">${esc(o.text)}</text>`);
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
