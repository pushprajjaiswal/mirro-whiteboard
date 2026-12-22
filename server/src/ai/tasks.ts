import { randomUUID } from 'node:crypto';
import { aiAvailable, llmJson } from './llm.js';
import { clusterFallback, critiqueFallback, diagramFallback, summaryFallback } from './fallback.js';
import type { AiEdit, BoardItem, ClusterResult, CritiqueResult, DiagramSpec, SummaryResult } from './types.js';

export type Progress = (pct: number, message: string) => Promise<void>;

const STICKY_W = 160, STICKY_H = 120, GAP = 20, HEADER = 56;
const now = () => Date.now() / 1e3;

/** Call the model, but never let a model problem fail the whole job. */
async function withModel<T>(progress: Progress, call: () => Promise<T>, fallback: () => T): Promise<{ value: T; usedModel: boolean }> {
  if (!aiAvailable()) {
    await progress(40, 'No AI key configured: using built-in heuristics');
    return { value: fallback(), usedModel: false };
  }
  try {
    return { value: await call(), usedModel: true };
  } catch (e) {
    console.error('[ai] model call failed, falling back:', (e as Error).message);
    await progress(60, 'Model unavailable: using built-in heuristics');
    return { value: fallback(), usedModel: false };
  }
}

// ---------------- (a) cluster sticky notes ----------------
export async function runCluster(items: BoardItem[], progress: Progress): Promise<AiEdit> {
  const stickies = items.filter((i) => i.text.trim());
  if (stickies.length === 0) throw new Error('Select some sticky notes with text first');
  await progress(15, `Reading ${stickies.length} notes`);
  const { value } = await withModel<ClusterResult>(progress, () => llmJson<ClusterResult>(
    'You are a workshop facilitator. Group sticky notes into 2-7 coherent themes. Every note id must appear in exactly one theme. ' +
    'Theme labels are 1-4 words, Title Case, specific (not "Misc" unless unavoidable).',
    JSON.stringify(stickies.map((s) => ({ id: s.id, text: s.text.slice(0, 500) }))),
    {
      type: 'object', additionalProperties: false, required: ['themes'],
      properties: { themes: { type: 'array', items: {
        type: 'object', additionalProperties: false, required: ['label', 'ids'],
        properties: { label: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } },
      } } },
    },
  ), () => clusterFallback(stickies));
  await progress(75, 'Laying out themes');

  // Sanitise: unknown ids dropped, every note placed exactly once.
  const valid = new Set(stickies.map((s) => s.id));
  const seen = new Set<string>();
  const themes = value.themes.map((t) => ({
    label: t.label.slice(0, 60),
    ids: t.ids.filter((id) => valid.has(id) && !seen.has(id) && (seen.add(id), true)),
  })).filter((t) => t.ids.length);
  const leftovers = stickies.filter((s) => !seen.has(s.id)).map((s) => s.id);
  if (leftovers.length) themes.push({ label: 'Other', ids: leftovers });

  const minX = Math.min(...stickies.map((s) => s.x));
  const minY = Math.min(...stickies.map((s) => s.y));
  const edit: AiEdit = { label: `Clustered ${stickies.length} notes into ${themes.length} themes`, create: [], update: [] };
  let cursorX = minX;
  const palette = ['#EEF2FF', '#ECFDF5', '#FFF7ED', '#FDF2F8', '#F0F9FF', '#FEFCE8', '#F5F3FF'];
  themes.forEach((t, ti) => {
    const cols = Math.min(3, Math.max(1, Math.ceil(Math.sqrt(t.ids.length))));
    const rows = Math.ceil(t.ids.length / cols);
    const fw = cols * (STICKY_W + GAP) + GAP;
    const fh = HEADER + rows * (STICKY_H + GAP) + GAP;
    edit.create.push({
      id: randomUUID(), type: 'frame', x: cursorX, y: minY - HEADER, w: fw, h: fh,
      text: t.label, color: palette[ti % palette.length], z: -1_000_000 + now() / 1e4 + ti,
    });
    t.ids.forEach((id, i) => {
      edit.update.push({ id, fields: {
        x: cursorX + GAP + (i % cols) * (STICKY_W + GAP),
        y: minY + GAP + Math.floor(i / cols) * (STICKY_H + GAP),
        w: STICKY_W, h: STICKY_H,
      } });
    });
    cursorX += fw + 40;
  });
  return edit;
}

