import type { Obj, ObjType } from './types';

type T = Partial<Obj> & { type: ObjType };
export interface Template { id: string; name: string; description: string; build: () => T[] }

const frame = (x: number, y: number, w: number, h: number, text: string, color: string, z = 0): T =>
  ({ type: 'frame', x, y, w, h, text, color, z: -1_000_000 + Date.now() / 1e7 + z });
const sticky = (x: number, y: number, text: string, color = '#FFE58A'): T => ({ type: 'sticky', x, y, w: 160, h: 120, text, color });

export const TEMPLATES: Template[] = [
  {
    id: 'retro', name: 'Retrospective', description: 'Went well / To improve / Action items',
    build: () => {
      const cols = [
        { t: 'Went well 🎉', c: '#ECFDF5', s: '#BBF7D0', ex: 'Shipped the release on time' },
        { t: 'To improve 🔧', c: '#FFF7ED', s: '#FED7AA', ex: 'Too many context switches' },
        { t: 'Action items ✅', c: '#EEF2FF', s: '#C7D2FE', ex: 'Owner: write the runbook' },
      ];
      const out: T[] = [{ type: 'text', x: 0, y: -80, w: 900, h: 50, text: 'Sprint retrospective', fontSize: 30 }];
      cols.forEach((col, i) => {
        out.push(frame(i * 400, 0, 380, 620, col.t, col.c, i));
        out.push(sticky(i * 400 + 20, 70, col.ex, col.s));
        out.push(sticky(i * 400 + 200, 70, '', col.s));
      });
      return out;
    },
  },
  {
    id: 'journey', name: 'User journey', description: 'Stages × actions, thoughts, pain points',
    build: () => {
      const stages = ['Discover', 'Sign up', 'Onboard', 'Use', 'Renew'];
      const rows = [{ t: 'Actions', c: '#BFDBFE' }, { t: 'Thoughts & feelings', c: '#FFE58A' }, { t: 'Pain points', c: '#FBCFE8' }, { t: 'Opportunities', c: '#BBF7D0' }];
      const out: T[] = [{ type: 'text', x: 0, y: -80, w: 900, h: 50, text: 'User journey map', fontSize: 30 }];
      stages.forEach((s, i) => {
        out.push(frame(180 + i * 220, 0, 200, 60 + rows.length * 150, s, '#F8FAFC', i));
      });
      rows.forEach((r, j) => {
        out.push({ type: 'text', x: 0, y: 70 + j * 150, w: 170, h: 60, text: r.t, fontSize: 16 });
        stages.forEach((_, i) => out.push({ ...sticky(200 + i * 220, 60 + j * 150, ''), color: r.c }));
      });
      return out;
    },
  },
  {
    id: 'brainstorm', name: 'Brainstorm', description: 'Central question with idea clusters',
    build: () => {
      const out: T[] = [{ id: 'q', type: 'ellipse', x: 300, y: 220, w: 260, h: 140, text: 'What should we build next?', color: '#E0E7FF', fontSize: 18 }];
      const pos = [[0, 0], [620, 0], [0, 440], [620, 440], [310, -200], [310, 620]];
      pos.forEach(([x, y], i) => {
        out.push({ ...sticky(x + 40, y + 20, ''), id: `s${i}`, color: ['#FFE58A', '#FBCFE8', '#BFDBFE', '#BBF7D0', '#FED7AA', '#DDD6FE'][i] });
        out.push({ type: 'connector', from: 'q', to: `s${i}`, text: '', x: 0, y: 0, w: 1, h: 1 });
      });
      return out;
    },
  },
  {
    id: 'sysdesign', name: 'System design', description: 'Starter boxes for an architecture review',
    build: () => [
      { id: 'c', type: 'rect', x: 0, y: 100, w: 170, h: 80, text: 'Web client', color: '#E0E7FF' },
      { id: 'a', type: 'rect', x: 280, y: 100, w: 170, h: 80, text: 'API service', color: '#DCEBFF' },
      { id: 'd', type: 'ellipse', x: 560, y: 100, w: 170, h: 90, text: 'Database', color: '#DCFCE7' },
      { type: 'connector', from: 'c', to: 'a', text: 'HTTPS', x: 0, y: 0, w: 1, h: 1 },
      { type: 'connector', from: 'a', to: 'd', text: 'SQL', x: 0, y: 0, w: 1, h: 1 },
    ],
  },
];

/** Offset a template so its top-left lands at (x, y). */
export function placeTemplate(t: Template, x: number, y: number): T[] {
  const items = t.build();
  const boxes = items.filter((i) => i.type !== 'connector');
  const minX = Math.min(...boxes.map((i) => i.x ?? 0)), minY = Math.min(...boxes.map((i) => i.y ?? 0));
  return items.map((i) => (i.type === 'connector' ? i : { ...i, x: (i.x ?? 0) - minX + x, y: (i.y ?? 0) - minY + y }));
}
