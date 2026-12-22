import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, auth, type User } from './api';
import { Login } from './pages/Login';
import { Dashboard } from './pages/Dashboard';
import { ShareAccept } from './pages/ShareAccept';
import { BoardPage } from './board/BoardPage';
import './styles.css';

/**
 * Routes that need a login. A `?token=<jwt>` query param (e.g. the eval tokens from
 * POST /api/eval/session) signs the browser in as that user, then is removed from the URL.
 */
function Private({ children }: { children: React.ReactElement }) {
  const loc = useLocation();
  const qtoken = new URLSearchParams(loc.search).get('token');
  const [ready, setReady] = useState(!qtoken);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!qtoken) return;
    auth.set(qtoken, { id: '', email: '', name: '' });
    api<{ user: User }>('/auth/me').then(({ user }) => {
      auth.set(qtoken, user);
      const params = new URLSearchParams(loc.search);
      params.delete('token');
      const q = params.toString();
      history.replaceState(null, '', loc.pathname + (q ? `?${q}` : ''));
      setReady(true);
    }).catch(() => { auth.clear(); setFailed(true); });
  }, [qtoken]); // eslint-disable-line react-hooks/exhaustive-deps
  if (failed) return <Navigate to="/login" replace />;
  if (!ready) return <div className="center-page"><div className="spinner" /></div>;
  return auth.token ? children : <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/share/:token" element={<ShareAccept />} />
        <Route path="/b/:boardId" element={<Private><BoardPage /></Private>} />
        <Route path="/" element={<Private><Dashboard /></Private>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);
