import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, auth } from '../api';

export function ShareAccept() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const [info, setInfo] = useState<{ title: string; role: string } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<{ title: string; role: string }>(`/share/${token}`).then(setInfo).catch((e) => setErr(e.message)); }, [token]);
  const accept = async () => {
    try { const r = await api<{ board_id: string }>(`/share/${token}/accept`, { body: {} }); nav(`/b/${r.board_id}`); }
    catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="center-page">
      <div className="card">
        {err && <><h2>Link problem</h2><p>{err}</p><Link className="btn" to="/">Go to dashboard</Link></>}
        {info && (
          <>
            <h2>Join “{info.title}”</h2>
            <p className="muted">You were invited as <strong>{info.role}</strong>.</p>
            {auth.token ? <button className="btn primary" onClick={accept}>Open board</button>
              : <Link className="btn primary" to={`/login?next=/share/${token}`}>Log in or sign up to join</Link>}
          </>
        )}
      </div>
    </div>
  );
}
