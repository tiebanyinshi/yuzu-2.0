// 前端线第二波 · 钟房（新版，docs/FRONTLINE_CLOCKROOM.md）：新地址 /crm/new/clockroom，旧版照旧在 /crm/clockroom。
//   ① 新地址能打开：五个页签（待派钟列前台点了没派的；叫号记录、整班上班、整班下班技师 12.02 接上了）、整页唯一的输入框、demo 的 F 键；这一页不派新钟；
//      页头「旧版钟房」回原地址；侧栏「新版」一栏有「钟房」；F8 提示「暂未开放」（只读）；
//   ② 管人（会改技师状态，只在门店电脑跑）：专用技师（R97）敲工号回车就地列出能做的事 → 上牌 → F3 暂离选原因 → F3 回来 → F2 下牌；
//   ③ 三台目标设备的四个尺寸下不横向溢出（在门店电脑这一组里另开窗口，只读）。
// 依赖演示数据（seed-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。技师功能关着的临时打开，结束时恢复；专用技师结束时下牌，可重复执行。
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { ClockroomBoard } from '../src/shared/clockroom';
import { expectFits } from './fits';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
const NEW_URL = '/crm/new/clockroom';
const TECH = { techNo: 'R97', name: 'E2E 前端线钟房' };
const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 360, height: 800 },
] as const;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

/** 技师功能打开（返回原来的开关，结束时恢复） */
async function techOn(page: Page): Promise<boolean> {
  const before = (await (await page.request.get('/api/admin/technicians')).json()) as { rules: { enabled: boolean } };
  if (!before.rules.enabled) expect((await page.request.put('/api/admin/technicians/rules', { data: { enabled: true } })).ok()).toBe(true);
  return before.rules.enabled;
}
async function techRestore(page: Page, was: boolean) {
  if (!was) await page.request.put('/api/admin/technicians/rules', { data: { enabled: false } });
}

test.describe('前端线 · 钟房（新版）', () => {
  test('新地址能打开：五个页签、一个输入框、demo 的 F 键；不派钟；页头回旧版、侧栏有入口；F9 暂未开放', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      await page.goto(NEW_URL);
      const desk = page.getByTestId('clock-desk');
      await expect(desk).toBeVisible();
      const tabs = page.getByTestId('clock-tabs');
      for (const t of ['技师牌', '待派钟', '叫号记录', '整班上班', '整班下班']) await expect(tabs).toContainText(t);
      await expect(desk.locator('input')).toHaveCount(1);
      await expect(page.getByTestId('clock-table')).toBeVisible();
      await expect(desk).not.toContainText('一次派多张');
      if (!isMobile) {
        const fkeys = page.getByTestId('clock-fkeys');
        for (const k of ['F2 上牌 / 下牌', 'F3 暂离 / 回来', 'F4 调排位', 'F5 叫号', 'F10 停牌 / 复牌']) await expect(fkeys).toContainText(k);
      }
      await expect(page.getByTestId('clock-old')).toHaveAttribute('href', '/crm/clockroom');
      await expect(page.getByRole('navigation', { name: '主导航', exact: true }).getByTestId('frontline-nav-clockroom')).toBeAttached();

      // 待派钟（需求方 2026-12-01）：列柚子现成的「前台点了没派的」；F8 写「暂未开放」
      await page.getByRole('tab', { name: /待派钟/ }).click();
      await expect(page.getByTestId('clock-pending')).toContainText('补派不另收费');
      // 技师 12.02：叫号记录（今天叫号几次、超时几次）；整班上班、整班下班按班次点到（只看不点）
      await page.getByRole('tab', { name: /叫号记录/ }).click();
      await expect(page.getByTestId('clock-calls-sum')).toContainText('今天叫号');
      await page.getByRole('tab', { name: '整班上班' }).click();
      await expect(page.getByTestId('roll-shifts')).toBeAttached();
      await page.getByRole('tab', { name: '整班下班' }).click();
      await expect(page.getByTestId('roll-shifts')).toBeAttached();
      await page.getByRole('tab', { name: /技师牌/ }).click();
      await page.keyboard.press('F8');
      await expect(page.getByText('「今天的班」暂未开放')).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expectFits(page);
    } finally {
      await techRestore(page, was);
    }
  });

  test('管人：敲工号回车就地列出能做的事 → 上牌 → 暂离（选原因）→ 回来 → 下牌', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改技师状态，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const was = await techOn(page);
    const admin = (await (await page.request.get('/api/admin/technicians')).json()) as { technicians: { techNo: string }[] };
    if (!admin.technicians.some((x) => x.techNo === TECH.techNo)) {
      expect((await page.request.post('/api/admin/technicians', { data: { ...TECH, gender: 'female', grade: 'standard' } })).ok()).toBe(true);
    }
    const techOf = async () => ((await (await page.request.get('/api/clockroom')).json()) as ClockroomBoard).technicians.find((t) => t.techNo === TECH.techNo)!;
    // 上次中断留下的：回来、下牌
    let t = await techOf();
    if (t.state === 'rest') await page.request.post(`/api/clockroom/technicians/${t.id}/state`, { data: { action: 'back' } });
    t = await techOf();
    if (t.state === 'on') await page.request.post(`/api/clockroom/technicians/${t.id}/state`, { data: { action: 'sign_out' } });
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      // 敲工号只是筛出这一位；回车一次就地列出他能做的事（再按一次回车会直接做第一项）
      await page.keyboard.type(TECH.techNo, { delay: 40 });
      await expect(page.getByTestId('clock-input')).toHaveValue(TECH.techNo);
      await expect(page.getByTestId(`tech-${t.id}`)).toBeVisible();
      await page.keyboard.press('Enter');
      const ask = page.getByTestId('clock-ask');
      await expect(ask).toContainText('上牌');
      await ask.getByRole('button', { name: /上牌/ }).first().click();
      await expect(page.getByTestId('clock-recent')).toContainText('上牌了');
      await expect.poll(async () => (await techOf()).state).toBe('on');

      await page.keyboard.press('F3');
      await expect(ask).toContainText('为什么暂离');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText('暂离');
      await expect.poll(async () => (await techOf()).state).toBe('rest');
      await page.keyboard.press('F3');
      await expect(page.getByTestId('clock-recent')).toContainText('回来了');
      await page.keyboard.press('F2');
      await expect(page.getByTestId('clock-recent')).toContainText('下牌了');
      await expect.poll(async () => (await techOf()).state).toBe('off');
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      t = await techOf();
      if (t.state === 'rest') await page.request.post(`/api/clockroom/technicians/${t.id}/state`, { data: { action: 'back' } });
      t = await techOf();
      if (t.state === 'on') await page.request.post(`/api/clockroom/technicians/${t.id}/state`, { data: { action: 'sign_out' } });
      await techRestore(page, was);
    }
  });
});

test.describe('前端线 · 钟房（新版）· 三台目标设备', () => {
  test('四个尺寸下不横向溢出，输入框看得到', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量四个尺寸，只在门店电脑这一组跑一次');
    for (const viewport of DEVICES) await checkSize(browser, viewport);
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      await page.goto(NEW_URL);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      await expect(page.getByTestId('clock-input')).toBeVisible();
      await expectFits(page);
    } finally {
      await techRestore(page, was);
    }
  } finally {
    await ctx.close();
  }
}
