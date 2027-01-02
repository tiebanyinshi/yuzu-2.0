// 前端线第二波 · 钟房（新版，docs/FRONTLINE_CLOCKROOM.md）：8.3.23 起换到原地址 /crm/clockroom、旧版删了（店主 2026-12-03 QM9、QM10），
//   /crm/new/clockroom 与 /crm/clockroom-old 跳回原地址。
//   ① 原地址能打开：页签（待派钟列前台点了没派的；叫号记录、点到技师 12.02 接上了，12-16 起整班上班、整班下班并成「点到」）、整页唯一的输入框、demo 的 F 键；这一页不派新钟；
//      页头没有「旧版」按钮；侧栏「新版」一栏不再列；F8 技师查询（技师板块第 1 批起，原来提示「暂未开放」）；
//   ② 管人（会改技师状态，只在门店电脑跑）：专用技师（R97）敲工号回车就地列出能做的事 → 上牌 → F3 暂离选原因 → F3 回来 → F2 下牌；
//   ③ 三台目标设备的四个尺寸下不横向溢出（在门店电脑这一组里另开窗口，只读）；
//   ④ 8.3.23 换到原地址之前照旧版补的（docs/FRONTLINE_CLOCKROOM.md 第 2.10 节）：
//      只读（每个尺寸都跑，看板与日志在页面里换成假数据，不写库）：看板点卡片只选中这位、不弹菜单（JF26）、页头今日统计、技师的性别等级与连续被退、「上钟中」倒计时与快到钟 / 超时标红、
//      「待上钟」、「钟房日志」全天与筛选、上钟播报的提示和链接、「结果待确认」带回（?resume=）、预约不是已到店的技师预约（?booking=）；
//      真的派一个钟（只在门店电脑跑）：专用技师（R86）、项目、在店客人，派钟不马上上钟 → 「待上钟」里 F5 重叫 → 上钟后「上钟中」倒计时在走 →
//      预约到店带入派钟就地问（预约是假的：问到预约的技师先 Esc，再进来回车提交一次，服务端拒绝、不派不挂账）；钟下钟、项目作废、来访撤销、技师停用、项目停用。
//   ⑤ 8.3.23 第二组（第 2.10 节 C-15 起）：只读（每个尺寸都跑，看板换成假数据、写的接口换成假的，只看发了什么）：多个工种与项目分类叠加筛、按状态排、
//      给空闲的叫号（8.3.44 起只在钟上的不叫）、暂离写回来排第几位与原因、暂离的不叫、暂离中直接下牌、取消休假、休假中停牌、批过的休假单「去销假」、休几天自填原因与「不自动上牌」、原因太短被拦；
//      真的做一遍（只在门店电脑跑，专用技师 R97）：叫空闲的号 → 暂离中下牌 → 休 1 天写原因 → 休假中停牌 → 复牌 → 休 1 天再取消 → 休 2 天不自动上牌 → 去销假；
//      结束时销假、复牌、下牌。
//   ⑦ 做到谁身上、按住不放（内测复盘，2027-01-01；只读，看板和写的接口都换成假的，只看发给了谁）：看板上刚下了牌的、别的机器下了牌的还是选中他，不滑到排第一的；
//      上一位的回话到了不把选中拉回去；按住回车、连按两下回车不替人选「下牌」；「全部上牌」、整班点到按住回车只算一下。
//   ⑥ 刚打开时数据分几次到（Issue #976，与房态页 #975 同一类）：钟房记录、叫号记录、技师查询晚到，右栏已经画出来的按钮不往下移（1280 × 720、1920 × 1080、360 × 800）。
// 依赖演示数据（seed-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。技师功能关着的临时打开，结束时恢复；专用技师结束时下牌，可重复执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { getJson } from './api';
import type { BoardSession, BoardTechnician, ClockEvent, ClockroomBoard } from '../src/shared/clockroom';
import type { CallInList, CallInRow } from '../src/shared/clockroom-alerts';
import type { TechLookup } from '../src/shared/clockroom-board';
import type { RollMode, RollRecord, ShiftRollView } from '../src/shared/clockroom-roll';
import type { CallLog } from '../src/shared/technician-timeouts';
import type { BoardTag, VisitDetail } from '../src/shared/frontdesk';
import type { TechLeave } from '../src/shared/technician-admin';
import { expectFits } from './fits';
import { loginToMain as login } from './portal';

const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:8080';
// 8.3.23 起换到原地址、旧版删了
const NEW_URL = '/crm/clockroom';
const TECH = { techNo: 'R97', name: 'E2E 前端线钟房' };
const DEVICES = [
  { width: 1920, height: 1080 },
  { width: 1280, height: 720 },
  { width: 1355, height: 903 },
  { width: 360, height: 800 },
] as const;

/** 技师板块第 1 批起钟房一打开是看板：要用技师牌（表格）的先点过去 */
async function openTechs(page: Page) {
  await page.getByTestId('clock-tab-techs').click();
  await expect(page.getByTestId('clock-table')).toBeVisible();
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

// 看板是定时取的：用例结束时常有一次还在路上，拦截随页面关掉就报「Response has been disposed」。先放开拦截
test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }));

