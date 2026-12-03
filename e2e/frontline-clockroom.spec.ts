// 前端线第二波 · 钟房（新版，docs/FRONTLINE_CLOCKROOM.md）：新地址 /crm/new/clockroom，旧版照旧在 /crm/clockroom。
//   ① 新地址能打开：五个页签（待派钟列前台点了没派的，另外三个写「暂未开放」）、整页唯一的输入框、demo 的 F 键；这一页不派新钟；
//      页头「旧版钟房」回原地址；侧栏「新版」一栏有「钟房」；F8 提示「暂未开放」（只读）；
//   ② 管人（会改技师状态，只在门店电脑跑）：专用技师（R97）敲工号回车就地列出能做的事 → 上牌 → F3 暂离选原因 → F3 回来 → F2 下牌；
//   ③ 三台目标设备的四个尺寸下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ④ 8.3.22 换到原地址之前照旧版补的（docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）：
//      只读（每个尺寸都跑，看板与日志在页面里换成假数据，不写库）：页头今日统计、技师的性别等级与连续被退、「上钟中」倒计时与快到钟 / 超时标红、
//      「待上钟」、「钟房日志」全天与筛选、上钟播报的提示和链接、「结果待确认」带回（?resume=）、预约不是已到店的技师预约（?booking=）；
//      真的派一个钟（只在门店电脑跑）：专用技师（R96）、项目、在店客人，派钟不马上上钟 → 「待上钟」里 F5 重叫 → 上钟后「上钟中」倒计时在走 →
//      预约到店带入派钟就地问（预约是假的：问到预约的技师先 Esc，再进来回车提交一次，服务端拒绝、不派不挂账）；钟下钟、项目作废、来访撤销、技师停用、项目停用。
// 依赖演示数据（seed-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。技师功能关着的临时打开，结束时恢复；专用技师结束时下牌，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import type { BoardSession, BoardTechnician, ClockEvent, ClockroomBoard } from '../src/shared/clockroom';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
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

      // 待派钟（需求方 2026-12-01）：列柚子现成的「前台点了没派的」；叫号记录等三个页签写「暂未开放」；F8 也是
      await page.getByRole('tab', { name: /待派钟/ }).click();
      await expect(page.getByTestId('clock-pending')).toContainText('补派不另收费');
      await page.getByRole('tab', { name: '叫号记录' }).click();
      await expect(page.getByTestId('clock-wait')).toContainText('暂未开放');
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

// ── 8.3.22 换到原地址之前照旧版补的 ──

