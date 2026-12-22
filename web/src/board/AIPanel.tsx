import { useEffect, useRef, useState } from 'react';
import { api, canEdit, canComment, type Role } from '../api';
import type { BoardStore } from './store';
import type { AiRun } from './types';
import type { ViewState } from './view';

interface Job { id: string; kind: string; status: 'queued' | 'running' | 'done' | 'failed'; progress: number; message: string; error?: string }

const KIND_LABEL: Record<string, string> = { cluster: 'Cluster', diagram: 'Diagram', summary: 'Summary', critique: 'Critique' };

export function AIPanel({ boardId, store, view, selected, role, aiConfigured }: {
  boardId: string; store: BoardStore; view: ViewState; selected: Set<string>; role: Role; aiConfigured: boolean;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [prompt, setPrompt] = useState('Draw the architecture of a URL shortener');
  const [err, setErr] = useState('');
  const [, force] = useState(0);
  useEffect(() => store.subscribe(() => force((n) => n + 1)), [store]);

  const selectedStickies = [...selected].map((id) => store.objects.get(id)).filter((o) => o && o.type === 'sticky' && o.text.trim());
  const editor = canEdit(role);

  // Poll unfinished jobs for progress.
  useEffect(() => {
    if (!jobs.some((j) => j.status === 'queued' || j.status === 'running')) return;
    const t = setInterval(async () => {
      const next = await Promise.all(jobs.map(async (j) => (j.status === 'done' || j.status === 'failed' ? j : (await api<{ job: Job }>(`/ai/jobs/${j.id}`)).job)));
      setJobs(next);
    }, 600);
    return () => clearInterval(t);
  }, [jobs]);

  const start = async (kind: string, body: unknown) => {
    setErr('');
    try {
      const { job } = await api<{ job: Job }>(`/boards/${boardId}/ai/${kind}`, { body });
      setJobs((js) => [job, ...js].slice(0, 8));
    } catch (e) { setErr((e as Error).message); }
  };

  const center = view.center();

  // Comments live in Postgres, not the CRDT, so a comments-only run (Critique) can't be
  // undone as a plain client-side Yjs transaction -- it needs the server to delete/
  // recreate the comments, then flip `undone` on the synced aiRuns entry itself.
  const undoRun = (r: AiRun) => {
    if (!r.commentsOnly) return store.undoAiRun(r.id);
    api(`/boards/${boardId}/ai/runs/${r.id}/undo`, { method: 'POST' }).catch((e) => setErr((e as Error).message));
  };
  const redoRun = (r: AiRun) => {
    if (!r.commentsOnly) return store.redoAiRun(r.id);
    api(`/boards/${boardId}/ai/runs/${r.id}/redo`, { method: 'POST' }).catch((e) => setErr((e as Error).message));
  };

  return (
    <div className="panel-body ai-panel">
      {!aiConfigured && <div className="note small">No model key on this server: features run with built-in heuristics.</div>}

      <section>
        <h4>Cluster sticky notes</h4>
        <p className="muted small">Select notes on the canvas, then group them into labelled themes.</p>
        <button className="btn primary" disabled={!editor || selectedStickies.length < 2}
          onClick={() => start('cluster', { objectIds: selectedStickies.map((o) => o!.id) })}>
          ✨ Cluster {selectedStickies.length >= 2 ? `${selectedStickies.length} notes` : '(select 2+)'}
        </button>
      </section>

      <section>
        <h4>Text to diagram</h4>
        <textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={3} placeholder="e.g. draw the architecture of a URL shortener, or: Client -> API -> DB" />
        <button className="btn primary" disabled={!editor || prompt.trim().length < 3} onClick={() => start('diagram', { prompt, x: center.x, y: center.y })}>✨ Draw diagram</button>
      </section>

      <section>
        <h4>Summarise board</h4>
        <p className="muted small">Summary, themes and action items, written onto the board.</p>
        <button className="btn primary" disabled={!editor} onClick={() => start('summary', {})}>✨ Summarise</button>
      </section>

      <section>
        <h4>Critique my system design <span className="badge">bonus</span></h4>
        <p className="muted small">AI reviewer leaves comments on your components{selected.size ? ' (selection only)' : ''}.</p>
        <button className="btn" disabled={!canComment(role)} onClick={() => start('critique', selected.size ? { objectIds: [...selected] } : {})}>🧐 Critique design</button>
      </section>

      <VoiceStickies store={store} view={view} disabled={!editor} />

      {err && <div className="error small">{err}</div>}

      {jobs.length > 0 && (
        <section>
          <h4>Running</h4>
          {jobs.map((j) => (
            <div key={j.id} className={`job ${j.status}`}>
              <div className="job-row"><strong>{KIND_LABEL[j.kind] ?? j.kind}</strong><span className="small muted">{j.status}</span></div>
              <div className="progress"><div style={{ width: `${j.status === 'failed' ? 100 : j.progress}%` }} /></div>
              <div className="small muted">{j.error ?? j.message}</div>
            </div>
          ))}
        </section>
      )}

      <section>
        <h4>AI edits on this board</h4>
        <p className="muted small">Each AI result is one CRDT change. Anyone with edit access can undo or redo it; the person who ran it can also press Ctrl+Z.</p>
        {store.aiRuns.length === 0 && <p className="muted small">None yet.</p>}
        {store.aiRuns.slice(0, 20).map((r) => (
          <div key={r.id} className={`airun ${r.undone ? 'undone' : ''}`}>
            <div>
              <div className="small"><strong>{r.label}</strong></div>
              <div className="small muted">{r.byName} · {new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{r.undone ? ' · undone' : ''}</div>
            </div>
            {editor && (r.undone
              ? <button className="btn small" onClick={() => redoRun(r)}>Redo</button>
              : <button className="btn small" onClick={() => undoRun(r)}>Undo</button>)}
          </div>
        ))}
      </section>
    </div>
  );
}

/** Bonus: speak, and each finished phrase becomes a sticky note (Web Speech API). */
function VoiceStickies({ store, view, disabled }: { store: BoardStore; view: ViewState; disabled: boolean }) {
  const [on, setOn] = useState(false);
  const [interim, setInterim] = useState('');
  const recRef = useRef<any>(null);
  const count = useRef(0);
  const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

  const toggle = () => {
    if (on) { recRef.current?.stop(); setOn(false); return; }
    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || 'en-US';
    rec.onresult = (e: any) => {
      let tmp = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const text = r[0].transcript.trim();
          if (text) {
            const c = view.center();
            const n = count.current++;
            store.create({ type: 'sticky', text: text[0].toUpperCase() + text.slice(1), x: c.x - 250 + (n % 4) * 180, y: c.y - 100 + Math.floor(n / 4) % 4 * 140, w: 160, h: 120, color: '#DDD6FE' });
          }
        } else tmp += r[0].transcript;
      }
      setInterim(tmp);
    };
    rec.onend = () => { setOn(false); setInterim(''); };
    rec.start();
    recRef.current = rec;
    setOn(true);
  };

  return (
    <section>
      <h4>Voice to sticky notes <span className="badge">bonus</span></h4>
      {SR ? (
        <>
          <button className={`btn ${on ? 'danger' : ''}`} disabled={disabled} onClick={toggle}>{on ? '■ Stop listening' : '🎙 Start dictating'}</button>
          {on && <p className="small muted">{interim || 'Listening… each sentence becomes a note.'}</p>}
        </>
      ) : <p className="muted small">Your browser has no speech recognition (try Chrome or Edge).</p>}
    </section>
  );
}