// ---------------- (b) text to diagram ----------------
const KIND_STYLE: Record<string, { type: string; color: string }> = {
  client: { type: 'rect', color: '#E0E7FF' }, service: { type: 'rect', color: '#DCEBFF' },
  database: { type: 'ellipse', color: '#DCFCE7' }, cache: { type: 'ellipse', color: '#FEF3C7' },
  queue: { type: 'rect', color: '#FCE7F3' }, external: { type: 'rect', color: '#F1F5F9' }, note: { type: 'sticky', color: '#FFE58A' },
};

export function layoutDiagram(spec: DiagramSpec, originX: number, originY: number): AiEdit {
  const ids = new Set(spec.nodes.map((n) => n.id));
  const edges = spec.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  // Longest-path layering (left to right), capped so cycles can't loop forever.
  const layer = new Map(spec.nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < spec.nodes.length; i++) {
    let changed = false;
    for (const e of edges) {
      if ((layer.get(e.to) ?? 0) < (layer.get(e.from) ?? 0) + 1 && (layer.get(e.from) ?? 0) + 1 < spec.nodes.length) {
        layer.set(e.to, (layer.get(e.from) ?? 0) + 1); changed = true;
      }
    }
    if (!changed) break;
  }
  const byLayer = new Map<number, string[]>();
  spec.nodes.forEach((n) => { const l = layer.get(n.id)!; byLayer.set(l, [...(byLayer.get(l) ?? []), n.id]); });
  const NW = 190, NH = 90, CX = 270, CY = 140;
  const maxRows = Math.max(...[...byLayer.values()].map((v) => v.length));
  const layers = Math.max(...byLayer.keys()) + 1;
  const pad = 50;
  const frameW = layers * CX - (CX - NW) + pad * 2;
  const frameH = maxRows * CY - (CY - NH) + pad * 2 + HEADER;
  const fx = originX - frameW / 2, fy = originY - frameH / 2;
  const edit: AiEdit = { label: `Drew "${spec.title}" (${spec.nodes.length} shapes)`, create: [], update: [] };
  edit.create.push({ id: randomUUID(), type: 'frame', x: fx, y: fy, w: frameW, h: frameH, text: spec.title.slice(0, 80), color: '#F8FAFC', z: -1_000_000 + now() / 1e4 });
  const realId = new Map<string, string>();
  const t = now();
  spec.nodes.forEach((n, i) => {
    const l = layer.get(n.id)!;
    const col = byLayer.get(l)!;
    const row = col.indexOf(n.id);
    const offsetY = ((maxRows - col.length) * CY) / 2;
    const style = KIND_STYLE[n.kind] ?? KIND_STYLE.service;
    const id = randomUUID();
    realId.set(n.id, id);
    edit.create.push({
      id, type: style.type, color: style.color, text: n.label.slice(0, 200),
      x: fx + pad + l * CX, y: fy + HEADER + pad + offsetY + row * CY, w: NW, h: NH, z: t + i / 1000,
    });
  });
  edges.forEach((e, i) => edit.create.push({
    id: randomUUID(), type: 'connector', from: realId.get(e.from), to: realId.get(e.to), text: (e.label ?? '').slice(0, 60),
    color: '#475569', x: 0, y: 0, w: 1, h: 1, z: t + 0.5 + i / 1000,
  }));
  return edit;
}

