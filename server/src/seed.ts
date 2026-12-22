import { one, query } from './db.js';
import { createUser } from './api/routes/auth.js';
import { getRoom } from './docs/docManager.js';
import { createObject } from './docs/model.js';

export const DEMO_PASSWORD = 'mirro-demo-2026';
const DEMO = [
  { email: 'owner@demo.mirro', name: 'Olivia Owner', role: 'owner' },
  { email: 'editor@demo.mirro', name: 'Eddie Editor', role: 'editor' },
  { email: 'commenter@demo.mirro', name: 'Chloe Commenter', role: 'commenter' },
  { email: 'viewer@demo.mirro', name: 'Victor Viewer', role: 'viewer' },
] as const;

/** Idempotent: creates demo logins + a sample retro board on first boot. */
export async function seedDemo() {
  if (await one(`SELECT 1 FROM users WHERE email = 'owner@demo.mirro'`)) return;
  const ids: Record<string, string> = {};
  for (const d of DEMO) ids[d.role] = (await createUser(d.email, d.name, DEMO_PASSWORD)).user.id;
  const ws = await one<{ id: string }>(`INSERT INTO workspaces (name, owner_id) VALUES ('Demo team', $1) RETURNING id`, [ids.owner]);
  for (const d of DEMO) await query('INSERT INTO workspace_members VALUES ($1, $2, $3)', [ws!.id, ids[d.role], d.role]);
  const board = await one<{ id: string }>(`INSERT INTO boards (workspace_id, title, created_by) VALUES ($1, 'Sprint 42 retro', $2) RETURNING id`,
    [ws!.id, ids.owner]);
  await query('INSERT INTO board_members VALUES ($1, $2, $3)', [board!.id, ids.owner, 'owner']);
  const room = await getRoom(board!.id);
  const notes = [
    'Deploys were faster after the CI cache fix', 'Pairing on the auth bug helped a lot', 'Standups ran over 30 minutes',
    'Too many meetings on Wednesday', 'Flaky e2e tests blocked merges twice', 'Need better onboarding docs for the API',
    'Design review came too late in the sprint', 'Great customer feedback on the new dashboard', 'Staging was down for a day',
    'Add alerts for staging health', 'Write runbook for database failover', 'Celebrate the 1.0 launch!',
  ];
  await room.transact((doc) => {
    notes.forEach((text, i) => createObject(doc, {
      type: 'sticky', text, x: (i % 4) * 190, y: Math.floor(i / 4) * 150, w: 160, h: 120,
      color: ['#FFE58A', '#BFDBFE', '#BBF7D0', '#FBCFE8'][i % 4],
    }));
    createObject(doc, { type: 'text', text: 'Sprint 42 retro: select the notes and try "Cluster" in the AI panel', x: 0, y: -90, w: 760, h: 50, fontSize: 24 });
  }, 'seed');
  console.log('[seed] demo users and board created');
}
