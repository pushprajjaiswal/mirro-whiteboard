import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, auth, canEdit, colorFor, type Role } from '../api';
import { BoardStore } from './store';
import { ViewState } from './view';
import { Canvas, type Tool } from './Canvas';
import { CommentsPanel, type Member } from './CommentsPanel';
import { AIPanel } from './AIPanel';
import { HistoryPanel } from './HistoryPanel';
import { SharePanel } from './SharePanel';
import { exportPDF, exportPNG, exportSVG } from './exporter';
import { TEMPLATES, placeTemplate } from './templates';
import { DEFAULT_COLORS, DRAW_COLORS, FONT_FAMILIES, SHAPE_COLORS, STICKY_COLORS, type Obj, type FontFamily, type TextAlign } from './types';
import { NotificationBell } from '../pages/NotificationBell';

interface BoardInfo { id: string; title: string; workspace_name: string; role: Role }
type PanelTab = 'comments' | 'ai' | 'history' | 'share' | null;

const TOOLS: { id: Tool; icon: string; label: string; key: string; edit?: boolean }[] = [
  { id: 'select', icon: '↖', label: 'Select', key: 'V' },
  { id: 'hand', icon: '✋', label: 'Pan', key: 'H' },
  { id: 'sticky', icon: '🗒', label: 'Sticky note', key: 'S', edit: true },
  { id: 'rect', icon: '▭', label: 'Rectangle', key: 'R', edit: true },
  { id: 'ellipse', icon: '◯', label: 'Ellipse', key: 'O', edit: true },
  { id: 'draw', icon: '✏️', label: 'Draw', key: 'P', edit: true },
  { id: 'text', icon: 'T', label: 'Text', key: 'T', edit: true },
  { id: 'connector', icon: '↗', label: 'Connector (drag from shape to shape)', key: 'C', edit: true },
  { id: 'frame', icon: '⬚', label: 'Frame', key: 'F', edit: true },
];

