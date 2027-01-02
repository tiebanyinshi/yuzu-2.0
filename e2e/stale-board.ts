import type { Page } from '@playwright/test';

/**
 * 压住一份旧看板：下一次取看板的请求照发、内容当场取好，回话先不给页面；这会儿做完一步，再放开——
 * 页面上就是「动作之前发出的那次定时刷新，动作之后才回来」（内测复盘，2027-01-01）。
 * held：已经压住一份了；release：放开，等它交给页面（页面已经不要它了也算）。之后的请求照常
 */
export async function holdStaleBoard(page: Page, pathname: string): Promise<{ held: Promise<void>; release: () => Promise<void> }> {
  let open!: () => void;
  const gate = new Promise<void>((done) => (open = done));
  let caught!: () => void;
  const held = new Promise<void>((done) => (caught = done));
  let given!: () => void;
  const gave = new Promise<void>((done) => (given = done));
  const on = (u: URL) => u.pathname === pathname;
  let first = true;
  await page.route(on, async (route) => {
    if (!first || route.request().method() !== 'GET') return route.continue().catch(() => undefined);
    first = false;
    const response = await route.fetch();
    const body = await response.body();
    caught();
    await gate;
    await route.fulfill({ response, body }).catch(() => undefined);
    given();
  });
  return {
    held,
    release: async () => {
      open();
      await gave;
      await page.unroute(on);
    },
  };
}
