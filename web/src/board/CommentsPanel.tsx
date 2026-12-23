import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, auth, canComment, type Role } from '../api';
import type { BoardStore } from './store';

export interface Member { id: string; name: string; email: string; role: Role }
interface Comment {
  id: string; object_id: string | null; parent_id: string | null; body: string; resolved: boolean;
  created_at: string; author_id: string; author_name: string; is_bot: boolean;
}

const MENTION_RE = /@\[([^\]]+)\]\(([0-9a-f-]{36})\)/g;

export function renderBody(body: string) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of body.matchAll(MENTION_RE)) {
    if (m.index! > last) out.push(body.slice(last, m.index));
    out.push(<span key={m.index} className={`mention ${m[2] === auth.user?.id ? 'me' : ''}`}>@{m[1]}</span>);
    last = m.index! + m[0].length;
  }
  out.push(body.slice(last));
  return out;
}

export function CommentsPanel({ boardId, store, role, members, focusId, setFocusId, onJump }: {
  boardId: string; store: BoardStore; role: Role; members: Member[];
  focusId: string | null; setFocusId: (id: string | null) => void; onJump: (objectId: string) => void;
}) {
  const [comments, setComments] = useState<Comment[]>([]);
  const [showResolved, setShowResolved] = useState(false);
  const rev = useRef(-1);

  const load = useCallback(() => api<{ comments: Comment[] }>(`/boards/${boardId}/comments`).then((r) => setComments(r.comments)).catch(() => {}), [boardId]);

  useEffect(() => {
    void load();
    // The server bumps meta.commentsRev in the CRDT on every comment change: refetch then.
    const unsub = store.subscribe(() => { if (store.commentsRev !== rev.current) { rev.current = store.commentsRev; void load(); } });
    const t = setInterval(load, 20000);
    return () => { unsub(); clearInterval(t); };
  }, [store, load]);

  const roots = useMemo(() => comments.filter((c) => !c.parent_id && (focusId ? c.object_id === focusId : true) && (showResolved || !c.resolved)).reverse(), [comments, focusId, showResolved]);
  const replies = (id: string) => comments.filter((c) => c.parent_id === id);
  const label = (objectId: string | null) => {
    if (!objectId) return 'Board';
    const o = store.objects.get(objectId);
    if (!o) return 'Deleted object';
    return `${o.type}${o.text ? `: ${o.text.slice(0, 28)}${o.text.length > 28 ? '…' : ''}` : ''}`;
  };

  const post = async (body: string, parent?: Comment) => {
    await api(`/boards/${boardId}/comments`, { body: { body, object_id: parent ? parent.object_id : focusId, parent_id: parent?.id ?? null } });
    await load();
  };

  return (
    <div className="panel-body">
      <div className="panel-sub">
        {focusId ? (
          <>
            <span className="chip">On {label(focusId)}</span>
            <button className="link" onClick={() => setFocusId(null)}>Show all</button>
          </>
        ) : <span className="muted">All threads · select an object and press 💬 to comment on it</span>}
        <label className="muted small right"><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> resolved</label>
      </div>
      {canComment(role) && <Composer members={members} placeholder={focusId ? 'Comment on this object… (@ to mention)' : 'Comment on the board… (@ to mention)'} onSubmit={(b) => post(b)} />}
      {roots.length === 0 && <p className="muted empty">No comments yet.</p>}
      {roots.map((c) => (
        <div key={c.id} className={`thread ${c.resolved ? 'resolved' : ''}`}>
          <div className="thread-head">
            {c.object_id ? <button className="link small" onClick={() => onJump(c.object_id!)}>↗ {label(c.object_id)}</button> : <span className="small muted">Board</span>}
            {canComment(role) && (
              <button className="link small" onClick={() => api(`/boards/${boardId}/comments/${c.id}`, { method: 'PATCH', body: { resolved: !c.resolved } }).then(load)}>
                {c.resolved ? 'Reopen' : 'Resolve'}
              </button>
            )}
          </div>
          <CommentItem c={c} />
          {replies(c.id).map((r) => <CommentItem key={r.id} c={r} reply />)}
          {canComment(role) && !c.resolved && <Composer members={members} compact placeholder="Reply…" onSubmit={(b) => post(b, c)} />}
        </div>
      ))}
    </div>
  );
}

function CommentItem({ c, reply }: { c: Comment; reply?: boolean }) {
  return (
    <div className={`comment ${reply ? 'reply' : ''}`}>
      <div className="comment-meta">
        <strong>{c.is_bot ? '✨ ' : ''}{c.author_name}</strong>
        <span className="muted small">{new Date(c.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
      </div>
      <div className="comment-body">{renderBody(c.body)}</div>
    </div>
  );
}

/** Textarea with @mention autocomplete. Mentions are stored as @[Name](userId). */
function Composer({ members, onSubmit, placeholder, compact }: { members: Member[]; onSubmit: (body: string) => Promise<void>; placeholder: string; compact?: boolean }) {
  const [text, setText] = useState('');
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  const matches = query === null ? [] : members.filter((m) => m.name.toLowerCase().includes(query.toLowerCase()) || m.email.toLowerCase().startsWith(query.toLowerCase())).slice(0, 6);
  // People's display names often have a space ("Jane Doe"); allow one so the menu
  // doesn't close the moment a two-word name is half-typed.
  const QUERY_RE = /@([\w.'-]*(?: [\w.'-]*)?)$/;

  const onChange = (v: string) => {
    setText(v);
    const caret = ref.current?.selectionStart ?? v.length;
    const m = v.slice(0, caret).match(QUERY_RE);
    setQuery(m ? m[1] : null);
    setActive(0);
  };
  const pick = (m: Member) => {
    const caret = ref.current?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(QUERY_RE, `@[${m.name}](${m.id}) `);
    setText(before + text.slice(caret));
    setQuery(null);
    ref.current?.focus();
  };
  const submit = async () => {
    if (!text.trim() || busy) return;
    setBusy(true); setErr('');
    try { await onSubmit(text.trim()); setText(''); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  // Show friendly names in the textarea preview below.
  return (
    <div className={`composer ${compact ? 'compact' : ''}`}>
      <textarea
        ref={ref} value={text} placeholder={placeholder} rows={compact ? 1 : 2}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (query !== null && matches.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => (i + 1) % matches.length); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i - 1 + matches.length) % matches.length); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(matches[Math.min(active, matches.length - 1)]); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void submit(); }
          if (e.key === 'Escape') setQuery(null);
        }}
      />
      {query !== null && matches.length > 0 && (
        <div className="mention-menu">
          {matches.map((m, i) => (
            <button key={m.id} className={i === active ? 'active' : ''} onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); pick(m); }}>{m.name} <span className="muted small">{m.role}</span></button>
          ))}
        </div>
      )}
      {text.includes('@[') && <div className="small muted preview">{renderBody(text)}</div>}
      {err && <div className="error small">{err}</div>}
      {!compact && <button className="btn primary small" disabled={busy || !text.trim()} onClick={submit}>Comment</button>}
    </div>
  );
}
