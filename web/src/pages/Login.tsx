import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, auth, type User } from '../api';

const DEMO = [
  ['owner@demo.mirro', 'Owner'], ['editor@demo.mirro', 'Editor'], ['commenter@demo.mirro', 'Commenter'], ['viewer@demo.mirro', 'Viewer'],
];

export function Login() {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [demo, setDemo] = useState(false);
  const nav = useNavigate();
  const [params] = useSearchParams();
  useEffect(() => { void api<{ demo: boolean }>('/config').then((c) => setDemo(c.demo)).catch(() => {}); }, []);

  const go = async (e?: React.FormEvent, creds?: { email: string; password: string }) => {
    e?.preventDefault();
    setErr(''); setBusy(true);
    try {
      const body = creds ?? (mode === 'login' ? { email, password } : { email, password, name });
      const r = await api<{ token: string; user: User }>(`/auth/${creds ? 'login' : mode}`, { body });
      auth.set(r.token, r.user);
      nav(params.get('next') || '/');
    } catch (ex) { setErr((ex as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="center-page login-page">
      <div className="card login-card">
        <div className="brand"><span className="logo">M</span><div><h1>Mirro</h1><p className="muted">Realtime whiteboard with an AI facilitator</p></div></div>
        <div className="tabs">
          <button className={mode === 'login' ? 'active' : ''} onClick={() => setMode('login')}>Log in</button>
          <button className={mode === 'register' ? 'active' : ''} onClick={() => setMode('register')}>Sign up</button>
        </div>
        <form onSubmit={go}>
          {mode === 'register' && <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required autoComplete="name" /></label>}
          <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></label>
          <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} /></label>
          {err && <div className="error small">{err}</div>}
          <button className="btn primary block" disabled={busy}>{mode === 'login' ? 'Log in' : 'Create account'}</button>
        </form>
        {demo && (
          <div className="demo">
            <p className="small muted">Demo accounts (password <code>mirro-demo-2026</code>):</p>
            <div className="row wrap">
              {DEMO.map(([e, r]) => <button key={e} className="btn small" onClick={() => go(undefined, { email: e, password: 'mirro-demo-2026' })}>{r}</button>)}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