export function BoardPage() {
  const { boardId = '' } = useParams();
  const [search] = useSearchParams();
  const nav = useNavigate();
  const user = auth.user!;
  const [info, setInfo] = useState<BoardInfo | null>(null);
  const [error, setError] = useState('');
  const [store, setStore] = useState<BoardStore | null>(null);
  const view = useMemo(() => new ViewState(), [boardId]);
  const [tool, setTool] = useState<Tool>('select');
  // The style the *next* stroke is drawn with -- picking a color before drawing (no
  // selection yet) needs somewhere to live other than an already-created object.
  const [penColor, setPenColor] = useState(DEFAULT_COLORS.draw);
  const [penWidth, setPenWidth] = useState(2);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<PanelTab>(null);
  const [focusComment, setFocusComment] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [preview, setPreview] = useState<{ id: string; label: string; objects: Obj[] } | null>(null);
  const [menu, setMenu] = useState<'export' | 'templates' | 'more' | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [, force] = useState(0);
  const [title, setTitle] = useState('');

  useEffect(() => {
    let s: BoardStore | null = null;
    let cancelled = false;
    setError('');
    api<{ board: BoardInfo }>(`/boards/${boardId}`).then(({ board }) => {
      if (cancelled) return;
      setInfo(board);
      setTitle(board.title);
      s = new BoardStore(boardId, user, auth.token!, canEdit(board.role));
      setStore(s);
      (window as any).__mirro = s; // handle for e2e tests and debugging
    }).catch((e) => setError(e.status === 404 ? 'This board does not exist or you do not have access.' : e.message));
    api<{ ai: boolean }>('/config').then((c) => setAiConfigured(c.ai)).catch(() => {});
    return () => { cancelled = true; s?.destroy(); setStore(null); };
  }, [boardId]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMembers = useCallback(() => { void api<{ members: Member[] }>(`/boards/${boardId}/members`).then((r) => setMembers(r.members)); }, [boardId]);
  useEffect(loadMembers, [loadMembers]);

  // Re-render chrome (presence, status, undo state) on store changes, throttled to animation frames.
  useEffect(() => {
    if (!store) return;
    let pending = false;
    const kick = () => { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; force((n) => n + 1); }); };
    const unsub = store.subscribe(kick);
    store.provider.awareness.on('change', kick);
    const unsubView = view.subscribe(kick);
    return () => { unsub(); store.provider.awareness.off('change', kick); unsubView(); };
  }, [store, view]);

  // Fit to content once the first sync lands; honour ?object= deep links from notifications.
  const [fitted, setFitted] = useState(false);
  useEffect(() => {
    if (!store || fitted || (!store.synced && store.objects.size === 0)) return;
    const focus = search.get('object');
    const o = focus ? store.objects.get(focus) : null;
    if (o) { view.centerOn(o); setSelected(new Set([o.id])); setFocusComment(o.id); setTab('comments'); }
    else if (store.objects.size) view.fit(store.sorted);
    setFitted(true);
  });

  // Drop selection entries that were deleted (possibly by someone else).
  useEffect(() => {
    if (!store) return;
    const missing = [...selected].filter((id) => !store.objects.has(id));
    if (missing.length) setSelected(new Set([...selected].filter((id) => store.objects.has(id))));
  });

  if (error) return <div className="center-page"><div className="card"><h2>Can’t open board</h2><p>{error}</p><Link to="/" className="btn">Back to dashboard</Link></div></div>;
  if (!info || !store) return <div className="center-page"><div className="spinner" /></div>;

  const role = info.role;
  const editable = canEdit(role);
  const peers = store.peers();
  const selObjs = [...selected].map((id) => store.objects.get(id)).filter((o): o is Obj => !!o);
  const name = info.title.replace(/[^\w-]+/g, '_');
  const allForExport = () => {
    const list = selObjs.length > 1 ? store.sorted.filter((o) => selected.has(o.id)) : store.sorted;
    return [list, store.objects] as const;
  };
  const insertTemplate = (id: string) => {
    const t = TEMPLATES.find((x) => x.id === id)!;
    const c = view.center();
    const items = placeTemplate(t, c.x - 450, c.y - 300);
    const ids = store.createMany(items);
    setSelected(new Set(ids));
    setMenu(null);
    setTimeout(() => view.fit(ids.map((i) => store.objects.get(i)!).filter(Boolean), 1), 30);
  };
  const stress = () => {
    const c = view.center();
    const colors = STICKY_COLORS;
    const items = Array.from({ length: 2000 }, (_, i) => ({
      type: (i % 5 === 0 ? 'rect' : 'sticky') as Obj['type'], x: Math.round(c.x + (i % 50) * 190), y: Math.round(c.y + Math.floor(i / 50) * 150),
      w: 160, h: 120, text: `Note ${i + 1}: ${['idea', 'risk', 'question', 'todo', 'insight'][i % 5]} #${i}`, color: colors[i % colors.length],
    }));
    store.createMany(items);
    setMenu(null);
    setTimeout(() => view.fit(store.sorted), 50);
  };
  const jumpTo = (objectId: string) => {
    const o = store.objects.get(objectId);
    if (!o) return;
    view.centerOn(o);
    setSelected(new Set([objectId]));
  };
  const saveTitle = () => {
    if (!title.trim() || title === info.title) return;
    void api(`/boards/${boardId}`, { method: 'PATCH', body: { title } }).then(() => setInfo({ ...info, title }));
  };

  const statusLabel = store.status === 'connected' ? (store.synced ? 'Live' : 'Syncing…') : store.status === 'connecting' ? 'Connecting…' : 'Offline: edits saved locally';

  return (
    <div className="board-page">
      <header className="board-header">
        <div className="row">
          <Link to="/" className="logo-sm" title="All boards">M</Link>
          <div className="title-block">
            <input className="board-title" value={title} disabled={!editable} onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
            <div className="small muted">{info.workspace_name} · <span className={`role-chip ${role}`}>{role}</span></div>
          </div>
        </div>
        <div className="row">
          <span className={`status ${store.status === 'connected' ? 'ok' : store.status}`} title={store.loadMs != null ? `Initial sync ${store.loadMs} ms` : ''}>● {statusLabel}</span>
          <div className="avatars">
            {peers.slice(0, 6).map((p) => (
              <span key={p.clientId} className="avatar" style={{ background: p.user.color }} title={p.user.name}
                onClick={() => p.cursor && view.centerOn({ x: p.cursor.x, y: p.cursor.y, w: 0, h: 0 })}>{p.user.name.slice(0, 1).toUpperCase()}</span>
            ))}
            {peers.length > 6 && <span className="avatar more">+{peers.length - 6}</span>}
            <span className="avatar me" style={{ background: colorFor(user.id) }} title={`${user.name} (you)`}>{user.name.slice(0, 1).toUpperCase()}</span>
          </div>
          <NotificationBell onOpen={(n) => { if (n.board_id === boardId && n.object_id) { jumpTo(n.object_id); setFocusComment(n.object_id); setTab('comments'); } else if (n.board_id) nav(`/b/${n.board_id}${n.object_id ? `?object=${n.object_id}` : ''}`); }} />
          <button className="btn primary small" onClick={() => setTab(tab === 'share' ? null : 'share')}>Share</button>
          <button className="btn small" onClick={() => { auth.clear(); nav('/login'); }}>Log out</button>
        </div>
      </header>

      <div className="board-main">
        <Canvas
          store={store} view={view} tool={tool} setTool={setTool} selected={selected} setSelected={setSelected}
          canEdit={editable && !preview} previewObjects={preview?.objects ?? null}
          penColor={penColor} penWidth={penWidth}
          onOpenComments={(id) => { setFocusComment(id); setTab('comments'); }}
        />

        {preview && <div className="preview-banner">Viewing version “{preview.label}” (read-only) <button className="btn small" onClick={() => setPreview(null)}>Exit</button></div>}

        <div className="toolbar">
          {TOOLS.filter((t) => editable || !t.edit).map((t) => (
            <button key={t.id} className={`tool ${tool === t.id ? 'active' : ''}`} title={`${t.label} (${t.key})`} onClick={() => setTool(t.id)} data-tool={t.id}>{t.icon}</button>
          ))}
          <div className="sep" />
          {editable && <button className="tool" title="Templates" onClick={() => setMenu(menu === 'templates' ? null : 'templates')}>▦</button>}
          <button className="tool" title="Export" onClick={() => setMenu(menu === 'export' ? null : 'export')}>⤓</button>
          <button className="tool" title="More" onClick={() => setMenu(menu === 'more' ? null : 'more')}>⋯</button>
          {menu && (
            <div className="menu" onMouseLeave={() => setMenu(null)}>
              {menu === 'templates' && TEMPLATES.map((t) => (
                <button key={t.id} onClick={() => insertTemplate(t.id)}><strong>{t.name}</strong><span className="small muted">{t.description}</span></button>
              ))}
              {menu === 'export' && (
                <>
                  <div className="small muted menu-note">{selObjs.length > 1 ? `Exports the ${selObjs.length} selected objects` : 'Exports the whole board'}</div>
                  <button onClick={() => { exportPNG(...allForExport(), name); setMenu(null); }}>PNG image</button>
                  <button onClick={() => { exportSVG(...allForExport(), name); setMenu(null); }}>SVG vector</button>
                  <button onClick={() => { exportPDF(...allForExport(), name); setMenu(null); }}>PDF document</button>
                </>
              )}
              {menu === 'more' && (
                <>
                  <button onClick={() => { view.fit(store.sorted); setMenu(null); }}>Zoom to fit (Ctrl+0)</button>
                  {editable && <button onClick={stress}>Stress test: add 2,000 objects</button>}
                  <div className="small muted menu-note">{store.objects.size} objects · first sync {store.loadMs ?? '…'} ms</div>
                  <div className="small muted menu-note">Shortcuts: V H S R O P T C F · Space-drag pans · Ctrl/⌘+wheel zooms · Ctrl+Z / Ctrl+Shift+Z · Ctrl+D duplicate · Del</div>
                </>
              )}
            </div>
          )}
        </div>

        <div className="undo-bar">
          <button className="tool" disabled={!store.canUndo} title="Undo your last change (Ctrl+Z)" onClick={() => store.undo()}>↶</button>
          <button className="tool" disabled={!store.canRedo} title="Redo (Ctrl+Shift+Z)" onClick={() => store.redo()}>↷</button>
        </div>

        <div className="zoom-bar">
          <button className="tool" onClick={() => view.zoomAt(view.width / 2, view.height / 2, 1 / 1.25)}>−</button>
          <button className="zoom-label" onClick={() => view.fit(store.sorted)} title="Zoom to fit">{Math.round(view.cam.zoom * 100)}%</button>
          <button className="tool" onClick={() => view.zoomAt(view.width / 2, view.height / 2, 1.25)}>+</button>
        </div>

        {editable && !preview && selObjs.length > 0 && (
          // Centered on the whole canvas by default (see .selection-bar); when a 360px side
          // panel is open that re-centers it on just the visible part, so at narrow widths its
          // rightmost buttons (Delete) don't end up hidden underneath the panel.
          <SelectionBar objs={selObjs} store={store} shiftForPanel={!!tab}
            onDelete={() => { store.remove(selected); setSelected(new Set()); }}
            onComment={selObjs.length === 1 ? () => { setFocusComment(selObjs[0].id); setTab('comments'); } : undefined}
            onDrawStyleChange={(c, w) => { if (c !== undefined) setPenColor(c); if (w !== undefined) setPenWidth(w); }} />
        )}
        {editable && !preview && selObjs.length === 0 && tool === 'draw' && (
          // No stroke exists yet to attach a color to -- pick the style the *next* one
          // will use instead, same bar shape as the selection bar.
          <PenStyleBar color={penColor} setColor={setPenColor} width={penWidth} setWidth={setPenWidth} shiftForPanel={!!tab} />
        )}

        <nav className="panel-tabs">
          {(['ai', 'comments', 'history', 'share'] as const).map((t) => (
            <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(tab === t ? null : t)} data-tab={t}>
              {{ ai: '✨ AI', comments: '💬 Comments', history: '🕘 History', share: '👥 People' }[t]}
            </button>
          ))}
        </nav>

        {tab && (
          <aside className="side-panel">
            <div className="panel-head">
              <h3>{{ ai: 'AI facilitator', comments: 'Comments', history: 'Version history', share: 'People & sharing' }[tab]}</h3>
              <button className="link" onClick={() => setTab(null)}>✕</button>
            </div>
            {tab === 'comments' && <CommentsPanel boardId={boardId} store={store} role={role} members={members} focusId={focusComment} setFocusId={setFocusComment} onJump={jumpTo} />}
            {tab === 'ai' && <AIPanel boardId={boardId} store={store} view={view} selected={selected} role={role} aiConfigured={aiConfigured} />}
            {tab === 'history' && <HistoryPanel boardId={boardId} role={role} preview={preview} setPreview={(p) => { setPreview(p); if (p) setTimeout(() => view.fit(p.objects), 30); }} />}
            {tab === 'share' && <SharePanel boardId={boardId} role={role} members={members} reloadMembers={loadMembers} />}
          </aside>
        )}
      </div>
    </div>
  );
}

