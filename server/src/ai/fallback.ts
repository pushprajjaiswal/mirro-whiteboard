/**
 * Deterministic, no-network versions of every AI feature. Used when no API key is set
 * or a model call fails, so the facilitator always produces a usable result.
 */
import type { ClusterResult, DiagramSpec, SummaryResult, CritiqueResult, BoardItem } from './types.js';

const STOP = new Set(('a an the and or but if of to in on for with at by from is are was were be been it this that these those ' +
  'we our us you your i me my they them their he she his her as so not no do does did have has had can could should would ' +
  'will just more most very too also than then there here what which who when where why how all any some about into over ' +
  'out up down off again new get got make made need needs like lot lots really').split(' '));

// Light stemming so "deploy", "deploys" and "deployed" match; `surface` remembers a readable form for labels.
const surface = new Map<string, Map<string, number>>();
const stem = (w: string) => (w.length > 5 ? w.replace(/(ing|ed|es|s)$/, '') : w.replace(/s$/, ''));
const tokens = (s: string) =>
  s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .map((w) => {
      const st = stem(w);
      const m = surface.get(st) ?? new Map<string, number>();
      m.set(w, (m.get(w) ?? 0) + 1);
      surface.set(st, m);
      return st;
    });
const readable = (st: string) => {
  const m = surface.get(st);
  const w = m ? [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0] : st;
  return w[0].toUpperCase() + w.slice(1);
};

// Tiny concept lexicon: maps common workshop words to shared topics so short notes that
// share no literal words can still be grouped (e.g. "standups ran long" + "too many meetings").
const CONCEPTS: Record<string, string[]> = {
  'Meetings & process': ['meeting', 'standup', 'standups', 'sprint', 'planning', 'review', 'retro', 'process', 'late', 'agenda', 'minutes', 'wednesday', 'calendar', 'estimate', 'scope', 'deadline'],
  'Quality & testing': ['test', 'tests', 'flaky', 'bug', 'bugs', 'e2e', 'qa', 'regression', 'merge', 'merges', 'blocked', 'coverage', 'crash', 'broken', 'error', 'errors'],
  'Infrastructure & ops': ['deploy', 'deploys', 'deployment', 'staging', 'production', 'prod', 'down', 'outage', 'alert', 'alerts', 'monitoring', 'database', 'failover', 'server', 'ci', 'cache', 'pipeline', 'infra', 'health', 'latency', 'slow', 'performance'],
  'Docs & knowledge': ['docs', 'documentation', 'onboarding', 'runbook', 'wiki', 'guide', 'readme', 'knowledge', 'write'],
  'Team & collaboration': ['pairing', 'pair', 'team', 'helped', 'help', 'celebrate', 'communication', 'collaboration', 'morale', 'mentor', 'together', 'thanks'],
  'Customers & product': ['customer', 'customers', 'feedback', 'dashboard', 'launch', 'feature', 'features', 'user', 'users', 'ux', 'design', 'product', 'release', 'roadmap'],
};
const conceptOf = new Map<string, string>();
for (const [c, words] of Object.entries(CONCEPTS)) for (const w of words) conceptOf.set(w, c);

export function clusterFallback(items: BoardItem[]): ClusterResult {
  if (items.length <= 2) return { themes: [{ label: 'Notes', ids: items.map((i) => i.id) }] };
  // Pass 1: notes that hit a concept word go to that concept (majority vote).
  const byConcept = new Map<string, string[]>();
  const rest: BoardItem[] = [];
  for (const it of items) {
    const votes = new Map<string, number>();
    for (const w of it.text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)) {
      const c = conceptOf.get(w) ?? conceptOf.get(w.replace(/s$/, ''));
      if (c) votes.set(c, (votes.get(c) ?? 0) + 1);
    }
    const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) byConcept.set(best[0], [...(byConcept.get(best[0]) ?? []), it.id]);
    else rest.push(it);
  }
  const conceptThemes = [...byConcept.entries()].map(([label, ids]) => ({ label, ids }));
  if (rest.length === 0) return { themes: conceptThemes };
  if (rest.length <= 2) return { themes: [...conceptThemes, { label: 'Other', ids: rest.map((r) => r.id) }] };
  // Pass 2: everything else by word overlap (TF-IDF + k-means).
  const lexical = lexicalCluster(rest).themes;
  return { themes: [...conceptThemes, ...lexical] };
}