const FAKE_NOW = () => Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
/** 一位假技师（只在页面里，不进库）：编号从 990001 起，免得撞上库里的 */
function fakeTech(id: number, techNo: string, p: Partial<BoardTechnician>): BoardTechnician {
  return {
    id,
    techNo,
    name: `E2E 假技师${techNo}`,
    gender: 'male',
    grade: 'standard',
    skills: [],
    active: true,
    sortOrder: 0,
    note: '',
    isSynthetic: true,
    suspendedAt: null,
    suspendedReason: null,
    nickname: '',
    kind: '',
    hiredOn: null,
    leftOn: null,
    groupId: null,
    heightCm: null,
    weightKg: null,
    star: null,
    state: 'on',
    position: 90 + (id % 10),
    busy: null,
    booking: null,
    waiting: 0,
    todayClocks: 0,
    rejectStreak: 0,
    groupName: null,
    shiftToday: null,
    restToday: false,
    approvedLeave: null,
    ...p,
  };
}
function fakeSession(id: number, t: BoardTechnician, p: Partial<BoardSession>): BoardSession {
  return {
    id,
    sessionNo: `E2EF${id % 100}`,
    technicianId: t.id,
    techNo: t.techNo,
    techName: t.name,
    visitId: 990900 + id,
    tagCode: `A9${id % 100}`,
    zone: 'male',
    guest: 'E2E 假客人',
    itemId: 990500,
    itemName: 'E2E 假足疗',
    callType: 'designated',
    clocks: 1,
    minutes: 60,
    status: 'serving',
    createdAt: iso(FAKE_NOW() - 70 * 60_000),
    startedAt: null,
    plannedEnd: null,
    space: null,
    spaceVersion: 0,
    changed: false,
    needsTagCheck: false,
    ...p,
  };
}
/** 看板换成「真的 + 三位假技师」：X91 超时（女、优选、连续被退 2 次）、X93 快到钟、X92 派了 6 分钟还没到；今日 7 钟 */
async function fakeBoard(page: Page) {
  await page.route('**/api/clockroom', async (route) => {
    const res = await route.fetch();
    const b = (await res.json()) as ClockroomBoard;
    const now = FAKE_NOW();
    const over = fakeTech(990001, 'X91', { gender: 'female', grade: 'premium', rejectStreak: 2, busy: { sessionId: 990101, status: 'serving' } });
    const wait = fakeTech(990002, 'X92', { busy: { sessionId: 990102, status: 'waiting' } });
    const soon = fakeTech(990003, 'X93', { gender: 'female', grade: 'professional', busy: { sessionId: 990103, status: 'serving' } });
    b.technicians = [...b.technicians, over, wait, soon];
    b.sessions = [
      ...b.sessions,
      fakeSession(990103, soon, { startedAt: iso(now - 56 * 60_000), plannedEnd: iso(now + 4 * 60_000) }),
      fakeSession(990101, over, { startedAt: iso(now - 63 * 60_000), plannedEnd: iso(now - 3 * 60_000) }),
      fakeSession(990102, wait, { status: 'waiting', callType: 'rotation', createdAt: iso(now - 6 * 60_000) }),
    ];
    b.today = { clocks: 7, designated: 3, rotation: 4, call: 0 };
    b.rules = { ...b.rules, remindMinutes: 5 };
    await route.fulfill({ response: res, json: b });
  });
  await page.route('**/api/clockroom/events', (route) =>
    route.fulfill({
      json: Array.from({ length: 12 }, (_, i): ClockEvent => {
        const t = i % 2 ? 'X91' : 'X92';
        return {
          id: 990300 + i,
          at: iso(FAKE_NOW() - i * 60_000),
          kind: i === 3 ? 'skip' : 'sign_in',
          techNo: t,
          techName: `E2E 假技师${t}`,
          sessionNo: null,
          staffName: 'E2E',
          text: `E2E 假记录 ${i}`,
        };
      }),
    }),
  );
}