const rectsOverlap = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export async function runDiagram(prompt: string, x: number, y: number, progress: Progress, existing: BoardItem[] = []): Promise<AiEdit> {
  await progress(15, 'Designing the diagram');
  const { value } = await withModel<DiagramSpec>(progress, () => llmJson<DiagramSpec>(
    'You turn a request into a clear box-and-arrow diagram for a whiteboard. Use 4-14 nodes. Labels are short (max ~5 words; ' +
    'use \\n for an optional second line with a key detail). kind: client, service, database, cache, queue, external, or note. ' +
    'Edges point in the direction of requests/data flow and have short labels (may be empty). Node ids are short slugs.',
    prompt,
    {
      type: 'object', additionalProperties: false, required: ['title', 'nodes', 'edges'],
      properties: {
        title: { type: 'string' },
        nodes: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'label', 'kind'],
          properties: { id: { type: 'string' }, label: { type: 'string' },
            kind: { type: 'string', enum: ['client', 'service', 'database', 'cache', 'queue', 'external', 'note'] } } } },
        edges: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['from', 'to', 'label'],
          properties: { from: { type: 'string' }, to: { type: 'string' }, label: { type: 'string' } } } },
      },
    },
  ), () => diagramFallback(prompt));
  if (!value.nodes.length) throw new Error('The model returned an empty diagram');
  await progress(80, 'Placing shapes and connectors');
  const boxes = existing.filter((o) => o.type !== 'connector');
  let edit = layoutDiagram(value, x, y);
  const frame = edit.create.find((c) => c.type === 'frame') as { x: number; y: number; w: number; h: number } | undefined;
  if (frame && boxes.some((o) => rectsOverlap(frame, o))) {
    // The requested spot (usually "wherever the user was looking") overlaps existing
    // content: place it clear of everything instead, the same way runSummary does.
    const clearX = Math.max(...boxes.map((o) => o.x + o.w)) + 120 + frame.w / 2;
    edit = layoutDiagram(value, clearX, y);
  }
  return edit;
}

// ---------------- (c) board summary ----------------
export async function runSummary(items: BoardItem[], progress: Progress): Promise<AiEdit> {
  const content = items.filter((i) => i.type !== 'connector' && i.text.trim());
  if (!content.length) throw new Error('The board is empty: nothing to summarise');
  await progress(15, `Reading ${content.length} items`);
  // Give the model structure: which frame each item sits in.
  const frames = content.filter((i) => i.type === 'frame');
  const inFrame = (i: BoardItem) => frames.find((f) => f.id !== i.id && i.x >= f.x && i.y >= f.y && i.x + i.w <= f.x + f.w && i.y + i.h <= f.y + f.h);
  const lines = content.filter((i) => i.type !== 'frame').slice(0, 1500)
    .map((i) => `- [${i.type}${inFrame(i) ? ` in "${inFrame(i)!.text}"` : ''}] ${i.text.replace(/\s+/g, ' ').slice(0, 300)}`);
  const { value } = await withModel<SummaryResult>(progress, () => llmJson<SummaryResult>(
    'You summarise a collaborative whiteboard (retro, brainstorm or design session). Write a 2-4 sentence summary, list the main ' +
    'themes (max 6), and extract concrete action items (max 8), each starting with a verb. owner is a person named on the board ' +
    'if obvious, else empty string.',
    `Sections: ${frames.map((f) => f.text).join(' | ') || 'none'}\n\nItems:\n${lines.join('\n')}`,
    {
      type: 'object', additionalProperties: false, required: ['summary', 'themes', 'action_items'],
      properties: {
        summary: { type: 'string' }, themes: { type: 'array', items: { type: 'string' } },
        action_items: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'owner'],
          properties: { text: { type: 'string' }, owner: { type: 'string' } } } },
      },
    },
  ), () => summaryFallback(content));
  await progress(80, 'Writing the summary onto the board');
  const maxX = Math.max(...items.map((i) => i.x + i.w));
  const minY = Math.min(...items.map((i) => i.y));
  const x = maxX + 120, y = minY;
  const W = 3 * (STICKY_W + GAP) + GAP;
  const summaryText = `${value.summary}\n\nThemes: ${value.themes.join(' · ')}`;
  const textH = Math.max(120, Math.ceil(summaryText.length / 52) * 22 + 30);
  const actions = value.action_items.slice(0, 9);
  const rows = Math.ceil(actions.length / 3);
  const H = HEADER + textH + 50 + rows * (STICKY_H + GAP) + GAP;
  const t = now();
  const edit: AiEdit = { label: `Summarised the board (${actions.length} action items)`, create: [], update: [] };
  edit.create.push({ id: randomUUID(), type: 'frame', x, y, w: W, h: H, text: 'AI summary', color: '#F0F9FF', z: -1_000_000 + t / 1e4 });
  edit.create.push({ id: randomUUID(), type: 'text', x: x + GAP, y: y + HEADER, w: W - 2 * GAP, h: textH, text: summaryText, fontSize: 16, z: t });
  edit.create.push({ id: randomUUID(), type: 'text', x: x + GAP, y: y + HEADER + textH + 10, w: W - 2 * GAP, h: 36, text: 'Action items', fontSize: 20, z: t + 0.001 });
  actions.forEach((a, i) => edit.create.push({
    id: randomUUID(), type: 'sticky', color: '#FBCFE8', w: STICKY_W, h: STICKY_H, z: t + 0.01 + i / 1000,
    x: x + GAP + (i % 3) * (STICKY_W + GAP), y: y + HEADER + textH + 50 + Math.floor(i / 3) * (STICKY_H + GAP),
    text: a.owner ? `${a.text}\n— ${a.owner}` : a.text,
  }));
  return edit;
}