test.describe('前端线 · 钟房（新版）', () => {
  test('原地址能打开：一打开是看板、技师牌等页签、一个输入框、demo 的 F 键；不派钟；没有「旧版」按钮、侧栏「新版」不再列、旧地址跳回来；F8 技师查询', async ({ page, isMobile }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      await page.goto(NEW_URL);
      const desk = page.getByTestId('clock-desk');
      await expect(desk).toBeVisible();
      const tabs = page.getByTestId('clock-tabs');
      for (const t of ['看板', '点到', '技师牌', '待派钟', '叫号记录']) await expect(tabs).toContainText(t);
      // 技师板块第 1 批：一打开停在看板（提醒条五格、工种页签、准备 / 等待 / 服务三段）；输入框还是一个
      await expect(page.getByTestId('clock-board')).toBeVisible();
      for (const a of ['short', 'accept', 'late', 'white', 'upcoming']) await expect(page.getByTestId(`board-alert-${a}`)).toBeVisible();
      for (const l of ['prep', 'wait', 'serve']) await expect(page.getByTestId(`board-lane-${l}`)).toBeVisible();
      await expect(desk.locator('input:not([type="checkbox"])')).toHaveCount(1);
      await openTechs(page);
      await expect(desk).not.toContainText('一次派多张');
      if (!isMobile) {
        const fkeys = page.getByTestId('clock-fkeys');
        for (const k of ['F2 上牌 / 下牌', 'F3 暂离 / 回来', 'F4 调排位', 'F5 叫号', 'F10 停牌 / 复牌']) await expect(fkeys).toContainText(k);
      }
      await expect(page.getByTestId('clock-old')).toHaveCount(0);
      await expect(page.getByTestId('frontline-nav-clockroom')).toHaveCount(0);

      // 待派钟（需求方 2026-12-01）：列柚子现成的「前台点了没派的」；F8 技师查询（技师板块第 1 批，原来写「暂未开放」）
      await page.getByRole('tab', { name: /待派钟/ }).click();
      await expect(page.getByTestId('clock-pending')).toContainText('补派不另收费');
      // 技师 12.02：叫号记录（今天叫号几次、超时几次）；技师板块第 1 批：整班上班、整班下班并成「点到」，左上班右下班同时摆出来（只看不点）
      await page.getByRole('tab', { name: /叫号记录/ }).click();
      await expect(page.getByTestId('clock-calls-sum')).toContainText('今天叫号');
      await page.getByRole('tab', { name: '点到' }).click();
      for (const side of ['on', 'off']) await expect(page.getByTestId(`roll-col-${side}`).getByTestId('roll-shifts')).toBeAttached();
      await expect(page.getByTestId('roll-counts-on')).toContainText('应到');
      await expect(page.getByTestId('roll-counts-off')).toContainText('白板');
      // Shift + ← → 换栏：正在点的那一栏跟着换
      await page.keyboard.press('Shift+ArrowRight');
      await expect(page.getByTestId('roll-col-off')).toHaveAttribute('data-active', 'true');
      await page.keyboard.press('Shift+ArrowLeft');
      await expect(page.getByTestId('roll-col-on')).toHaveAttribute('data-active', 'true');
      await page.getByRole('tab', { name: /技师牌/ }).click();
      await page.keyboard.press('F8');
      await expect(page.getByTestId('clock-lookup').or(page.getByText('先选中一位技师'))).toBeVisible();
      await expect(page.getByText('「今天的班」暂未开放')).toHaveCount(0);
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      // 用鼠标点「qb 全部上牌」= 输 qb 回车（S2 流程测试 #10）：先说清上谁、跳过谁，再点一次或回车才上；这里只点一次、不上
      if (!isMobile) {
        await page.getByTestId('clock-all-on').click();
        await expect(page.getByText(/^全部上牌：.*共 \d+ 位|^没有可以上牌的/).first()).toBeVisible();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      }
      await expectFits(page);

      // 8.3.23 起旧版删了：/crm/new/clockroom 与 -old（书签、站内通知里还有）跳回原地址，查询参数照带
      for (const from of ['/crm/new/clockroom', `${NEW_URL}-old`]) {
        await page.goto(`${from}?tab=x`);
        await expect(page, from).toHaveURL(new RegExp(`${NEW_URL}\\?tab=x$`));
        await expect(page.getByTestId('clock-desk')).toBeVisible();
      }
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
      expect((await page.request.post('/api/admin/technicians', { data: { ...TECH, gender: 'female', grade: 'professional' } })).ok()).toBe(true);
    }
    const techOf = async () => ((await (await page.request.get('/api/clockroom')).json()) as ClockroomBoard).technicians.find((t) => t.techNo === TECH.techNo)!;
    // 上次中断留下的：回来、下牌
    let t = await techOf();
    if (t.state === 'rest') await page.request.post(`/api/clockroom/technicians/${t.id}/state`, { data: { action: 'back' } });
    t = await techOf();
    if (t.state === 'on') await page.request.post(`/api/clockroom/technicians/${t.id}/state`, { data: { action: 'sign_out' } });
    try {
      await page.goto(NEW_URL);
      await openTechs(page);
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

// ── 8.3.23 换到原地址之前照旧版补的 ──

const FAKE_NOW = () => Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
/** 一位假技师（只在页面里，不进库）：编号从 990001 起，免得撞上库里的 */
function fakeTech(id: number, techNo: string, p: Partial<BoardTechnician>): BoardTechnician {
  return {
    id,
    techNo,
    name: `E2E 假技师${techNo}`,
    gender: 'male',
    grade: 'professional',
    allItems: p.allItems ?? ((p.skillItems?.length ?? 0) === 0 && (p.skills?.length ?? 0) === 0),
    skills: [],
    skillItems: [],
    active: true,
    sortOrder: 0,
    note: '',
    isSynthetic: true,
    suspendedAt: null,
    suspendedReason: null,
    nickname: '',
    kind: '',
    extraKinds: [],
    hiredOn: null,
    leftOn: null,
    groupId: null,
    heightCm: null,
    weightKg: null,
    star: null,
    listed: true,
    intro: '',
    skillTags: [],
    customerVisible: false,
    state: 'on',
    position: 90 + (id % 10),
    kindPositions: { '': 90 + (id % 10) },
    busy: null,
    booking: null,
    waiting: 0,
    todayClocks: 0,
    rejectStreak: 0,
    groupName: null,
    shiftToday: null,
    restToday: false,
    approvedLeave: null,
    offAfterSession: false,
    overtime: false,
    away: null,
    ...p,
    totalPosition: p.totalPosition ?? (p.position === undefined ? 90 + (id % 10) : p.position),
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
/**
 * 看板换成「真的 + 三位假技师」：X91 超时（女、优选、连续被退 2 次）、X93 快到钟、X92 派了 6 分钟还没到；今日 7 钟。
 * extra：再加的假技师（第二组用）；返回最近一次给页面的看板（假的写接口回它）
 */
async function fakeBoard(page: Page, extra: () => BoardTechnician[] = () => []) {
  let last: ClockroomBoard | null = null;
  await page.route('**/api/clockroom', async (route) => {
    const res = await route.fetch();
    const b = (await res.json()) as ClockroomBoard;
    const now = FAKE_NOW();
    const over = fakeTech(990001, 'X91', { gender: 'female', grade: 'premium', rejectStreak: 2, busy: { sessionId: 990101, status: 'serving' } });
    const wait = fakeTech(990002, 'X92', { busy: { sessionId: 990102, status: 'waiting' } });
    const soon = fakeTech(990003, 'X93', { gender: 'female', grade: 'professional', busy: { sessionId: 990103, status: 'serving' } });
    b.technicians = [...b.technicians, over, wait, soon, ...extra()];
    b.sessions = [
      ...b.sessions,
      fakeSession(990103, soon, { startedAt: iso(now - 56 * 60_000), plannedEnd: iso(now + 4 * 60_000) }),
      fakeSession(990101, over, { startedAt: iso(now - 63 * 60_000), plannedEnd: iso(now - 3 * 60_000) }),
      fakeSession(990102, wait, { status: 'waiting', callType: 'rotation', createdAt: iso(now - 6 * 60_000) }),
    ];
    b.today = { clocks: 7, designated: 3, rotation: 4, call: 0 };
    b.rules = { ...b.rules, remindMinutes: 5 };
    last = b;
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
          technicianId: null,
          techNo: t,
          techName: `E2E 假技师${t}`,
          sessionNo: null,
          staffName: 'E2E',
          text: `E2E 假记录 ${i}`,
        };
      }),
    }),
  );
  return () => last;
}

test.describe('前端线 · 钟房（新版）· 技师板块第 1 批', () => {
  test('只读：缺技师面板里今天排休的点「叫来加班」，带操作编号发出，回复写在那一行；没收到结果的关了面板再开也先处理（第 3 批的接口，假数据）', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '假数据、只读，门店电脑跑一次');
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const rest = fakeTech(990201, 'X95', { kind: 'E2E 缺人工种', state: 'off', restToday: true });
      // 看板：多一位今天排休的、这个工种缺 1 位等了 6 分钟
      await page.route('**/api/clockroom', async (route) => {
        const res = await route.fetch();
        const b = (await res.json()) as ClockroomBoard;
        b.technicians = [...b.technicians, rest];
        b.shortage = [{ kind: 'E2E 缺人工种', orders: 1, idle: 0, short: 1, since: iso(FAKE_NOW() - 6 * 60_000) }];
        await route.fulfill({ response: res, json: b });
      });
      const sent: { clientKey?: string }[] = [];
      let rows: CallInRow[] = [];
      let failNext = false;
      await page.route('**/api/clockroom/call-ins', (route) => route.fulfill({ json: { businessDate: '2026-12-17', serverTime: iso(FAKE_NOW()), rows } satisfies CallInList }));
      await page.route(`**/api/clockroom/technicians/${rest.id}/call-in`, async (route) => {
        sent.push(route.request().postDataJSON() as { clientKey?: string });
        if (failNext) return route.fulfill({ status: 502, json: { error: { code: 'BAD_GATEWAY', message: '网关出错' } } });
        rows = [
          {
            id: 1,
            technicianId: rest.id,
            techNo: rest.techNo,
            techName: rest.name,
            note: '',
            calledAt: iso(FAKE_NOW()),
            calledBy: 'E2E',
            answer: null,
            answeredAt: null,
            answerNote: '',
            signedInAt: null,
          },
        ];
        await route.fulfill({ json: { id: 1, pushed: true } });
      });
      await page.goto(NEW_URL);
      await expect(page.getByTestId('board-alert-short')).toContainText('1');
      await page.getByTestId('board-alert-short').click();
      await expect(page.getByTestId(`board-fill-${rest.id}`)).toContainText('今天排休');
      await page.getByTestId(`board-callin-${rest.id}`).click();
      await expect(page.getByTestId(`board-callin-state-${rest.id}`)).toContainText('还没回');
      await expect(page.getByTestId(`board-callin-${rest.id}`)).toHaveText('再叫一次');
      expect(sent).toHaveLength(1);
      expect(sent[0]!.clientKey).toMatch(/^[0-9a-f-]{36}$/);
      // 技师回了「马上到」：下一次取回复写上
      rows = [{ ...rows[0]!, answer: 'coming', answeredAt: iso(FAKE_NOW()) }];
      await page.getByTestId('board-alert-short').click();
      await page.getByTestId('board-alert-short').click();
      await expect(page.getByTestId(`board-callin-state-${rest.id}`)).toContainText('马上到');
      // 结果待确认（Codex P1，PR #735）：再叫一次没收到结果；关了面板再开，面板照存着的那一笔认，按钮锁住，不另起编号
      failNext = true;
      await page.getByTestId(`board-callin-${rest.id}`).click();
      await expect(page.getByTestId('pending-check')).toBeVisible();
      expect(sent).toHaveLength(2);
      await page.getByTestId('board-alert-short').click();
      await page.getByTestId('board-alert-short').click();
      await expect(page.getByTestId(`board-fill-${rest.id}`)).toBeVisible();
      await expect(page.getByTestId('pending-check')).toBeVisible();
      await expect(page.getByTestId(`board-callin-${rest.id}`)).toBeDisabled();
      expect(sent).toHaveLength(2);
    } finally {
      // 假的那一笔没真发到门店系统：只清本机记录，不去服务端作废
      await page.evaluate(() => localStorage.removeItem('yuzu.frontdeskPending.v1'));
      await techRestore(page, was);
    }
  });
});

