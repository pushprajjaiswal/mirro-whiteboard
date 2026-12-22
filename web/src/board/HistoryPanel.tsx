import { useCallback, useEffect, useState } from 'react';
import { api, canEdit, type Role } from '../api';
import type { Obj } from './types';

interface Version { id: string; label: string; object_count: number; created_at: string; created_by_name: string | null }

export function HistoryPanel({ boardId, role, preview, setPreview }: {
  boardId: string; role: Role;
  preview: { id: string; label: string; objects: Obj[] } | null;
  setPreview: (p: { id: string; label: string; objects: Obj[] } | null) => void;
}) {
  const [versions, setVersions] = useState<Version[]>([]);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = useCallback(() => api<{ versions: Version[] }>(`/boards/${boardId}/versions`).then((r) => setVersions(r.versions)), [boardId]);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    setBusy(true);
    try { await api(`/boards/${boardId}/versions`, { body: { label: label.trim() || 'Saved version' } }); setLabel(''); await load(); }
    finally { setBusy(false); }
  };
  const open = async (v: Version) => {
    const r = await api<{ objects: Obj[] }>(`/boards/${boardId}/versions/${v.id}/objects`);
    setPreview({ id: v.id, label: v.label, objects: r.objects });
  };
  const restore = async (id: string) => {
    if (!confirm('Restore this version? The current board is saved as a version first, so you can come back.')) return;
    setBusy(true);
    try {
      const r = await api<{ objects: number }>(`/boards/${boardId}/versions/${id}/restore`, { body: {} });
      setMsg(`Restored (${r.objects} objects). Everyone sees it live.`);
      setPreview(null);
      await load();
    } finally { setBusy(false); }
  };

  return (
    <div className="panel-body">
      {canEdit(role) && (
        <div className="row">
          <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Version name (optional)" onKeyDown={(e) => e.key === 'Enter' && save()} />
          <button className="btn primary small" disabled={busy} onClick={save}>Save version</button>
        </div>
      )}
      <p className="muted small">Autosaves every 10 minutes while the board changes. Restoring applies a normal CRDT change, so it syncs to everyone and offline edits still merge.</p>
      {msg && <div className="note small">{msg}</div>}
      {preview && (
        <div className="note small">
          Previewing <strong>{preview.label}</strong> ({preview.objects.length} objects).
          <div className="row" style={{ marginTop: 8 }}>
            {canEdit(role) && <button className="btn primary small" disabled={busy} onClick={() => restore(preview.id)}>Restore this version</button>}
            <button className="btn small" onClick={() => setPreview(null)}>Exit preview</button>
          </div>
        </div>
      )}
      {versions.length === 0 && <p className="muted empty">No versions yet.</p>}
      {versions.map((v) => (
        <div key={v.id} className={`version ${preview?.id === v.id ? 'active' : ''}`}>
          <div>
            <div><strong>{v.label}</strong></div>
            <div className="small muted">{new Date(v.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {v.object_count} objects{v.created_by_name ? ` · ${v.created_by_name}` : ''}</div>
          </div>
          <button className="btn small" onClick={() => open(v)}>View</button>
        </div>
      ))}
    </div>
  );
}
