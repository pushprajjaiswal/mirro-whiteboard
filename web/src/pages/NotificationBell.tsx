import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { renderBody } from '../board/CommentsPanel';

export interface Notification { id: string; kind: string; message: string; read: boolean; created_at: string; board_id: string | null; object_id: string | null }

export function NotificationBell({ onOpen }: { onOpen: (n: Notification) => void }) {
  const [items, setItems] = useState<Notification[]>([]);
  const [unread, setUnread] = useState(0);
  const [open, setOpen] = useState(false);
  const load = useCallback(() => api<{ notifications: Notification[]; unread: number }>('/notifications').then((r) => { setItems(r.notifications); setUnread(r.unread); }).catch(() => {}), []);
  useEffect(() => { void load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);
  const markAll = () => api('/notifications/read', { body: {} }).then(load);
  return (
    <div className="bell-wrap">
      <button className="bell" onClick={() => setOpen(!open)} title="Notifications" data-testid="bell">🔔{unread > 0 && <span className="dot">{unread}</span>}</button>
      {open && (
        <div className="bell-menu">
          <div className="row between"><strong>Notifications</strong>{unread > 0 && <button className="link small" onClick={markAll}>Mark all read</button>}</div>
          {items.length === 0 && <p className="muted small">Nothing yet. You’ll see @mentions and replies here.</p>}
          {items.map((n) => (
            <button key={n.id} className={`notif ${n.read ? '' : 'unread'}`} onClick={() => { void api('/notifications/read', { body: { ids: [n.id] } }).then(load); setOpen(false); onOpen(n); }}>
              <div className="small">{renderBody(n.message)}</div>
              <div className="small muted">{new Date(n.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