test.describe('前端线 · 钟房（新版）· 8.3.23 照旧版补的', () => {
  test('只读：今日统计、性别等级与连续被退、上钟中倒计时与超时标红、待上钟、钟房日志、上钟播报提示、结果待确认带回、预约核对', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      await fakeBoard(page);
      await page.goto(NEW_URL);
      // 看板点卡片（JF26，店主 2026-12-17）：只选中这位，不弹菜单；操作在右栏那一排，叫了没到的写一句为什么有几样是灰的
      const card = page.getByTestId('board-card-990002');
      await card.click();
      await expect(card).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(page.getByTestId('clock-detail')).toContainText('X92 号');
      await expect(page.getByTestId('clock-acts-busy')).toHaveText('叫了还没到房：下钟后才能暂离、休假、停牌、下牌');
      await expect(page.getByTestId('clock-acts')).toContainText('重叫');
      await openTechs(page);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      // 页头今日统计（同旧版的页头）
      await expect(page.getByTestId('clock-today')).toContainText('今日 7 钟（点钟 3 · 轮钟 4）');
      // 技师牌：性别、等级、连续被退几次；在钟上的标超时 / 快到钟
      const over = page.getByTestId('tech-990001');
      await expect(over).toContainText('女');
      await expect(over).toContainText('资深技师');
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
      await expect(page.getByTestId('clock-detail-traits')).toContainText('资深技师 · 已连续被退 2 次');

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

  test('待上钟：选好一位以后前面那一钟先走了，回车还是给他上钟；选中的这位自己走了就谁也不选，不给下一位开始计时', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '假数据、只读，门店电脑跑一次');
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      // 三位假技师都在准备中（泡池派的钟）：回车就是确认到岗、开始计时
      const ids = [990111, 990112, 990113, 990114];
      const gone = new Set<number>();
      const started: number[] = [];
      await page.route('**/api/clockroom', async (route) => {
        const res = await route.fetch();
        const b = (await res.json()) as ClockroomBoard;
        const now = FAKE_NOW();
        for (const [i, id] of ids.entries()) {
          if (gone.has(id)) continue;
          const t = fakeTech(990011 + i, `X8${i + 1}`, { busy: { sessionId: id, status: 'waiting' } });
          b.technicians.push(t);
          b.sessions.push(fakeSession(id, t, { status: 'waiting', createdAt: iso(now - (9 - i) * 60_000), prepUntil: iso(now + 30 * 60_000) }));
        }
        await route.fulfill({ response: res, json: b });
      });
      await page.route('**/api/clockroom/sessions/*/start', async (route) => {
        const id = Number(/sessions\/(\d+)\/start/.exec(route.request().url())![1]);
        started.push(id);
        gone.add(id);
        await route.fulfill({ json: {} });
      });
      await page.goto(NEW_URL);
      await page
        .getByTestId('clock-tabs')
        .getByRole('tab', { name: /待上钟/ })
        .click();
      const rowOf = (id: number) => page.getByTestId(`waiting-E2EF${id % 100}`);
      await expect(rowOf(990114)).toBeVisible();
      // 库里原来就有待上钟的排在前面：一直按 ↓ 到 X82
      const before = await page
        .getByTestId('clock-waiting')
        .locator('tr[data-testid^="waiting-"]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
      for (let i = 0; i < before.indexOf('waiting-E2EF12'); i++) await page.keyboard.press('ArrowDown');
      // X81 在手机上点了到岗，从清单里走了：原来的第 2 行变成 X83
      gone.add(990111);
      await expect(rowOf(990111)).toHaveCount(0, { timeout: 25_000 });
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText('X82 号');
      await expect(rowOf(990112)).toHaveCount(0);
      expect(started, '上钟的是选中的 X82').toEqual([990112]);
      // 再按一下回车：不接着给下一位上钟，说一句要先选
      await page.keyboard.press('Enter');
      await expect(page.getByText('刚才选中的那一钟已经不在待上钟里了').first()).toBeVisible();
      expect(started).toEqual([990112]);
      // ↓ 选到顶上来的 X83，再回车才上钟
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
      await expect(rowOf(990113)).toHaveCount(0);
      expect(started).toEqual([990112, 990113]);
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
        await openTechs(page);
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
        // 预约的这位还在钟上：先说前面还有几位，客人愿意等才派（防并发 BK26）
        await expect(ask).toContainText('现在不空');
        await expect(ask).toContainText('前面还有 1 位');
        await ask.getByRole('button', { name: /客人愿意等/ }).click();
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

// ── 8.3.23 第二组 ──

const G2 = { footKind: 'E2E足疗工', spaKind: 'E2E按摩工', footCat: 'E2E足疗类', spaCat: 'E2E推拿类' };
/** 第二组的假技师：X98 已带、X94 空闲（足疗工，排第 1、2 位）、X95 暂离、X96 今天休假（按摩工）、X97 批过的休假单（足疗工） */
/** X95 号暂离开始的时刻（页面按门店时区写成「HH:MM 起」） */
const AWAY_SINCE = '2026-12-04T04:30:00.000Z';
const g2Techs = (): BoardTechnician[] => [
  fakeTech(990008, 'X98', { kind: G2.footKind, allItems: false, skills: [G2.footCat], skillItems: [{ id: 9901, name: G2.footCat, category: G2.footCat }], position: 1, todayClocks: 3 }),
  fakeTech(990004, 'X94', { kind: G2.footKind, allItems: false, skills: [G2.footCat], skillItems: [{ id: 9901, name: G2.footCat, category: G2.footCat }], position: 2 }),
  // 8.3.44（钟房接口第 7 项）：暂离带回来排第几位、原因、几点开始的
  fakeTech(990005, 'X95', {
    kind: G2.spaKind,
    allItems: false,
    skills: [G2.spaCat],
    skillItems: [{ id: 9902, name: G2.spaCat, category: G2.spaCat }],
    state: 'rest',
    position: null,
    away: { position: 2, reason: '用餐', since: AWAY_SINCE },
  }),
  fakeTech(990006, 'X96', { kind: G2.spaKind, allItems: false, skills: [G2.spaCat], skillItems: [{ id: 9902, name: G2.spaCat, category: G2.spaCat }], state: 'leave', position: null }),
  fakeTech(990007, 'X97', {
    kind: G2.footKind,
    allItems: false,
    skills: [G2.footCat],
    skillItems: [{ id: 9901, name: G2.footCat, category: G2.footCat }],
    state: 'leave',
    position: null,
    approvedLeave: { id: 990400, fromDate: '2026-12-01', toDate: '2026-12-09', leaveType: 'annual' },
  }),
];
/** 表里列出来的假技师（按表里的先后） */
const fakeRows = (page: Page) =>
  page
    .getByTestId('clock-table')
    .locator('[data-testid^="tech-99000"]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')));
/** 清掉敲的字、筛选，再敲工号选中这一位 */
async function pickTech(page: Page, techNo: string, id: number) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.type(techNo, { delay: 30 });
  await expect(page.getByTestId(`tech-${id}`)).toBeVisible();
  await expect(page.getByTestId('clock-detail')).toContainText(`${techNo} 号`);
}

test.describe('前端线 · 钟房（新版）· 8.3.23 第二组', () => {
  test('只读：多个工种与项目分类叠加筛、按状态排、给空闲的叫号（在钟上的不叫）、暂离写排位与原因、暂离中下牌、取消休假、休假中停牌、去销假、休几天自填原因与不自动上牌', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const last = await fakeBoard(page, g2Techs);
      // 写的接口都换成假的（只在页面里，不写库）：记下发了什么，回一张看板
      const sent: { url: string; body: Record<string, unknown> }[] = [];
      for (const url of ['**/api/clockroom/calls', '**/api/clockroom/technicians/*/state', '**/api/clockroom/technicians/*/leave-days']) {
        await page.route(url, async (route) => {
          sent.push({ url: new URL(route.request().url()).pathname, body: route.request().postDataJSON() as Record<string, unknown> });
          await route.fulfill({ json: last() });
        });
      }
      await page.goto(NEW_URL);
      await openTechs(page);
      await expect(page.getByTestId('clock-desk')).toBeVisible();

      // 工种可以多选、项目分类可以多选，与别的条件叠加（同旧版钟房）
      await page.getByTestId(`chip-kind-${G2.footKind}`).click();
      for (const id of [990008, 990004, 990007]) await expect(page.getByTestId(`tech-${id}`)).toBeVisible();
      await expect(page.getByTestId('tech-990005')).toHaveCount(0);
      await expect(page.getByTestId('tech-990001')).toHaveCount(0);
      await page.getByTestId(`chip-kind-${G2.spaKind}`).click();
      await expect(page.getByTestId('tech-990005')).toBeVisible();
      await expect(page.getByTestId('tech-990001')).toHaveCount(0);
      await page.getByTestId('chip-cats').click();
      await page.getByTestId(`chip-cat-${G2.spaCat}`).click();
      await expect(page.getByTestId('tech-990006')).toBeVisible();
      await expect(page.getByTestId('tech-990004')).toHaveCount(0);
      await page.getByTestId(`chip-cat-${G2.footCat}`).click();
      await expect(page.getByTestId('tech-990004')).toBeVisible();
      await page.getByTestId('chip-clear').click();
      await expect(page.getByTestId('tech-990001')).toBeVisible();

      // 按状态排：空闲在已带前面（按排位是已带的 X98 排第 1 位在前）；F12 里也能换；Esc 清掉
      await page.getByTestId(`chip-kind-${G2.footKind}`).click();
      expect(await fakeRows(page)).toEqual(['tech-990008', 'tech-990004', 'tech-990007']);
      await page.getByTestId('chip-sort').click();
      expect(await fakeRows(page)).toEqual(['tech-990004', 'tech-990008', 'tech-990007']);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('chip-sort')).toHaveAttribute('aria-pressed', 'false');
      const ask = page.getByTestId('clock-ask');
      await page.keyboard.press('F12');
      await expect(ask).toContainText('按状态排');
      await page.keyboard.press('Escape');

      // F5 叫号：空闲的直接叫（不带钟单）；8.3.44 起只在钟上的不叫（需求方：只重叫派了钟还没到房的，服务端也拒）；暂离的不叫
      await pickTech(page, 'X94', 990004);
      await page.keyboard.press('F5');
      await expect(page.getByTestId('clock-recent')).toContainText('已叫：X94 号');
      expect(sent.at(-1)).toEqual({ url: '/api/clockroom/calls', body: { technicianId: 990004 } });
      await pickTech(page, 'X91', 990001);
      const sentBefore = sent.length;
      await page.keyboard.press('F5');
      await expect(page.getByText('X91 号在钟上（已经到房），不用重叫')).toBeVisible();
      expect(sent.length).toBe(sentBefore);
      await pickTech(page, 'X95', 990005);
      // 暂离：排位一列写回来排第几位，状态写原因与几点开始的，详情里也写
      await expect(page.getByTestId('tech-990005')).toContainText('暂离（用餐）');
      await expect(page.getByTestId('tech-990005')).toContainText(' 起');
      await expect(page.getByTestId('clock-away')).toContainText('回来排第 2 位');
      const before = sent.length;
      await page.keyboard.press('F5');
      await expect(page.getByText('X95 号现在是「暂离」，不能叫号')).toBeVisible();
      // 暂离中直接下牌（同旧版）
      await expect(page.getByTestId('clock-acts')).toContainText('下牌');
      await page.keyboard.press('F2');
      await expect(page.getByTestId('clock-recent')).toContainText('下牌了（暂离中直接下牌）');
      expect(sent.slice(before)).toEqual([{ url: '/api/clockroom/technicians/990005/state', body: { action: 'sign_out' } }]);

      // 今天的休假：F6 取消（回到未上牌）；F10 休假中也能停牌（问原因，Esc 不停）
      await pickTech(page, 'X96', 990006);
      await expect(page.getByTestId('clock-acts')).toContainText('取消休假');
      await page.keyboard.press('F6');
      await expect(page.getByTestId('clock-recent')).toContainText('取消了今天的休假');
      expect(sent.at(-1)).toEqual({ url: '/api/clockroom/technicians/990006/state', body: { action: 'sign_out' } });
      await page.keyboard.press('F10');
      await expect(ask).toContainText('他在休假，停牌后回到未上牌');
      await page.keyboard.press('Escape');

      // 批过的休假单：钟房不能取消；详情里「去销假」、F6 问一句再去技师管理的休假名册
      await pickTech(page, 'X97', 990007);
      await expect(page.getByTestId('clock-detail-leave')).toContainText('2026-12-01 至 2026-12-09 · 年假');
      await expect(page.getByTestId('clock-leave-revoke')).toHaveAttribute('href', '/crm/technicians/leaves');
      await page.keyboard.press('F2');
      await expect(page.getByText('X97 号的休假是批过的休假单，钟房不能取消')).toBeVisible();
      await page.keyboard.press('F6');
      await expect(ask).toContainText('技师管理 → 休假名册');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/crm\/technicians\/leaves$/);
      await expect(page.getByTestId('technician-admin')).toBeVisible();

      // 休几天：自填原因、选不自动上牌（发的就是旧版的休假单接口）；休 1 天的原因太短被拦、写够了记成「类型：原因」
      await page.goto(NEW_URL);
      await openTechs(page);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      await pickTech(page, 'X94', 990004);
      await page.keyboard.press('F6');
      await expect(ask).toContainText('休几天');
      await page.keyboard.type('3');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('哪一种假');
      await page.keyboard.press('1');
      await expect(ask).toContainText('原因');
      await page.keyboard.insertText('回老家');
      await page.keyboard.press('Enter');
      await expect(ask).toContainText('休完以后自动上牌吗');
      await page.keyboard.press('2');
      await expect(page.getByTestId('clock-recent')).toContainText('休假 3 天（事假，休完不自动上牌）：回老家');
      expect(sent.at(-1)).toMatchObject({ url: '/api/clockroom/technicians/990004/leave-days', body: { days: 3, leaveType: 'personal', reason: '回老家', autoReturn: false } });
      expect(typeof sent.at(-1)!.body.clientKey).toBe('string');
      await pickTech(page, 'X98', 990008);
      const count = sent.length;
      await page.keyboard.press('F6');
      await page.keyboard.press('Enter');
      await page.keyboard.press('2');
      await page.keyboard.insertText('病');
      await page.keyboard.press('Enter');
      // 只敲了 1 个字：留在这一问，接着敲就行，天数、哪一种假不用重选（试营业前排查，2026-12-31）
      await expect(page.getByTestId('ask-hint')).toContainText('原因至少写 2 个字');
      expect(sent.length).toBe(count);
      await page.keyboard.insertText('了，发烧');
      await expect(page.getByTestId('ask-hint')).toHaveCount(0);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText('今天休假（病假）：病了，发烧');
      expect(sent.at(-1)).toMatchObject({ url: '/api/clockroom/technicians/990008/state', body: { action: 'leave', reason: '病假：病了，发烧' } });
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
      await expectFits(page);
    } finally {
      await techRestore(page, was);
    }
  });

  test('真的做一遍：叫空闲的号 → 暂离中下牌 → 休 1 天写原因 → 休假中停牌、复牌 → 再休 1 天取消 → 休 2 天不自动上牌 → 去销假', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会改技师状态，只在门店电脑尺寸跑一次');
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const was = await techOn(page);
    const admin = await getJson<{ technicians: { techNo: string }[] }>(page, '/api/admin/technicians');
    if (!admin.technicians.some((x) => x.techNo === TECH.techNo)) await send(page, 'post', '/api/admin/technicians', { ...TECH, gender: 'female', grade: 'professional' });
    const techOf = async () => (await getJson<ClockroomBoard>(page, '/api/clockroom')).technicians.find((t) => t.techNo === TECH.techNo)!;
    const eventsOf = async () => (await getJson<ClockEvent[]>(page, '/api/clockroom/events')).filter((e) => e.techNo === TECH.techNo);
    await r97Reset(page, await techOf());
    const t0 = Date.now() - 5_000;
    try {
      const t = await techOf();
      await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_in' });
      await page.goto(NEW_URL);
      await openTechs(page);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      const recent = page.getByTestId('clock-recent');
      const ask = page.getByTestId('clock-ask');

      // 叫空闲的号：记一条手动叫号（主播报终端念）
      await pickTech(page, TECH.techNo, t.id);
      await page.keyboard.press('F5');
      await expect(recent).toContainText(`已叫：${TECH.techNo} 号`);
      await expect.poll(async () => (await getJson<ClockroomBoard>(page, '/api/clockroom')).calls.some((c) => c.technicianId === t.id && c.kind === 'manual' && Date.parse(c.at) >= t0)).toBe(true);

      // 暂离中直接下牌
      await page.keyboard.press('F3');
      await expect(ask).toContainText('为什么暂离');
      await page.keyboard.press('Enter');
      // 照后面几步：先等页面写出「暂离」（看板已经换成暂离以后的）再按 F2，不只看接口（main f6aec15 按早了，提示少了后半句）
      await expect(recent).toContainText('暂离（');
      await expect.poll(async () => (await techOf()).state).toBe('rest');
      await page.keyboard.press('F2');
      await expect(recent).toContainText('下牌了（暂离中直接下牌）');
      await expect.poll(async () => (await techOf()).state).toBe('off');

      // 休 1 天、自填原因：记成「事假：原因」
      await page.keyboard.press('F6');
      await page.keyboard.press('Enter');
      await page.keyboard.press('1');
      await page.keyboard.insertText('E2E家里有事');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('今天休假（事假）：E2E家里有事');
      await expect.poll(async () => (await techOf()).state).toBe('leave');
      await expect.poll(async () => (await eventsOf()).some((e) => e.kind === 'leave' && e.text === '事假：E2E家里有事')).toBe(true);

      // 休假中停牌（回到未上牌）、再按两次 F10 复牌
      await page.keyboard.press('F10');
      await expect(ask).toContainText('他在休假');
      await page.keyboard.insertText('E2E休假中停牌');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('停牌了（E2E休假中停牌）');
      await expect.poll(async () => (await techOf()).suspendedAt).not.toBeNull();
      expect((await techOf()).state).toBe('off');
      await page.keyboard.press('F10');
      await expect(page.getByText('再按一次 F10 确认')).toBeVisible();
      await page.keyboard.press('F10');
      await expect(recent).toContainText('复牌了');
      await expect.poll(async () => (await techOf()).suspendedAt).toBeNull();

      // 再休 1 天（原因空着记类型），F6 取消休假：回到未上牌
      await page.keyboard.press('F6');
      await page.keyboard.press('Enter');
      await page.keyboard.press('3');
      await page.keyboard.press('Enter');
      await expect(recent).toContainText('今天休假（调休）');
      await expect.poll(async () => (await techOf()).state).toBe('leave');
      await page.keyboard.press('F6');
      await expect(recent).toContainText('取消了今天的休假');
      await expect.poll(async () => (await techOf()).state).toBe('off');
      await expect.poll(async () => (await eventsOf()).some((e) => e.kind === 'sign_out' && e.text.startsWith('取消休假'))).toBe(true);

      // 休 2 天、自填原因、不自动上牌：记成休假单（店主有名册权限，直接批准）；F6 问一句、去技师管理销假
      await page.keyboard.press('F6');
      await page.keyboard.type('2');
      await page.keyboard.press('Enter');
      await page.keyboard.press('4');
      await page.keyboard.insertText('E2E回老家');
      await page.keyboard.press('Enter');
      await page.keyboard.press('2');
      await expect(recent).toContainText('休假 2 天（年假，休完不自动上牌）：E2E回老家');
      await expect.poll(async () => (await techOf()).approvedLeave?.leaveType ?? null).toBe('annual');
      const leaveId = (await techOf()).approvedLeave!.id;
      const leave = (await getJson<TechLeave[]>(page, '/api/technician-admin/leaves?status=approved')).find((l) => l.id === leaveId)!;
      expect([leave.days, leave.reason]).toEqual([2, 'E2E回老家']);
      await expect(page.getByTestId('clock-leave-revoke')).toBeVisible();
      await page.keyboard.press('F6');
      await expect(ask).toContainText('去技师管理销假');
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/crm\/technicians\/leaves$/);
      await page.getByTestId('tech-leaves-filter-approved').click();
      await expect(page.getByTestId(`tech-leave-cancel-${leaveId}`)).toBeVisible();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    } finally {
      await r97Reset(page, await techOf());
      await techRestore(page, was);
    }
  });
});

