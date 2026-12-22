import { test, expect } from '@playwright/test';
import { addStickyViaUI, api, expectCount, newSession, objectCount, openBoard } from './helpers';

test('6 browsers + REST clients editing at once lose no edits and converge', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const tokens = [s.owner_token, s.editor_token, s.owner_token, s.editor_token, s.owner_token, s.editor_token];
  const pages = await Promise.all(tokens.map((t) => openBoard(browser, baseURL!, s.board_id, t)));

  const PER_PAGE = 6, REST = 30;
  await Promise.all([
    ...pages.map(async (p, i) => {
      for (let k = 0; k < PER_PAGE; k++) await addStickyViaUI(p, 200 + k * 120, 150 + i * 90, `b${i}-n${k}`);
    }),
    ...Array.from({ length: REST }, (_, k) => api(baseURL!, k % 2 ? s.owner_token : s.editor_token, 'POST', `/boards/${s.board_id}/objects`,
      { type: 'rect', x: k * 30, y: 900, w: 100, h: 60, text: `rest-${k}` })),
  ]);

  const expected = pages.length * PER_PAGE + REST;
  for (const p of pages) await expectCount(p, expected);
  const server = await api(baseURL!, s.viewer_token, 'GET', `/boards/${s.board_id}/objects`);
  expect(server.body.objects).toHaveLength(expected);
  // Every browser typed its text in full.
  const texts = new Set(server.body.objects.map((o: any) => o.text));
  for (let i = 0; i < pages.length; i++) for (let k = 0; k < PER_PAGE; k++) expect(texts.has(`b${i}-n${k}`)).toBe(true);

  // Conflict: everyone moves the same object at once -> all replicas agree on one value.
  const target = server.body.objects[0].id;
  await Promise.all(pages.map((p, i) => p.evaluate(([id, x]) => (window as any).__mirro.update(id, { x }), [target, 1000 + i] as const)));
  await expect.poll(async () => {
    const xs = await Promise.all(pages.map((p) => p.evaluate((id) => (window as any).__mirro.objects.get(id).x, target)));
    return new Set(xs).size;
  }).toBe(1);
});

test('offline edits merge on reconnect (different fields of the same object both survive)', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const { body } = await api(baseURL!, s.owner_token, 'POST', `/boards/${s.board_id}/objects`, { type: 'sticky', x: 0, y: 0, w: 160, h: 120, text: 'original' });
  const a = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  const b = await openBoard(browser, baseURL!, s.board_id, s.editor_token);
  await expectCount(a, 1);

  await a.context().setOffline(true);
  // A real network drop kills the socket; emulated offline only blocks new connections, so close it too.
  await a.evaluate(() => (window as any).__mirro.provider.ws?.close());
  await expect.poll(() => a.evaluate(() => (window as any).__mirro.status)).not.toBe('connected');
  await addStickyViaUI(a, 500, 300, 'made offline');
  await a.evaluate((id) => (window as any).__mirro.update(id, { text: 'edited offline by A' }), body.id);
  await b.evaluate((id) => (window as any).__mirro.update(id, { x: 777 }), body.id);
  await addStickyViaUI(b, 700, 300, 'made online by B');
  await expectCount(b, 2); // B can't see A's offline work yet

  await a.context().setOffline(false);
  for (const p of [a, b]) await expectCount(p, 3);
  const server = await api(baseURL!, s.owner_token, 'GET', `/boards/${s.board_id}/objects/${body.id}`);
  expect(server.body.text).toBe('edited offline by A');
  expect(server.body.x).toBe(777);
});

test('viewer and commenter cannot edit, even by bypassing the UI', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const owner = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  const viewer = await openBoard(browser, baseURL!, s.board_id, s.viewer_token);
  await expect(viewer.locator('[data-tool="sticky"]')).toHaveCount(0);
  // Force a CRDT write from the viewer's browser: the sync server must drop it.
  await viewer.evaluate(() => { const st = (window as any).__mirro; st.doc.transact(() => st.objectsY.set('hack', new (st.objectsY.constructor)())); });
  await viewer.waitForTimeout(1500);
  expect(await objectCount(owner)).toBe(0);
  const r = await api(baseURL!, s.owner_token, 'GET', `/boards/${s.board_id}/objects`);
  expect(r.body.objects).toHaveLength(0);
  for (const t of [s.viewer_token, s.commenter_token]) {
    expect((await api(baseURL!, t, 'POST', `/boards/${s.board_id}/objects`, { type: 'rect' })).status).toBe(403);
  }
  expect((await api(baseURL!, s.commenter_token, 'POST', `/boards/${s.board_id}/comments`, { body: 'commenters can comment' })).status).toBe(201);
  expect((await api(baseURL!, s.viewer_token, 'POST', `/boards/${s.board_id}/comments`, { body: 'nope' })).status).toBe(403);
});