test.describe('前端线 · 钟房（新版）· 8.3.22 照旧版补的', () => {
  test('只读：今日统计、性别等级与连续被退、上钟中倒计时与超时标红、待上钟、钟房日志、上钟播报提示、结果待确认带回、预约核对', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      await fakeBoard(page);
      await page.goto(NEW_URL);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      // 页头今日统计（同旧版的页头）
      await expect(page.getByTestId('clock-today')).toContainText('今日 7 钟（点钟 3 · 轮钟 4）');
      // 技师牌：性别、等级、连续被退几次；在钟上的标超时 / 快到钟
      const over = page.getByTestId('tech-990001');
      await expect(over).toContainText('女');
      await expect(over).toContainText('优选技师');
      await expect(over).toContainText('已连续被退 2 次');
      await expect(over).toContainText('超时');
      await expect(page.getByTestId('tech-990003')).toContainText('快到钟');
      await expect(page.getByTestId('tech-990002')).toContainText('男');
      await expect(page.getByTestId('tech-990002')).not.toContainText('连续被退');

      // 上钟中：超时的排最前、大字带「+」、红；快到钟的黄；回车看这位技师
      const tabs = page.getByTestId('clock-tabs');
      await expect(tabs.getByRole('tab', { name: /上钟中/ })).toContainText('超时 1');
      await tabs.getByRole('tab', { name: /上钟中/ }).click();
      const cards = page.getByTestId('clock-serving').locator('[data-testid^="serving-"]');
      await expect(cards.first()).toHaveAttribute('data-testid', 'serving-E2EF1');
      await expect(page.getByTestId('serving-E2EF1')).toHaveAttribute('data-state', 'over');
      await expect(page.getByTestId('clock-timer-E2EF1')).toHaveText(/^\+\d+:\d{2}$/);
      await expect(page.getByTestId('clock-state-E2EF1')).toContainText('已超时，请提醒下钟或加钟');
      await expect(page.getByTestId('serving-E2EF3')).toHaveAttribute('data-state', 'soon');
      await expect(page.getByTestId('clock-state-E2EF3')).toContainText('快到钟了');
      await expect(page.getByTestId('clock-desk')).not.toContainText('下钟并');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-detail')).toContainText('X91 号');
      await expect(page.getByTestId('clock-detail-traits')).toContainText('优选技师 · 已连续被退 2 次');

      // 待上钟：派了几分钟、方式；上钟、取消在房态做
      await tabs.getByRole('tab', { name: /待上钟/ }).click();
      const waiting = page.getByTestId('waiting-E2EF2');
      await expect(waiting).toContainText('X92');
      await expect(waiting).toContainText('轮钟');
      await expect(waiting).toContainText(/已等 \d+ 分钟/);
      await expect(page.getByTestId('clock-waiting')).toContainText('在房态做');

      // 钟房日志：右边只列 10 条，「看全天」到页签里看全部；敲字筛，Esc 清掉
      await tabs.getByRole('tab', { name: /技师牌/ }).click();
      await page.getByTestId('clock-log-more').click();
      const log = page.getByTestId('clock-log-all');
      await expect(log.locator('[data-testid^="log-"]')).toHaveCount(12);
      await expect(log).toContainText('跳过');
      await page.keyboard.type('X91', { delay: 40 });
      await expect(log.locator('[data-testid^="log-"]')).toHaveCount(6);
      await page.keyboard.press('Escape');
      await expect(log.locator('[data-testid^="log-"]')).toHaveCount(12);

      // 上钟播报的提示和链接（同旧版）：「知道了」以后这台设备不再提示
      const tip = page.getByTestId('clock-announcer-moved');
      await expect(tip).toBeVisible();
      await expect(page.getByTestId('clock-go-announcer')).toHaveAttribute('href', '/crm/announcer');
      await page.getByTestId('clock-announcer-ok').click();
      await expect(tip).toHaveCount(0);
      await page.reload();
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      await expect(page.getByTestId('clock-announcer-moved')).toHaveCount(0);

      // 「结果待确认」带回（横幅的「去处理」带 ?resume=technician_state&t=）：回到技师牌选中这位，右边就是他那一笔；处理前 F2 被拦
      const key = randomUUID();
      await page.evaluate((k) => {
        const op = {
          key: k,
          type: 'technician_state',
          url: '/api/clockroom/technicians/990001/state',
          body: { action: 'suspend', reason: 'E2E 假的', clientKey: k },
          visitId: null,
          technicianIds: [990001],
          tagCodes: ['X91 号 E2E 假技师X91'],
          summary: '停牌：E2E 假的',
          amount: null,
          staffName: 'E2E',
          createdAt: new Date().toISOString(),
        };
        localStorage.setItem('yuzu.frontdeskPending.v1', JSON.stringify([op]));
      }, key);
      try {
        await page.goto(`${NEW_URL}?resume=technician_state&t=990001`);
        await expect(page.getByTestId('clock-detail')).toContainText('X91 号');
        await expect(page.getByTestId('clock-detail').getByTestId('pending-op')).toContainText('停牌：E2E 假的');
        await expect(page).not.toHaveURL(/resume=/);
        await page.keyboard.press('F2');
        await expect(page.getByText('X91 号有一笔停牌 / 复牌 / 休假 / 调排位结果待确认')).toBeVisible();
      } finally {
        await page.evaluate(() => localStorage.removeItem('yuzu.frontdeskPending.v1'));
      }

      // 预约到店带入派钟：不是已到店的技师预约的不派（预约是假的，只在页面里）
      await page.route('**/api/bookings/990778', (route) =>
        route.fulfill({
          json: { id: 990778, bookingNo: 'YYE2E0778', kind: 'technician', status: 'confirmed', service: null, arrivalTagCode: null, itemId: null, technicianId: null, memberName: null, guestName: '' },
        }),
      );
      await page.goto(`${NEW_URL}?booking=990778`);
      await expect(page.getByText('预约 YYE2E0778 不是已到店的技师预约')).toBeVisible();
      await expect(page).not.toHaveURL(/booking=/);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expectFits(page);
    } finally {
      await techRestore(page, was);
    }
  });

  test('派一个钟：待上钟里 F5 重叫 → 上钟后倒计时在走 → 预约到店带入派钟就地问', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会派钟、发牌，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const { tag, techId, item, sessionId } = await dispatchSetUp(page);
      try {
        const clock = await getJson<ClockroomBoard>(page, '/api/clockroom');
        const s = clock.sessions.find((x) => x.id === sessionId)!;
        await page.goto(NEW_URL);
        await expect(page.getByTestId('clock-today')).toContainText(`今日 ${clock.today.clocks} 钟`);
        await expect(page.getByTestId(`tech-${techId}`)).toContainText('男');
        await expect(page.getByTestId(`tech-${techId}`)).toContainText('专业技师');

        // 待上钟：回车或 F5 重叫
        const tabs = page.getByTestId('clock-tabs');
        await tabs.getByRole('tab', { name: /待上钟/ }).click();
        const row = page.getByTestId(`waiting-${s.sessionNo}`);
        await expect(row).toContainText(CLOCK_TECH.techNo);
        await expect(row).toContainText(tag);
        await row.click();
        await page.keyboard.press('F5');
        await expect(page.getByTestId('clock-recent')).toContainText(`已重叫：${CLOCK_TECH.techNo} 号`);

        // 上钟以后：上钟中的卡片倒计时每秒在走
        await send(page, 'post', `/api/clockroom/sessions/${sessionId}/start`);
        await page.reload();
        await tabs.getByRole('tab', { name: /上钟中/ }).click();
        const timer = page.getByTestId(`clock-timer-${s.sessionNo}`);
        await expect(timer).toHaveText(/^\d+:\d{2}$/);
        const first = await timer.textContent();
        await expect(timer).not.toHaveText(first ?? '', { timeout: 5_000 });
        await expect(page.getByTestId(`serving-${s.sessionNo}`)).toHaveAttribute('data-state', 'ok');

        // 预约到店带入派钟（预约是假的，只在页面里）：前台还没点这个项目 → 就地问派给谁，预约的技师排第一；Esc 不派
        await page.route('**/api/bookings/990777', (route) =>
          route.fulfill({
            json: {
              id: 990777,
              bookingNo: 'YYE2E0777',
              kind: 'technician',
              status: 'arrived',
              service: null,
              arrivalTagCode: tag,
              itemId: item,
              itemName: CLOCK_ITEM.name,
              technicianId: techId,
              memberName: null,
              guestName: 'E2E 预约客人',
            },
          }),
        );
        await page.goto(`${NEW_URL}?booking=990777`);
        const ask = page.getByTestId('clock-ask');
        await expect(ask).toContainText(`按预约派钟 · 手牌 ${tag}`);
        await expect(ask).toContainText('预约 YYE2E0777 到店（E2E 预约客人）');
        await expect(ask.getByRole('button').first()).toContainText(`预约的 ${CLOCK_TECH.techNo} 号`);
        await page.keyboard.press('Escape');
        await expect(page.getByTestId('ask-panel')).toHaveCount(0);
        await expect(page).not.toHaveURL(/booking=/);
        // 再进来一次、回车选预约的技师：真的提交一次（同旧版的派钟接口，带预约编号）；预约是假的，服务端整笔拒绝，不派、不挂账
        await page.goto(`${NEW_URL}?booking=990777`);
        await expect(ask).toContainText('按预约派钟');
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('clock-main')).toContainText('预约单不存在');
        expect((await getJson<ClockroomBoard>(page, '/api/clockroom')).sessions.filter((x) => x.technicianId === techId)).toHaveLength(1);
        await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      } finally {
        await dispatchTearDown(page, [tag]);
      }
    } finally {
      await techRestore(page, was);
    }
  });
});