/** R97 收拾：批过的休假单销假、停牌的复牌，再下牌（未上牌） */
async function r97Reset(page: Page, t: BoardTechnician) {
  if (t.approvedLeave) await send(page, 'post', `/api/technician-admin/leaves/${t.approvedLeave.id}/cancel`, { reason: 'E2E 收拾' });
  if (t.suspendedAt) await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'resume', clientKey: randomUUID() });
  const now = (await getJson<ClockroomBoard>(page, '/api/clockroom')).technicians.find((x) => x.id === t.id)!;
  if (now.state !== 'off') await send(page, 'post', `/api/clockroom/technicians/${t.id}/state`, { action: 'sign_out' });
}

const CLOCK_ITEM = { name: 'E2E前端线钟房足疗', category: 'E2E前端线', price: 8800, durationMinutes: 60, technicianRequired: true };
// 工号只给这份用：原来和 frontline-rooms 同用 R96，那边先跑会把他建成女技师
const CLOCK_TECH = { techNo: 'R86', name: 'E2E 前端线钟房乙', gender: 'male' as const };
type AdminTech = { id: number; techNo: string; name: string; gender: 'male' | 'female'; grade: string; kind: string; allItems?: boolean; active: boolean };
type Items = { items: { id: number; name: string; active: boolean }[] };

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 建好要用的（照 frontline-screens 的做法）：专用技师（专业、上牌）、要技师的项目；发一张牌、派一个钟（不马上上钟 = 待上钟） */
async function dispatchSetUp(page: Page) {
  const admin = await getJson<{ technicians: AdminTech[] }>(page, '/api/admin/technicians');
  const old = admin.technicians.find((x) => x.techNo === CLOCK_TECH.techNo);
  const body = { name: CLOCK_TECH.name, gender: CLOCK_TECH.gender, grade: 'professional', kind: '', allItems: true, active: true };
  if (!old) await send(page, 'post', '/api/admin/technicians', { ...body, techNo: CLOCK_TECH.techNo });
  else if (!old.active || old.kind !== '' || old.grade !== 'professional' || !old.allItems) await send(page, 'put', `/api/admin/technicians/${old.id}`, body);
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

// ── 内测复盘（2027-01-01）：做到谁身上、按住不放 ──

/**
 * 看板上只有这几位假技师（X71 排前），写的接口都换成假的：按发来的动作改这几位的状态、回看板，记下发给了谁。
 * hold：压住这一位的那一次，放开才回话
 */
async function fakeSigns(page: Page, start: Record<string, 'on' | 'off'>) {
  const ids: Record<string, number> = { X71: 990071, X72: 990072, X73: 990073 };
  const nos = Object.keys(start);
  const state = { ...start };
  const sent: string[] = [];
  const ctl: { hold: { no: string; gate: Promise<void> } | null } = { hold: null };
  let base: ClockroomBoard | null = null;
  const board = (): ClockroomBoard => {
    let at = 0;
    const technicians = nos.map((no) => {
      const position = state[no] === 'on' ? (at += 1) : null;
      return fakeTech(ids[no]!, no, { kind: 'E2E 复盘工种', state: state[no]!, position, kindPositions: position ? { 'E2E 复盘工种': position } : {} });
    });
    return { ...base!, technicians, sessions: [], pending: [], serverTime: iso(FAKE_NOW()) };
  };
  await page.route('**/api/clockroom', async (route) => {
    // 底子只向服务器要一次（班次、营业日），后面的重取都在这里回
    base ??= (await (await route.fetch()).json()) as ClockroomBoard;
    await route.fulfill({ json: board() });
  });
  const noOf = (id: number) => nos.find((no) => ids[no] === id)!;
  await page.route('**/api/clockroom/technicians/*/state', async (route) => {
    const no = noOf(Number(/technicians\/(\d+)\/state/.exec(route.request().url())![1]));
    const { action } = route.request().postDataJSON() as { action: string };
    sent.push(`${no} ${action}`);
    if (ctl.hold?.no === no) await ctl.hold.gate;
    state[no] = action === 'sign_in' ? 'on' : 'off';
    await route.fulfill({ json: board() });
  });
  await page.route('**/api/clockroom/calls', async (route) => {
    sent.push(`${noOf((route.request().postDataJSON() as { technicianId: number }).technicianId)} call`);
    await route.fulfill({ json: {} });
  });
  await page.route('**/api/clockroom/sign-in-all', async (route) => {
    sent.push('sign-in-all');
    for (const no of nos) state[no] = 'on';
    await route.fulfill({ json: board() });
  });
  return { ids, state, sent, ctl };
}
/** 按住回车不放：第一下以后系统接着自动重复几下 */
async function holdEnter(page: Page) {
  for (let i = 0; i < 6; i++) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(120);
  }
  await page.keyboard.up('Enter');
}