function lexicalCluster(items: BoardItem[]): ClusterResult {
  const docs = items.map((i) => tokens(i.text));
  const df = new Map<string, number>();
  docs.forEach((d) => new Set(d).forEach((w) => df.set(w, (df.get(w) ?? 0) + 1)));
  const vec = docs.map((d) => {
    const v = new Map<string, number>();
    d.forEach((w) => v.set(w, (v.get(w) ?? 0) + Math.log(1 + items.length / (df.get(w) ?? 1))));
    const norm = Math.sqrt([...v.values()].reduce((a, b) => a + b * b, 0)) || 1;
    v.forEach((x, k) => v.set(k, x / norm));
    return v;
  });
  const cos = (a: Map<string, number>, b: Map<string, number>) => {
    let s = 0; a.forEach((x, k) => { s += x * (b.get(k) ?? 0); }); return s;
  };
  const k = Math.max(2, Math.min(6, Math.round(Math.sqrt(items.length / 2))));
  // Farthest-point initialisation, then a few k-means rounds on cosine similarity.
  const centers = [vec[0]];
  while (centers.length < k) {
    let best = 0, bestScore = Infinity;
    vec.forEach((v, i) => { const s = Math.max(...centers.map((c) => cos(c, v))); if (s < bestScore) { bestScore = s; best = i; } });
    centers.push(vec[best]);
  }
  let assign = new Array(items.length).fill(0);
  for (let round = 0; round < 8; round++) {
    // Notes sharing no vocabulary with any centre go to "Other" (-1) instead of an arbitrary theme.
    assign = vec.map((v) => { let bi = -1, bs = 0.05; centers.forEach((c, ci) => { const s = cos(c, v); if (s > bs) { bs = s; bi = ci; } }); return bi; });
    centers.forEach((_, ci) => {
      const c = new Map<string, number>();
      vec.forEach((v, i) => { if (assign[i] === ci) v.forEach((x, w) => c.set(w, (c.get(w) ?? 0) + x)); });
      if (c.size) centers[ci] = c;
    });
  }
  const themes = centers.map((_, ci) => {
    const ids = items.filter((_, i) => assign[i] === ci).map((i) => i.id);
    const tf = new Map<string, number>();
    items.forEach((_, i) => { if (assign[i] === ci) new Set(docs[i]).forEach((w) => tf.set(w, (tf.get(w) ?? 0) + 1)); });
    const top = [...tf.entries()].filter(([, n]) => n > 1 || ids.length === 1).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([w]) => readable(w));
    return { label: top.length ? top.join(' & ') : 'Other', ids };
  }).filter((t) => t.ids.length > 0);
  const other = items.filter((_, i) => assign[i] === -1).map((i) => i.id);
  if (other.length) themes.push({ label: 'Other', ids: other });
  return { themes };
}

