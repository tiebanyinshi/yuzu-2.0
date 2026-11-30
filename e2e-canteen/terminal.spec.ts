// 饭堂门口的扫码终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）的浏览器验收：
// 后台「柚子饭堂 → 门口终端」登记终端拿配对码 → 终端（1920×1080 横屏）打开 /canteen-terminal 输入配对码 →
// 扫码窗口（按键方式送码）扫员工的饭卡码：最新一笔放大在名单最上面（成功）；同一餐再扫是「已打过」；扫到别的码是「未通过」。
// 饭卡码用员工后台同一把密钥（CANTEEN_CODE_SECRET，CI 的「员工食堂：手机端浏览器验收」配着）在这里算出来；结束时把开饭时间改回去。

import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { makeCanteenCode } from '../src/server/modules/canteen/code';

const tz = 'Asia/Shanghai';
const secret = process.env.CANTEEN_CODE_SECRET ?? '';

test('门口终端：配对、扫码成功、已打过、未通过（1920×1080，再缩到 1280×720）', async ({ browser }) => {
  test.skip(!secret, '要 CANTEEN_CODE_SECRET（与员工后台同一把）才算得出饭卡码');
  const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN', timezoneId: tz });
  const admin = await adminCtx.newPage();
  await admin.goto('/login');
  await admin.fill('#username', 'linlan');
  await admin.fill('#password', 'yuzu2026');
  await admin.getByRole('button', { name: '登录' }).click();
  await admin.waitForURL((u) => !u.pathname.startsWith('/login'));
  const req = adminCtx.request;
  expect((await req.put('/api/erp/modules', { data: { modules: { canteen: true } } })).status()).toBe(200);
  const before = await (await req.get('/api/erp/canteen/settings')).json();
  const allDay = { ...before, meals: before.meals.map((m: { meal: string }) => (m.meal === 'lunch' ? { ...m, enabled: true, start: '00:00', end: '23:59' } : { ...m, enabled: false })) };
  expect((await req.put('/api/erp/canteen/settings', { data: allDay })).status()).toBe(200);
  try {
    const stamp = Date.now().toString(36).slice(-5).toUpperCase();
    const made = await req.post('/api/erp/canteen/employees', { data: { empNo: `TM${stamp}`, name: `终端测${stamp}`, role: 'staff', departmentId: null } });
    expect(made.status(), await made.text()).toBe(200);
    const emp = (await made.json()).employee as { id: number; name: string };

    // 后台：应用工作台 → 柚子饭堂 → 门口终端，登记一台、拿配对码
    await admin.goto('/admin/canteen?tab=terminals');
    await admin.getByTestId('terminal-add').click();
    await admin.getByTestId('terminal-create-name').fill(`门口${stamp}`);
    await admin.getByTestId('terminal-create-submit').click();
    const shown = (await admin.getByTestId('terminal-pair-code-shown').innerText()).replace(/\s+/g, '');
    expect(shown).toMatch(/^[2-9A-Z]{8}$/);

    // 终端：横屏 1920×1080，不用员工登录，输入配对码
    const termCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN', timezoneId: tz });
    const term = await termCtx.newPage();
    await term.goto('/canteen-terminal');
    await term.getByTestId('terminal-pair-code').fill(shown);
    await term.getByTestId('terminal-pair-submit').click();
    await expect(term.getByTestId('terminal-name')).toContainText(`门口${stamp}`);
    await expect(term.getByTestId('terminal-meal')).toContainText('午餐开饭中');
    await expect(term.getByTestId('terminal-empty')).toBeVisible();

    // 扫码窗口按键送码（字一个个按进来，回车结束）
    const headScan = async (text: string) => {
      await term.keyboard.type(text, { delay: 5 });
      await term.keyboard.press('Enter');
    };
    // 第一笔：门店系统记上了、回复在路上丢了（Codex 审查 #94 P1）→ 结果待确认，用原来的编号核对回来是「成功」，不是「已打过」
    let dropped = false;
    await term.route('**/api/canteen-terminal/checkins', async (route) => {
      if (dropped) return route.continue();
      dropped = true;
      await route.fetch();
      await route.abort('connectionreset');
    });
    await headScan(makeCanteenCode(secret, emp.id, 1));
    await expect(term.getByTestId('terminal-latest')).toHaveAttribute('data-status', 'pending');
    // 结果待确认时刷新页面：名单里有服务端的这一笔、又有本机待核对的，核对回来只算一笔（Codex 审查 #94）
    await term.reload();
    await expect(term.getByTestId('terminal-name')).toBeVisible();
    await expect(term.getByTestId('terminal-latest')).toHaveAttribute('data-status', 'ok', { timeout: 15_000 });
    await term.unroute('**/api/canteen-terminal/checkins');
    await expect(term.getByTestId('terminal-ok-count')).toHaveText('成功 1');
    await expect(term.getByTestId('terminal-latest-title')).toHaveText(emp.name);
    await expect(term.getByTestId('terminal-ok-count')).toHaveText('成功 1');
    // 同一个码 3 秒内只认一次；过了 3 秒再扫：这一餐已打过
    await term.waitForTimeout(3100);
    await headScan(makeCanteenCode(secret, emp.id, 1));
    await expect(term.getByTestId('terminal-latest')).toHaveAttribute('data-status', 'already');
    await expect(term.getByTestId('terminal-row-ok')).toHaveCount(1);
    // 扫到别的码：未通过（未识别到汤崎身份）
    await headScan('HELLO-WORLD-123');
    await expect(term.getByTestId('terminal-latest')).toHaveAttribute('data-status', 'fail');
    await expect(term.getByTestId('terminal-latest-title')).toHaveText('未识别到汤崎身份');
    await expect(term.getByTestId('terminal-bad-count')).toHaveText('未通过 1');
    expect(await term.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    mkdirSync('test-results', { recursive: true });
    await term.screenshot({ path: 'test-results/canteen-terminal-1920.png' });

    // 商米收银机把系统「显示大小」调成 1.5 倍时网页只剩 1280 × 720：整页等比缩到三分之二，不出滚动条，名单照样看得到（8.2.47）
    await term.setViewportSize({ width: 1280, height: 720 });
    await expect(term.getByTestId('terminal-fit')).toHaveAttribute('data-scale', '0.667');
    expect(await term.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
    await expect(term.getByTestId('terminal-latest')).toBeInViewport();
    await expect(term.getByTestId('terminal-row-ok')).toBeInViewport();
    await term.screenshot({ path: 'test-results/canteen-terminal-1280.png' });

    // 后台的用餐记录写「终端：门口…」
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    const records = await (await req.get(`/api/erp/canteen/checkins?from=${today}&to=${today}`)).json();
    expect(JSON.stringify(records)).toContain(`终端：门口${stamp}`);
    await termCtx.close();
  } finally {
    await req.put('/api/erp/canteen/settings', { data: before });
    await adminCtx.close();
  }
});