const FONT_SIZES: [string, number][] = [['S', 12], ['M', 18], ['L', 28], ['XL', 42]];
const STROKE_WIDTHS: [string, number][] = [['Thin', 1.5], ['Bold', 3], ['Extra bold', 6]];
const ALIGNS: [TextAlign, string][] = [['left', '⟸'], ['center', '≡'], ['right', '⟹']];

function SelectionBar({ objs, store, onDelete, onComment, shiftForPanel, onDrawStyleChange }: {
  objs: Obj[]; store: BoardStore; onDelete: () => void; onComment?: () => void; shiftForPanel?: boolean;
  onDrawStyleChange?: (color?: string, strokeWidth?: number) => void;
}) {
  const allSticky = objs.every((o) => o.type === 'sticky');
  const allDraw = objs.every((o) => o.type === 'draw');
  const allText = objs.every((o) => o.type === 'text');
  const colors = allDraw ? DRAW_COLORS : allSticky ? STICKY_COLORS : SHAPE_COLORS;
  const shapes = objs.filter((o) => o.type !== 'connector');
  const texts = objs.filter((o) => o.type === 'text');
  const setColor = (c: string) => { store.updateMany(shapes.map((o) => [o.id, { color: c }])); if (allDraw) onDrawStyleChange?.(c, undefined); };
  const setSize = (n: number) => store.updateMany(shapes.map((o) => [o.id, { fontSize: n }]));
  const setFamily = (f: FontFamily) => store.updateMany(texts.map((o) => [o.id, { fontFamily: f }]));
  const setAlign = (a: TextAlign) => store.updateMany(texts.map((o) => [o.id, { textAlign: a }]));
  const setStrokeWidth = (n: number) => { store.updateMany(shapes.map((o) => [o.id, { strokeWidth: n }])); if (allDraw) onDrawStyleChange?.(undefined, n); };
  return (
    <div className="selection-bar" style={shiftForPanel ? { transform: 'translateX(calc(-50% - 180px))' } : undefined}>
      <span className="small muted">{objs.length} selected</span>
      {shapes.length > 0 && colors.map((c) => <button key={c} className="swatch" style={{ background: c }} onClick={() => setColor(c)} title={c} />)}
      {allDraw && <span className="bar-sep" />}
      {allDraw && STROKE_WIDTHS.map(([label, n]) => (
        <button key={label} className="tool sm" title={label} onClick={() => setStrokeWidth(n)}>
          <span style={{ display: 'inline-block', width: 16, height: Math.min(n, 6), background: '#1E293B', borderRadius: 2 }} />
        </button>
      ))}
      {shapes.length > 0 && <span className="bar-sep" />}
      {shapes.length > 0 && FONT_SIZES.map(([label, n]) => <button key={label} className="tool sm" title={`Font size ${n}`} onClick={() => setSize(n)}>{label}</button>)}
      {allText && <span className="bar-sep" />}
      {allText && FONT_FAMILIES.map((f) => <button key={f.id} className="tool sm" style={{ fontFamily: f.stack }} title={f.label} onClick={() => setFamily(f.id)}>Aa</button>)}
      {allText && ALIGNS.map(([a, icon]) => <button key={a} className="tool sm" title={`Align ${a}`} onClick={() => setAlign(a)}>{icon}</button>)}
      <button className="tool sm" title="Bring to front" onClick={() => { let z = store.topZ(); store.updateMany(shapes.filter((o) => o.type !== 'frame').map((o) => [o.id, { z: ++z }])); }}>⤒</button>
      {onComment && <button className="tool sm" title="Comment" onClick={onComment}>💬</button>}
      <button className="tool sm danger" title="Delete (Del)" onClick={onDelete}>🗑</button>
    </div>
  );
}

/** Shown instead of SelectionBar while the pen is active but nothing is drawn/selected
 * yet, so you can pick a color before the first stroke, not only after it. */
function PenStyleBar({ color, setColor, width, setWidth, shiftForPanel }: {
  color: string; setColor: (c: string) => void; width: number; setWidth: (n: number) => void; shiftForPanel?: boolean;
}) {
  return (
    <div className="selection-bar" style={shiftForPanel ? { transform: 'translateX(calc(-50% - 180px))' } : undefined}>
      <span className="small muted">Pen</span>
      {DRAW_COLORS.map((c) => (
        <button key={c} className={`swatch ${c === color ? 'active' : ''}`} style={{ background: c }} onClick={() => setColor(c)} title={c} />
      ))}
      <span className="bar-sep" />
      {STROKE_WIDTHS.map(([label, n]) => (
        <button key={label} className={`tool sm ${n === width ? 'active' : ''}`} title={label} onClick={() => setWidth(n)}>
          <span style={{ display: 'inline-block', width: 16, height: Math.min(n, 6), background: '#1E293B', borderRadius: 2 }} />
        </button>
      ))}
    </div>
  );
}