const TEMPLATES: { match: RegExp; spec: DiagramSpec }[] = [
  {
    match: /url\s*shorten|short\s*link|tinyurl|bit\.?ly/i,
    spec: {
      title: 'URL shortener',
      nodes: [
        { id: 'client', label: 'Browser / Mobile client', kind: 'client' },
        { id: 'lb', label: 'Load balancer', kind: 'service' },
        { id: 'api', label: 'Shortener API\n(POST /shorten)', kind: 'service' },
        { id: 'redirect', label: 'Redirect service\n(GET /:code)', kind: 'service' },
        { id: 'idgen', label: 'ID generator\n(base62 counter)', kind: 'service' },
        { id: 'cache', label: 'Redis cache\ncode → URL', kind: 'cache' },
        { id: 'db', label: 'URL database\n(code, long_url, owner)', kind: 'database' },
        { id: 'queue', label: 'Click events queue', kind: 'queue' },
        { id: 'analytics', label: 'Analytics worker', kind: 'service' },
        { id: 'olap', label: 'Analytics store', kind: 'database' },
      ],
      edges: [
        { from: 'client', to: 'lb', label: 'HTTPS' }, { from: 'lb', to: 'api', label: 'create' },
        { from: 'lb', to: 'redirect', label: 'resolve' }, { from: 'api', to: 'idgen', label: 'next id' },
        { from: 'api', to: 'db', label: 'insert' }, { from: 'redirect', to: 'cache', label: 'lookup' },
        { from: 'cache', to: 'db', label: 'miss' }, { from: 'redirect', to: 'queue', label: 'click' },
        { from: 'queue', to: 'analytics', label: '' }, { from: 'analytics', to: 'olap', label: 'aggregate' },
      ],
    },
  },
  {
    match: /chat|messag|whatsapp|slack/i,
    spec: {
      title: 'Chat system',
      nodes: [
        { id: 'client', label: 'Chat clients', kind: 'client' },
        { id: 'gw', label: 'WebSocket gateway', kind: 'service' },
        { id: 'chat', label: 'Chat service', kind: 'service' },
        { id: 'presence', label: 'Presence service', kind: 'service' },
        { id: 'bus', label: 'Pub/Sub bus', kind: 'queue' },
        { id: 'db', label: 'Message store', kind: 'database' },
        { id: 'push', label: 'Push notifications', kind: 'external' },
      ],
      edges: [
        { from: 'client', to: 'gw', label: 'ws' }, { from: 'gw', to: 'chat', label: 'send' },
        { from: 'gw', to: 'presence', label: 'heartbeat' }, { from: 'chat', to: 'db', label: 'persist' },
        { from: 'chat', to: 'bus', label: 'fan-out' }, { from: 'bus', to: 'gw', label: 'deliver' },
        { from: 'bus', to: 'push', label: 'offline users' },
      ],
    },
  },
];

