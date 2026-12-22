import { test, expect } from '@playwright/test';
import { addStickyViaUI, api, expectCount, newSession, openBoard } from './helpers';

// Bonus: two server instances sharing realtime state through Redis pub/sub.
// Run with E2E_URL=http://instance-a E2E_URL_2=http://instance-b (both with REDIS_URL set).
const second = process.env.E2E_URL_2;
test.skip(!second, 'set E2E_URL_2 to a second instance to run');

test('browsers on different server instances see each other live (Redis pub/sub)', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const a = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  const b = await openBoard(browser, second!, s.board_id, s.editor_token);
  await addStickyViaUI(a, 300, 300, 'on instance A');
  await addStickyViaUI(b, 600, 300, 'on instance B');
  // REST write landing on instance B shows up in the browser on instance A.
  await api(second!, s.editor_token, 'POST', `/boards/${s.board_id}/objects`, { type: 'rect', x: 0, y: 600, text: 'REST via B' });
  for (const p of [a, b]) await expectCount(p, 3);
  // Presence crosses instances too.
  await b.mouse.move(400, 400);
  await expect.poll(() => a.evaluate(() => (window as any).__mirro.peers().length)).toBeGreaterThan(0);
});
