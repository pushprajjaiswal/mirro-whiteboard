import { useCallback, useEffect, useState } from 'react';
import { api, type Role } from '../api';
import type { Member } from './CommentsPanel';

interface Link { token: string; role: Role; created_at: string }

export function SharePanel({ boardId, role, members, reloadMembers }: { boardId: string; role: Role; members: Member[]; reloadMembers: () => void }) {
  const owner = role === 'owner';
  const [links, setLinks] = useState<Link[]>([]);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('editor');
  const [linkRole, setLinkRole] = useState<Role>('editor');
  const [msg, setMsg] = useState('');
  const [copied, setCopied] = useState('');

  const loadLinks = useCallback(() => { if (owner) void api<{ links: Link[] }>(`/boards/${boardId}/share-links`).then((r) => setLinks(r.links)); }, [boardId, owner]);
  useEffect(loadLinks, [loadLinks]);

  const invite = async () => {
    setMsg('');
    try { await api(`/boards/${boardId}/members`, { body: { email, role: inviteRole } }); setEmail(''); reloadMembers(); setMsg('Added.'); }
    catch (e) { setMsg((e as Error).message); }
  };
  const createLink = async () => { await api(`/boards/${boardId}/share-links`, { body: { role: linkRole } }); loadLinks(); };
  const url = (t: string) => `${location.origin}/share/${t}`;
  const copy = (t: string) => { void navigator.clipboard.writeText(url(t)); setCopied(t); setTimeout(() => setCopied(''), 1500); };

  return (
    <div className="panel-body">
      <h4>People</h4>
      {members.map((m) => (
        <div key={m.id} className="member">
          <div><div>{m.name}</div><div className="small muted">{m.email}</div></div>
          {owner ? (
            <select value={m.role} onChange={(e) => api(`/boards/${boardId}/members/${m.id}`, { method: 'PATCH', body: { role: e.target.value } }).then(reloadMembers).catch((er) => setMsg(er.message))}>
              {['owner', 'editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}
            </select>
          ) : <span className="chip">{m.role}</span>}
        </div>
      ))}
      {owner && (
        <>
          <h4>Invite by email</h4>
          <div className="row">
            <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teammate@company.com" />
            <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as Role)}>
              {['editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}
            </select>
            <button className="btn primary small" onClick={invite} disabled={!email}>Invite</button>
          </div>
          <h4>Share links</h4>
          <div className="row">
            <select value={linkRole} onChange={(e) => setLinkRole(e.target.value as Role)}>
              {['editor', 'commenter', 'viewer'].map((r) => <option key={r}>{r}</option>)}
            </select>
            <button className="btn small" onClick={createLink}>Create link</button>
          </div>
          {links.map((l) => (
            <div key={l.token} className="member">
              <div className="small"><span className="chip">{l.role}</span> <code>…{l.token.slice(-8)}</code></div>
              <div className="row">
                <button className="btn small" onClick={() => copy(l.token)}>{copied === l.token ? 'Copied!' : 'Copy'}</button>
                <button className="btn small" onClick={() => api(`/boards/${boardId}/share-links/${l.token}`, { method: 'DELETE' }).then(loadLinks)}>Revoke</button>
              </div>
            </div>
          ))}
        </>
      )}
      {!owner && <p className="muted small">Only board owners can invite people or create share links.</p>}
      {msg && <div className="note small">{msg}</div>}
    </div>
  );
}