test.describe('前端线 · 钟房（新版）· 做到谁身上、按住不放', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '假数据、只读，门店电脑跑一次');
  });

  test('看板上按 F2 给选中的下了牌，再按 F2 是给他上回来；别的机器把他下了牌，F5、F2 也不做到排第一的技师身上', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const { ids, state, sent } = await fakeSigns(page, { X71: 'on', X72: 'on', X73: 'on' });
      await page.goto(NEW_URL);
      const card = (no: string) => page.getByTestId(`board-card-${ids[no]!}`);
      const detail = page.getByTestId('clock-detail');
      const recent = page.getByTestId('clock-recent');
      await card('X72').click();
      await expect(detail).toContainText('X72 号');
      await page.keyboard.press('F2');
      await expect(recent).toContainText('X72 号 E2E 假技师X72下牌了');
      await expect(card('X72')).toHaveCount(0);
      // 「刚刚」写着「上牌按 F2」：再按一下是给 X72 上回来，不是给排第一的 X71 下牌
      await page.keyboard.press('F2');
      await expect(recent).toContainText(/上牌了|下牌了。轮钟不会派到他；上牌按 F2（排到队尾）$/);
      await expect.poll(() => sent.length).toBe(2);
      expect(sent, '第二下还是 X72').toEqual(['X72 sign_out', 'X72 sign_in']);
      await expect(recent).toContainText('X72 号 E2E 假技师X72上牌了');
      await expect(card('X72')).toBeVisible();

      // 什么都没按，别的机器把选中的 X72 下了牌：看板重取以后没有他了（定时 10 秒一次，这里用切回窗口的重取，不干等），选中的还是他
      state.X72 = 'off';
      await expect(async () => {
        await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
        await expect(card('X72')).toHaveCount(0, { timeout: 1_500 });
      }).toPass({ timeout: 30_000 });
      await page.keyboard.press('F5');
      await expect(page.getByText('X72 号现在是「未上牌」，不能叫号')).toBeVisible();
      await expect(detail).toContainText('X72 号');
      expect(sent.slice(2), '没有叫排第一的 X71').toEqual([]);
      // 换一份清单看（点工种）才从第一位来
      await page.getByTestId('board-kind-E2E 复盘工种').click();
      await expect(detail).toContainText('X71 号');
    } finally {
      await techRestore(page, was);
    }
  });

  test('技师牌连着上牌：上一位的回话晚到，不把选中拉回上一位，接着按的 F2 是给下一位上牌', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const { ids, sent, ctl } = await fakeSigns(page, { X71: 'off', X72: 'off', X73: 'off' });
      await page.goto(NEW_URL);
      await openTechs(page);
      const detail = page.getByTestId('clock-detail');
      await page.getByTestId(`tech-${ids.X71!}`).click();
      await expect(detail).toContainText('X71 号');
      let open = () => {};
      ctl.hold = { no: 'X71', gate: new Promise<void>((resolve) => (open = resolve)) };
      await page.keyboard.press('F2');
      await expect.poll(() => sent).toEqual(['X71 sign_in']);
      await page.keyboard.press('ArrowDown');
      await expect(detail).toContainText('X72 号');
      open();
      await expect(page.getByTestId('clock-recent')).toContainText('X71 号 E2E 假技师X71上牌了');
      await page.keyboard.press('F2');
      await expect.poll(() => sent.length).toBe(2);
      expect(sent, '第二下是给 X72 上牌').toEqual(['X71 sign_in', 'X72 sign_in']);
      await expect(page.getByTestId('clock-recent')).toContainText('X72 号 E2E 假技师X72上牌了');
      // 没走开的照旧跟着做的那一位（上了牌他排到最后）
      await expect(detail).toContainText('X72 号');
    } finally {
      await techRestore(page, was);
    }
  });

  test('技师牌敲工号回车，按住不放：只打开「做哪一件」，不替人选「下牌」', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const { ids, sent } = await fakeSigns(page, { X71: 'on', X72: 'on' });
      await page.goto(NEW_URL);
      await openTechs(page);
      await expect(page.getByTestId(`tech-${ids.X72!}`)).toBeVisible();
      await page.keyboard.type('X72', { delay: 130 });
      await page.waitForTimeout(200);
      await holdEnter(page);
      expect(sent, '按住不放没有下牌').toEqual([]);
      await expect(page.getByTestId('clock-ask')).toContainText('做哪一件');
      await expect(page.getByTestId('clock-ask')).toContainText('下牌');
    } finally {
      await techRestore(page, was);
    }
  });

  test('技师牌敲工号，手快连按两下回车：第二下不当作选了「下牌」；看清了再按一下才下', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const { ids, sent } = await fakeSigns(page, { X71: 'on', X72: 'on' });
      await page.goto(NEW_URL);
      await openTechs(page);
      await expect(page.getByTestId(`tech-${ids.X72!}`)).toBeVisible();
      await page.keyboard.type('X72', { delay: 130 });
      await page.waitForTimeout(200);
      // 两下隔 80 毫秒：在页面里发，机器忙时也不会隔到 300 毫秒以外
      await page.evaluate(async () => {
        const tap = () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        tap();
        await new Promise((resolve) => setTimeout(resolve, 80));
        tap();
      });
      await page.waitForTimeout(500);
      expect(sent, '连按的第二下没有下牌').toEqual([]);
      await expect(page.getByTestId('clock-ask')).toContainText('做哪一件');
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText('X72 号 E2E 假技师X72下牌了');
      expect(sent).toEqual(['X72 sign_out']);
    } finally {
      await techRestore(page, was);
    }
  });

  test('「全部上牌」按住回车不放：只说清上谁，松开再按一下才上', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      const { ids, sent } = await fakeSigns(page, { X71: 'off', X72: 'off' });
      await page.goto(NEW_URL);
      await openTechs(page);
      await expect(page.getByTestId(`tech-${ids.X72!}`)).toBeVisible();
      await page.keyboard.type('qb', { delay: 130 });
      await page.waitForTimeout(200);
      await holdEnter(page);
      await expect(page.getByText('全部上牌：X71 号、X72 号，共 2 位').first()).toBeVisible();
      expect(sent, '按住不放没有上牌').toEqual([]);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText('上牌 2 位');
      expect(sent).toEqual(['sign-in-all']);
    } finally {
      await techRestore(page, was);
    }
  });

  test('整班点到按住回车不放：只说清会怎样，松开再按一下才点到', async ({ page }) => {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      await fakeSigns(page, { X71: 'off', X72: 'off' });
      const row = { technicianId: 990071, techNo: 'X71', name: 'E2E 假技师X71', kind: '', suspended: false, busy: null, approvedLeave: false, offAfterSession: false, overtime: false } as const;
      await page.route('**/api/clockroom/shift-roll?*', (route) => {
        const mode = new URL(route.request().url()).searchParams.get('mode') as RollMode;
        const rows = [
          mode === 'on' ? { ...row, state: 'off' as const, mark: 'on' as const, expect: 'signed_in' as const } : { ...row, state: 'on' as const, mark: 'off' as const, expect: 'signed_out' as const },
        ];
        const view: ShiftRollView = { businessDate: '2027-01-01', mode, shifts: [{ shift: { id: 990800, name: 'E2E 早班', startMinute: 600, endMinute: 1080 }, rows }], rolls: [] };
        return route.fulfill({ json: view });
      });
      const sent: string[] = [];
      await page.route(/\/api\/clockroom\/shift-(on|off)$/, async (route) => {
        const mode: RollMode = route.request().url().endsWith('on') ? 'on' : 'off';
        sent.push(mode);
        const done: RollRecord = {
          id: randomUUID(),
          mode,
          shiftName: 'E2E 早班',
          at: iso(FAKE_NOW()),
          staffName: 'E2E',
          lines: [{ techNo: 'X71', name: 'E2E 假技师X71', mark: mode, result: mode === 'on' ? 'signed_in' : 'signed_out' }],
        };
        await route.fulfill({ json: done });
      });
      await page.goto(NEW_URL);
      await page.getByTestId('clock-tab-roll').click();
      await expect(page.getByTestId('roll-col-on')).toContainText('X71');
      await expect(page.getByTestId('roll-col-off')).toContainText('X71');
      await holdEnter(page);
      await expect(page.getByText(/^整班[上下]班（E2E 早班）：/).first()).toBeVisible();
      expect(sent, '按住不放没有点到').toEqual([]);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('clock-recent')).toContainText('E2E 早班');
      expect(sent).toHaveLength(1);
    } finally {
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

/** 假的技师查询：今天下了一钟，项目名很长、房间名也长 */
function fakeLookup(technicianId: number): TechLookup {
  const now = FAKE_NOW();
  return {
    technicianId,
    businessDate: new Date(now).toISOString().slice(0, 10),
    shift: null,
    restToday: false,
    signedInAt: iso(now - 4 * 3600_000),
    lateMinutes: null,
    clocks: [
      {
        sessionNo: 'E2E-L1',
        callType: 'designated',
        itemName: 'E2E 名字特别长的全身推拿加精油开背套餐',
        clocks: 2,
        minutes: 120,
        room: 'A201 贵宾房',
        status: 'done',
        createdAt: iso(now - 3 * 3600_000),
        startedAt: iso(now - 3 * 3600_000),
        endedAt: iso(now - 3600_000),
      },
    ],
    days: Array.from({ length: 7 }, (_, i) => ({ date: new Date(now - (6 - i) * 86_400_000).toISOString().slice(0, 10), rounds: i, rest: false, leave: false, signedInAt: null, lateMinutes: null })),
    profile: { hiredOn: null, star: null, phoneMasked: null },
  };
}

/** 右栏此刻画出来的按钮与链接：叫什么、上沿在哪（像素） */
const sideButtons = (page: Page) =>
  page
    .getByTestId('clock-side')
    .evaluate((side) => [...side.querySelectorAll('button, a')].map((el) => ({ name: (el.textContent ?? '').trim(), y: Math.round(el.getBoundingClientRect().top * 10) / 10 })));

test.describe('前端线 · 钟房（新版）· 刚打开时按钮不移位', () => {
  test('钟房记录、叫号记录、技师查询比看板晚到：右栏已经画出来的按钮、链接纵坐标不变（1280 × 720、1920 × 1080、360 × 800）', async ({ browser }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '另开窗口量三个尺寸，只在门店电脑这一组跑一次');
    for (const viewport of [
      { width: 1280, height: 720 },
      { width: 1920, height: 1080 },
      { width: 360, height: 800 },
    ]) {
      const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
      const page = await ctx.newPage();
      try {
        await login(page, 'linlan');
        const was = await techOn(page);
        try {
          // 三个接口都先扣住，看板照常到；再一个一个放行。扣住的都是只读的，回的是假数据、不写库
          const open = { events: () => {}, calls: () => {}, lookup: () => {} };
          const held = { events: new Promise<void>((ok) => (open.events = ok)), calls: new Promise<void>((ok) => (open.calls = ok)), lookup: new Promise<void>((ok) => (open.lookup = ok)) };
          const last = await fakeBoard(page);
          await page.route('**/api/clockroom/events', async (route) => {
            await held.events;
            const events = Array.from(
              { length: 12 },
              (_, i): ClockEvent => ({
                id: 990600 + i,
                at: iso(FAKE_NOW() - i * 60_000),
                kind: 'sign_in',
                technicianId: null,
                techNo: 'X92',
                techName: 'E2E',
                sessionNo: null,
                staffName: 'E2E',
                text: `E2E 假记录 ${i}`,
                ...(i === 0 ? { undoable: true } : {}),
              }),
            );
            await route.fulfill({ json: events });
          });
          await page.route('**/api/clockroom/call-log', async (route) => {
            await held.calls;
            const byTech = (last()?.technicians ?? []).map((t) => ({ technicianId: t.id, techNo: t.techNo, techName: t.name, calls: 12, late: 3, avgMinutes: 11 }));
            await route.fulfill({ json: { businessDate: '2026-12-24', serverTime: iso(FAKE_NOW()), callLateMinutes: 5, rows: [], byTech, late: 3 } satisfies CallLog });
          });
          await page.route('**/api/clockroom/technicians/*/lookup', async (route) => {
            await held.lookup;
            const one = fakeLookup(Number(route.request().url().split('/').at(-2)));
            const clocks = Array.from({ length: 5 }, (_, i) => ({ ...one.clocks[0]!, sessionNo: `E2E-L${i}` }));
            await route.fulfill({ json: { ...one, clocks, lateMinutes: 12, profile: { hiredOn: '2024-01-01', star: 5, phoneMasked: '138****0000' } } satisfies TechLookup });
          });
          await page.goto(NEW_URL);
          await expect(page.getByTestId('clock-acts')).toBeVisible();
          await expectFits(page);
          // 数据没到时按钮照样画出来、点得到：先占住位置，不是把右栏藏起来
          let before = await sideButtons(page);
          const names = before.map((b) => b.name).join(' ');
          for (const name of ['F2', 'F3', 'F5', '去上钟播报', '到技师管理看完整资料']) expect(names, `${viewport.width} × ${viewport.height}：数据没到时也有「${name}」`).toContain(name);

          const moved: string[] = [];
          for (const [what, key, landed] of [
            ['钟房记录', 'events', page.getByTestId('clock-log-more')],
            ['叫号记录', 'calls', page.getByTestId('clock-tab-calls').getByText('超时 3')],
            ['技师查询', 'lookup', page.getByTestId('lookup-clocks').getByText('已下钟').first()],
          ] as const) {
            open[key]();
            await expect(landed, `${what}到了`).toBeVisible();
            await expectFits(page);
            const after = await sideButtons(page);
            for (const b of before) {
              const now = after.find((a) => a.name === b.name);
              if (now?.y !== b.y) moved.push(`${what}到了以后「${b.name}」${now ? `移了 ${Math.round((now.y - b.y) * 10) / 10} 像素` : '没了'}`);
            }
            before = after;
          }
          expect(moved, `${viewport.width} × ${viewport.height}：数据到了，右栏已经画出来的按钮不动`).toEqual([]);
        } finally {
          await techRestore(page, was);
        }
      } finally {
        await ctx.close();
      }
    }
  });
});

async function checkSize(browser: Browser, viewport: { width: number; height: number }) {
  const ctx = await browser.newContext({ baseURL: BASE, viewport, locale: 'zh-CN' });
  const page = await ctx.newPage();
  try {
    await login(page, 'linlan');
    const was = await techOn(page);
    try {
      // 技师板块第 1 批：看板默认选中第一位，右栏是技师查询；假的查询结果带一钟项目名很长的（CI 曾在 1440 宽溢出右栏）
      await fakeBoard(page);
      await page.route('**/api/clockroom/technicians/*/lookup', (route) => route.fulfill({ json: fakeLookup(Number(route.request().url().split('/').at(-2))) }));
      await page.goto(NEW_URL);
      await expect(page.getByTestId('clock-desk')).toBeVisible();
      await expect(page.getByTestId('clock-input')).toBeVisible();
      await expectFits(page);
      if (viewport.width >= 1280) await expect(page.getByTestId('lookup-clocks')).toContainText('已下钟');
      await expectFits(page);
    } finally {
      await techRestore(page, was);
    }
  } finally {
    await ctx.close();
  }
}