export function diagramFallback(prompt: string): DiagramSpec {
  // "A -> B: label" lines are turned into a graph directly.
  const lines = prompt.split(/\n|;|,(?=[^,]*(?:->|→))/).map((l) => l.trim()).filter((l) => /->|→/.test(l));
  if (lines.length) {
    const nodes = new Map<string, string>();
    const edges: DiagramSpec['edges'] = [];
    const idOf = (label: string) => { const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-'); nodes.set(id, label); return id; };
    for (const l of lines) {
      const [chain, label = ''] = l.split(':');
      const parts = chain.split(/->|→/).map((p) => p.trim()).filter(Boolean);
      for (let i = 0; i + 1 < parts.length; i++) edges.push({ from: idOf(parts[i]), to: idOf(parts[i + 1]), label: label.trim() });
    }
    return {
      title: 'Diagram',
      nodes: [...nodes].map(([id, label]) => ({ id, label, kind: /db|database|store|sql/i.test(label) ? 'database' : 'service' })),
      edges,
    };
  }
  const t = TEMPLATES.find((x) => x.match.test(prompt));
  if (t) return t.spec;
  const subject = prompt.replace(/^(draw|create|make|design|show)\s+(me\s+)?(the\s+|an?\s+)?(architecture|diagram|flow)\s+(of|for)\s+(an?\s+|the\s+)?/i, '').trim() || 'System';
  return {
    title: subject.slice(0, 60),
    nodes: [
      { id: 'client', label: 'Client', kind: 'client' },
      { id: 'cdn', label: 'CDN', kind: 'external' },
      { id: 'lb', label: 'Load balancer', kind: 'service' },
      { id: 'api', label: `${subject.slice(0, 40)} API`, kind: 'service' },
      { id: 'cache', label: 'Cache', kind: 'cache' },
      { id: 'db', label: 'Primary database', kind: 'database' },
      { id: 'queue', label: 'Job queue', kind: 'queue' },
      { id: 'worker', label: 'Background workers', kind: 'service' },
    ],
    edges: [
      { from: 'client', to: 'cdn', label: 'static' }, { from: 'client', to: 'lb', label: 'API calls' },
      { from: 'lb', to: 'api', label: '' }, { from: 'api', to: 'cache', label: 'read' },
      { from: 'api', to: 'db', label: 'read/write' }, { from: 'api', to: 'queue', label: 'enqueue' },
      { from: 'queue', to: 'worker', label: 'consume' }, { from: 'worker', to: 'db', label: 'update' },
    ],
  };
}

const ACTION_RE = /\b(todo|to do|action|fix|add|should|need|must|let's|lets|follow up|follow-up|investigate|create|update|remove|improve|schedule|assign)\b/i;

export function summaryFallback(items: BoardItem[]): SummaryResult {
  const frames = items.filter((i) => i.type === 'frame' && i.text.trim());
  const notes = items.filter((i) => i.type !== 'frame' && i.type !== 'connector' && i.text.trim());
  const actions = notes.filter((n) => ACTION_RE.test(n.text)).slice(0, 8).map((n) => ({ text: n.text.trim().slice(0, 140), owner: '' }));
  const themes = frames.length ? frames.slice(0, 6).map((f) => f.text.trim()) : clusterFallback(notes.slice(0, 60)).themes.map((t) => t.label);
  return {
    summary: `The board has ${notes.length} notes and shapes${frames.length ? ` organised into ${frames.length} sections` : ''}. ` +
      `Main topics: ${themes.slice(0, 5).join(', ') || 'n/a'}.`,
    themes,
    action_items: actions.length ? actions : notes.slice(0, 3).map((n) => ({ text: `Follow up on: ${n.text.trim().slice(0, 100)}`, owner: '' })),
  };
}

export function critiqueFallback(items: BoardItem[], edges: { from: string; to: string }[]): CritiqueResult {
  const out: CritiqueResult['comments'] = [];
  const shapes = items.filter((i) => i.type !== 'connector' && i.type !== 'frame' && i.text.trim());
  const has = (re: RegExp) => shapes.find((s) => re.test(s.text));
  const db = has(/db|database|postgres|mysql|mongo|store|sql/i);
  if (db && !has(/cache|redis|memcache/i)) out.push({ object_id: db.id, body: 'Every read hits this database. Consider a cache (e.g. Redis) in front of hot reads, and say what the invalidation strategy is.' });
  if (db) out.push({ object_id: db.id, body: 'Single point of failure? Mention replication / failover and backups for this store.' });
  const api = has(/api|service|server|backend/i);
  if (api && !has(/load ?balancer|\blb\b|gateway|ingress/i)) out.push({ object_id: api.id, body: 'How does this scale horizontally? A load balancer or gateway in front would let you run several instances.' });
  if (api && !has(/queue|kafka|sqs|pub\/?sub|stream|worker/i)) out.push({ object_id: api.id, body: 'Slow or bursty work (emails, analytics, image processing) should move to a queue + worker so requests stay fast.' });
  const connected = new Set(edges.flatMap((e) => [e.from, e.to]));
  for (const s of shapes) if (!connected.has(s.id) && out.length < 8) out.push({ object_id: s.id, body: 'This component is not connected to anything. What talks to it, and what does it depend on?' });
  if (!has(/auth|login|identity|oauth/i) && shapes[0]) out.push({ object_id: shapes[0].id, body: 'Where do authentication and rate limiting happen?' });
  return { overall: 'Automatic review (heuristic mode).', comments: out.slice(0, 10) };
}
