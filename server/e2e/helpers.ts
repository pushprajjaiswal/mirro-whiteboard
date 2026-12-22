import { expect, type Browser, type Page, request } from '@playwright/test';

export interface Session { board_id: string; owner_token: string; editor_token: string; commenter_token: string; viewer_token: string }

export async function newSession(baseURL: string): Promise<Session> {
  const ctx = await request.newContext({ baseURL });
  const r = await ctx.post('/api/eval/session');
  expect(r.status()).toBe(201);
  return r.json();
}

export async function api(baseURL: string, token: string, method: string, path: string, data?: unknown) {
  const ctx = await request.newContext({ baseURL, extraHTTPHeaders: { authorization: `Bearer ${token}` } });
  const r = await ctx.fetch(`/api${path}`, { method, data });
  return { status: r.status(), body: await r.json().catch(() => ({})) };
}

/** Open the board in a fresh browser context, signed in with an API token. */
export async function openBoard(browser: Browser, baseURL: string, boardId: string, token: string): Promise<Page> {
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();
  await page.goto(`/b/${boardId}?token=${token}`);
  await page.waitForFunction(() => (window as any).__mirro?.synced === true, null, { timeout: 20_000 });
  return page;
}

export const objectCount = (page: Page) => page.evaluate(() => (window as any).__mirro.objects.size as number);

export async function expectCount(page: Page, n: number, timeout = 15_000) {
  await expect.poll(() => objectCount(page), { timeout }).toBe(n);
}

/** Create a sticky through the real UI: S, click, type, Escape. */
export async function addStickyViaUI(page: Page, x: number, y: number, text: string) {
  await page.keyboard.press('s');
  await page.mouse.click(x, y);
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
}
