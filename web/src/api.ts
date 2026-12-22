export interface User { id: string; email: string; name: string }
export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';

const TOKEN_KEY = 'mirro.token';
const USER_KEY = 'mirro.user';

export const auth = {
  get token() { return localStorage.getItem(TOKEN_KEY); },
  get user(): User | null { try { return JSON.parse(localStorage.getItem(USER_KEY) ?? 'null'); } catch { return null; } },
  set(token: string, user: User) { localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(USER_KEY, JSON.stringify(user)); },
  clear() { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY); },
};

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && auth.token && !path.startsWith('/auth')) {
    auth.clear();
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
  }
  if (!res.ok) throw new ApiError(res.status, data.error ?? res.statusText);
  return data as T;
}

export const wsUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/sync`;

export const canEdit = (r?: Role | null) => r === 'owner' || r === 'editor';
export const canComment = (r?: Role | null) => r === 'owner' || r === 'editor' || r === 'commenter';

export function colorFor(id: string) {
  const palette = ['#E11D48', '#7C3AED', '#2563EB', '#0891B2', '#059669', '#D97706', '#DB2777', '#4F46E5', '#65A30D', '#EA580C'];
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return palette[h % palette.length];
}