test('undo is per user: Ctrl+Z never reverts a collaborator', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const a = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  const b = await openBoard(browser, baseURL!, s.board_id, s.editor_token);
  await addStickyViaUI(a, 300, 300, 'from A');
  await addStickyViaUI(b, 600, 300, 'from B');
  await expectCount(a, 2);
  await a.keyboard.press('Control+z');
  await expectCount(b, 1);
  const texts = await b.evaluate(() => [...(window as any).__mirro.objects.values()].map((o: any) => o.text));
  expect(texts).toEqual(['from B']);
  await a.keyboard.press('Control+Shift+z');
  await expectCount(b, 2);
});

test('AI edit syncs to everyone and is undoable', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const notes = ['Login is slow', 'Signup page crashes', 'Love the new dark mode', 'Dark mode colors are great', 'Password reset is broken', 'Fast page loads'];
  const ids: string[] = [];
  for (const text of notes) ids.push((await api(baseURL!, s.editor_token, 'POST', `/boards/${s.board_id}/objects`, { type: 'sticky', text, x: ids.length * 200, y: 0 })).body.id);
  const owner = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  const other = await openBoard(browser, baseURL!, s.board_id, s.editor_token);

  const job = (await api(baseURL!, s.owner_token, 'POST', `/boards/${s.board_id}/ai/cluster`, { objectIds: ids })).body.job;
  await expect.poll(async () => (await api(baseURL!, s.owner_token, 'GET', `/ai/jobs/${job.id}`)).body.job.status, { timeout: 60_000 }).toBe('done');
  await expect.poll(() => objectCount(other)).toBeGreaterThan(notes.length); // theme frames arrived
  const withAi = await objectCount(other);
  const runId = await owner.evaluate(() => (window as any).__mirro.aiRuns[0]?.id);
  expect(runId).toBe(job.id);

  // Another editor undoes it from the AI panel path: frames go away for everyone, notes move back.
  await other.evaluate((id) => (window as any).__mirro.undoAiRun(id), runId);
  await expectCount(owner, notes.length);
  const pos = await owner.evaluate((id) => (window as any).__mirro.objects.get(id).x, ids[1]);
  expect(pos).toBe(200);
  await owner.evaluate((id) => (window as any).__mirro.redoAiRun(id), runId);
  await expectCount(other, withAi);
});

test('a 2,000-object board loads in under 2 seconds', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const seeder = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  await seeder.evaluate(() => {
    const st = (window as any).__mirro;
    st.createMany(Array.from({ length: 2000 }, (_, i) => ({ type: i % 7 ? 'sticky' : 'rect', x: (i % 50) * 190, y: Math.floor(i / 50) * 150, w: 160, h: 120, text: `Note ${i}` })));
  });
  await expect.poll(async () => (await api(baseURL!, s.owner_token, 'GET', `/boards/${s.board_id}/objects`)).body.objects.length).toBe(2000);

  // Cold browser (empty IndexedDB cache): measure from navigation to all 2,000 objects in memory.
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(`/b/${s.board_id}?token=${s.viewer_token}`);
  await page.waitForFunction(() => (window as any).__mirro?.objects.size === 2000, null, { timeout: 20_000, polling: 20 });
  const ms = Date.now() - t0;
  const loadMs = await page.evaluate(() => (window as any).__mirro.loadMs);
  console.log(`2,000-object board: navigation -> fully synced ${ms} ms (websocket sync ${loadMs} ms)`);
  expect(ms).toBeLessThan(2000);
});

test('version history: save, change, restore syncs to every browser', async ({ browser, baseURL }) => {
  const s = await newSession(baseURL!);
  const a = await openBoard(browser, baseURL!, s.board_id, s.owner_token);
  const b = await openBoard(browser, baseURL!, s.board_id, s.editor_token);
  await addStickyViaUI(a, 300, 300, 'v1 note');
  await expectCount(b, 1);
  const v = (await api(baseURL!, s.editor_token, 'POST', `/boards/${s.board_id}/versions`, { label: 'v1' })).body.version;
  await addStickyViaUI(b, 600, 300, 'added later');
  await a.evaluate(() => { const st = (window as any).__mirro; const o = [...st.objects.values()].find((x: any) => x.text === 'v1 note'); st.update(o.id, { text: 'changed later' }); });
  await expectCount(a, 2);
  expect((await api(baseURL!, s.viewer_token, 'POST', `/boards/${s.board_id}/versions/${v.id}/restore`, {})).status).toBe(403);
  expect((await api(baseURL!, s.editor_token, 'POST', `/boards/${s.board_id}/versions/${v.id}/restore`, {})).status).toBe(200);
  for (const p of [a, b]) {
    await expectCount(p, 1);
    await expect.poll(() => p.evaluate(() => [...(window as any).__mirro.objects.values()][0].text)).toBe('v1 note');
  }
  const versions = (await api(baseURL!, s.owner_token, 'GET', `/boards/${s.board_id}/versions`)).body.versions;
  expect(versions.map((x: any) => x.label)).toContain('Before restore');
});