// ---------------- bonus: critique my system design ----------------
export async function runCritique(items: BoardItem[], progress: Progress): Promise<AiEdit> {
  const shapes = items.filter((i) => i.type !== 'connector' && i.text.trim());
  if (!shapes.length) throw new Error('Nothing to critique: add some labelled shapes first');
  const edges = items.filter((i) => i.type === 'connector' && i.from && i.to).map((c) => ({ from: c.from!, to: c.to!, label: c.text }));
  await progress(15, `Reviewing ${shapes.length} components`);
  const { value } = await withModel<CritiqueResult>(progress, () => llmJson<CritiqueResult>(
    'You are a senior engineer reviewing a system design drawn on a whiteboard. Leave 3-8 specific, constructive review comments, ' +
    'each attached to the most relevant component id (or null for general remarks). Focus on scalability, reliability, data ' +
    'consistency, security and missing pieces. Each comment 1-3 sentences.',
    JSON.stringify({ components: shapes.map((s) => ({ id: s.id, type: s.type, label: s.text.slice(0, 200) })), connections: edges }),
    {
      type: 'object', additionalProperties: false, required: ['overall', 'comments'],
      properties: {
        overall: { type: 'string' },
        comments: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['object_id', 'body'],
          properties: { object_id: { type: ['string', 'null'] }, body: { type: 'string' } } } },
      },
    },
  ), () => critiqueFallback(shapes, edges));
  const valid = new Set(shapes.map((s) => s.id));
  await progress(85, 'Posting review comments');
  // Build the final comment list first, then count *that* -- the label used to count
  // only value.comments and miss the extra "Overall: ..." comment appended below, so it
  // under-reported by one whenever the model returned a non-empty overall summary.
  const comments = [
    ...value.comments.map((c) => ({ object_id: c.object_id && valid.has(c.object_id) ? c.object_id : null, body: c.body })),
    ...(value.overall ? [{ object_id: null, body: `Overall: ${value.overall}` }] : []),
  ];
  return { label: `Left ${comments.length} design review comments`, create: [], update: [], comments };
}
