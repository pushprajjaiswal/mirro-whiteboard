import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, auth, canEdit, type Role } from '../api';
import { NotificationBell } from './NotificationBell';

interface Workspace { id: string; name: string; role: Role }
interface Board { id: string; title: string; updated_at: string; role: Role; workspace_id?: string }

export function Dashboard() {
  const nav = useNavigate();
  const user = auth.user!;
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [active, setActive] = useState<string | 'shared' | null>(null);
  const [boards, setBoards] = useState<Board[]>([]);
  const [newTitle, setNewTitle] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('editor');
  const [msg, setMsg] = useState('');

  const loadWs = useCallback(async () => {
    const r = await api<{ workspaces: Workspace[] }>('/workspaces');
    setWorkspaces(r.workspaces);
    setActive((a) => a ?? r.workspaces[r.workspaces.length > 1 ? r.workspaces.length - 1 : 0]?.id ?? 'shared');
  }, []);
  useEffect(() => { void loadWs(); }, [loadWs]);

  useEffect(() => {
    if (!active) return;
    if (active === 'shared') {
      const mine = new Set(workspaces.map((w) => w.id));
      void api<{ boards: Board[] }>('/boards').then((r) => setBoards(r.boards.filter((b) => !mine.has(b.workspace_id!))));
    } else void api<{ boards: Board[] }>(`/workspaces/${active}/boards`).then((r) => setBoards(r.boards));
  }, [active, workspaces]);

  const ws = workspaces.find((w) => w.id === active);
  const create = async () => {
    if (!ws) return;
    const r = await api<{ board: Board }>(`/workspaces/${ws.id}/boards`, { body: { title: newTitle.trim() || 'Untitled board' } });
    nav(`/b/${r.board.id}`);
  };
  const newWs = async () => {
    const name = prompt('Workspace name');
    if (!name) return;
    const r = await api<{ workspace: Workspace }>('/workspaces', { body: { name } });
    await loadWs();
    setActive(r.workspace.id);
  };
  const invite = async () => {
    setMsg('');
    try { await api(`/workspaces/${ws!.id}/members`, { body: { email: inviteEmail, role: inviteRole } }); setMsg(`Added ${inviteEmail} as ${inviteRole}.`); setInviteEmail(''); }
    catch (e) { setMsg((e as Error).message); }
  };

  return (
    <div className="dash">
      <header className="dash-header">
        <div className="brand"><span className="logo">M</span><strong>Mirro</strong></div>
        <div className="row">
          <NotificationBell onOpen={(n) => n.board_id && nav(`/b/${n.board_id}${n.object_id ? `?object=${n.object_id}` : ''}`)} />
          <span className="muted small">{user.name}</span>
          <button className="btn small" onClick={() => { auth.clear(); nav('/login'); }}>Log out</button>
        </div>
      </header>
      <div className="dash-body">
        <aside className="dash-side">
          <div className="side-title">Workspaces</div>
          {workspaces.map((w) => (
            <button key={w.id} className={active === w.id ? 'active' : ''} onClick={() => setActive(w.id)}>{w.name}<span className="small muted"> {w.role}</span></button>
          ))}
          <button className={active === 'shared' ? 'active' : ''} onClick={() => setActive('shared')}>Shared with me</button>
          <button className="link small" onClick={newWs}>+ New workspace</button>
        </aside>
        <main className="dash-main">
          <div className="row between">
            <h2>{ws ? ws.name : 'Shared with me'}</h2>
            {ws && canEdit(ws.role) && (
              <div className="row">
                <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="New board title" onKeyDown={(e) => e.key === 'Enter' && create()} />
                <button className="btn primary" onClick={create}>+ New board</button>
              </div>
            )}
          </div>
          <div className="board-grid">
            {boards.map((b) => (
              <Link key={b.id} to={`/b/${b.id}`} className="board-card">
                <div className="thumb"><span /><span /><span /></div>
                <div className="board-card-title">{b.title}</div>
                <div className="small muted">{b.role} · updated {new Date(b.updated_at).toLocaleDateString()}</div>
              </Link>
            ))}
            {boards.length === 0 && <p className="muted">No boards here yet.</p>}
          </div>
          {ws?.role === 'owner' && (
            <div className="card invite-card">
              <h4>Invite to workspace</h4>
              <p className="small muted">Workspace members get this role on every board in the workspace. Per-board access is under “People” inside a board.</p>
              <div className="row">
                <input value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="teammate@company.com" />
                <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>{['editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}</select>
                <button className="btn small" onClick={invite} disabled={!inviteEmail}>Invite</button>
              </div>
              {msg && <div className="small note">{msg}</div>}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