const CLOCK_ITEM = { name: 'E2E前端线钟房足疗', category: 'E2E前端线', price: 8800, durationMinutes: 60, technicianRequired: true };
const CLOCK_TECH = { techNo: 'R96', name: 'E2E 前端线钟房乙', gender: 'male' as const };
type AdminTech = { id: number; techNo: string; name: string; gender: 'male' | 'female'; grade: string; kind: string; active: boolean };
type Items = { items: { id: number; name: string; active: boolean }[] };

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}
async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 建好要用的（照 frontline-screens 的做法）：专用技师（专业、上牌）、要技师的项目；发一张牌、派一个钟（不马上上钟 = 待上钟） */
async function dispatchSetUp(page: Page) {
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  const old = admin.technicians.find((x) => x.techNo === CLOCK_TECH.techNo);
  const body = { name: CLOCK_TECH.name, gender: CLOCK_TECH.gender, grade: 'professional', kind: '', active: true };
  if (!old) await send(page, 'post', '/api/admin/technicians', { ...body, techNo: CLOCK_TECH.techNo });
  else if (!old.active || old.kind !== '' || old.grade !== 'professional') await send(page, 'put', `/api/admin/technicians/${old.id}`, body);
  const t = (await getJson<ClockroomBoard>(page, '/api/clockroom')).technicians.find((x) => x.techNo === CLOCK_TECH.techNo)!;
  if (t.state !== 'on') await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: t.state === 'rest' ? 'back' : 'sign_in' });
  const found = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === CLOCK_ITEM.name);
  if (!found) await send(page, 'post', '/api/items', CLOCK_ITEM);
  else if (!found.active) await send(page, 'put', `/api/items/${found.id}`, { ...CLOCK_ITEM, active: true });
  const item = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === CLOCK_ITEM.name)!;
  const fb = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  const tag = fb.tags.filter((x) => x.zone === 'male' && x.kind === 'normal' && x.active && !x.locked && !x.visit).reverse()[1]!;
  await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'male', guestLabel: 'E2E 前端线钟房' }] });
  const visit = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((x) => x.code === tag.code)!.visit!;
  await send(page, 'post', '/api/clockroom/dispatch', {
    clientKey: randomUUID(),
    visitId: visit.id,
    itemId: item.id,
    tier: 'standard',
    quantity: 1,
    technicianId: t.id,
    callType: 'designated',
    startNow: false,
    expectedTotal: CLOCK_ITEM.price,
  });
  const session = (await getJson<ClockroomBoard>(page, '/api/clockroom')).sessions.find((s) => s.technicianId === t.id && s.status === 'waiting')!;
  expect(session, '派了钟、还没上钟').toBeTruthy();
  return { tag: tag.code, techId: t.id, item: item.id, sessionId: session.id };
}

