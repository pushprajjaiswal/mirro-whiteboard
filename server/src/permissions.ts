import type { Request, Response, NextFunction } from 'express';
import { one } from './db.js';

export type Role = 'owner' | 'editor' | 'commenter' | 'viewer';
const RANK: Record<Role, number> = { viewer: 1, commenter: 2, editor: 3, owner: 4 };

export const atLeast = (role: Role | null | undefined, min: Role) =>
  !!role && RANK[role] >= RANK[min];

export const maxRole = (a: Role | null | undefined, b: Role | null | undefined): Role | null => {
  if (!a) return b ?? null;
  if (!b) return a;
  return RANK[a] >= RANK[b] ? a : b;
};

/** Effective role = the higher of the board-level grant and the workspace-level grant. */
export async function boardRole(userId: string, boardId: string): Promise<Role | null> {
  if (!/^[0-9a-f-]{36}$/i.test(boardId)) return null;
  const r = await one<{ board_role: Role | null; ws_role: Role | null }>(
    `SELECT bm.role AS board_role, wm.role AS ws_role
       FROM boards b
       LEFT JOIN board_members bm ON bm.board_id = b.id AND bm.user_id = $1
       LEFT JOIN workspace_members wm ON wm.workspace_id = b.workspace_id AND wm.user_id = $1
      WHERE b.id = $2`,
    [userId, boardId],
  );
  if (!r) return null;
  return maxRole(r.board_role, r.ws_role);
}

/** Express guard: 404 if the board is invisible to the caller, 403 if the role is too low. */
export function requireBoardRole(min: Role) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const boardId = String(req.params.boardId);
    const role = await boardRole(req.user!.id, boardId);
    if (!role) return res.status(404).json({ error: 'board not found' });
    if (!atLeast(role, min)) return res.status(403).json({ error: `requires ${min} role`, role });
    (req as any).role = role;
    next();
  };
}