/** 收拾（同 frontline-screens）：这位技师在钟上的下钟、没上钟的作废；客人挂的项目作废、来访撤销；技师下牌、停用；项目停用 */
async function dispatchTearDown(page: Page, tags: string[]) {
  const clock = await getJson<ClockroomBoard>(page, '/api/clockroom');
  const t = clock.technicians.find((x) => x.techNo === CLOCK_TECH.techNo);
  for (const s of clock.sessions.filter((x) => x.technicianId === t?.id)) {
    if (s.status === 'serving') await send(page, 'post', `/api/clockroom/sessions/${s.id}/finish`);
    else await send(page, 'post', `/api/clockroom/sessions/${s.id}/void`, { reason: 'E2E 收拾' });
  }
  const fb = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
  for (const tag of tags) {
    const visit = fb.tags.find((x) => x.code === tag)?.visit;
    if (!visit) continue;
    const v = await getJson<VisitDetail>(page, `/api/frontdesk/visits/${visit.id}`);
    if (v.status !== 'open') continue;
    for (const l of v.lines) if (l.status === 'active') await send(page, 'post', `/api/frontdesk/lines/${l.id}/void`, { reason: 'E2E 收拾' });
    await send(page, 'post', `/api/frontdesk/visits/${visit.id}/cancel`, { reason: 'E2E 收拾' });
  }
  const me = (await getJson<ClockroomBoard>(page, '/api/clockroom')).technicians.find((x) => x.techNo === CLOCK_TECH.techNo);
  if (me?.state === 'on' || me?.state === 'rest') await send(page, 'post', `/api/clockroom/technicians/${me.id}/state`, { action: me.state === 'rest' ? 'back' : 'sign_out' });
  if (me?.state === 'rest') await send(page, 'post', `/api/clockroom/technicians/${me.id}/state`, { action: 'sign_out' });
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  const a = admin.technicians.find((x) => x.techNo === CLOCK_TECH.techNo);
  if (a?.active) await send(page, 'put', `/api/admin/technicians/${a.id}`, { name: a.name, gender: a.gender, grade: a.grade, kind: a.kind, active: false });
  const it = (await getJson<Items>(page, '/api/catalog?all=1')).items.find((i) => i.name === CLOCK_ITEM.name);
  if (it?.active) await send(page, 'put', `/api/items/${it.id}`, { ...CLOCK_ITEM, active: false });
}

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
