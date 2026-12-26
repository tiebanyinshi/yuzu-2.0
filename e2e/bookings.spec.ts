// v0.7.28 ③ 浏览器验收：预约。后台「预约」有规则卡片；前台从门店导航进「预约」（12.14 起只有派对房、客房，TB5）；
// 给明天约一张技师预约（指定技师、能约的时段）→ 技师预约页改时间（换一个时段）→ 取消（写原因）→「已取消」；另一张记爽约 →「已超时」。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan、前台 xiaozhou，密码 yuzu2026。
// 与 requests-1114.spec 共用「E2E 技师足疗」项目与 E8 号技师（没有就建，做法与它一样），可重复执行。
import { expect, test, type Page } from '@playwright/test';
import { clickNav, navItem } from './nav';
import { passPortal } from './portal';
import { logoutByApi } from './session';

const PASSWORD = 'yuzu2026';
const ITEM = 'E2E 技师足疗';
const TECH = { techNo: 'E8', name: 'E2E 小林', gender: 'female', grade: 'professional' } as const;

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function relogin(page: Page, username: string) {
  await logoutByApi(page);
  await login(page, username);
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

async function send(page: Page, method: 'post' | 'put', url: string, data?: unknown) {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return res;
}

type Tech = { id: number; techNo: string; name: string; gender: string; grade: string; skills: string[]; active: boolean };

test.describe('v0.7.28 预约', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会建预约的流程只在门店电脑尺寸执行一次');
  test.setTimeout(150_000);

  test('技师预约：前台「预约」不再有技师；技师预约页改时间 → 取消、记爽约；后台「预约」规则', async ({ page }) => {
    // ① 店主准备：需要技师的专用项目与 E8 号技师（与钟房验收共用）
    await login(page, 'linlan');
    const itemBody = { name: ITEM, category: 'E2E 技师', prices: { standard: 19800, professional: 23800, premium: 29800 } };
    let item = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM);
    if (!item || !item.active) {
      await (item ? send(page, 'put', `/api/items/${item.id}`, { ...itemBody, active: true }) : send(page, 'post', '/api/items', itemBody));
      item = (await getJson<{ items: { id: number; name: string; active: boolean }[] }>(page, '/api/catalog?all=1')).items.find((i) => i.name === ITEM)!;
    }
    await send(page, 'put', '/api/admin/technicians/items', { items: [{ id: item.id, required: true }] });
    const roster = (await getJson<{ technicians: Tech[] }>(page, '/api/admin/technicians')).technicians;
    const old = roster.find((x) => x.techNo === TECH.techNo);
    if (!old) await send(page, 'post', '/api/admin/technicians', TECH);
    else if (!old.active || old.grade !== TECH.grade || old.skills.length > 0)
      await send(page, 'put', `/api/admin/technicians/${old.id}`, { name: old.name, gender: old.gender, grade: TECH.grade, skills: [], active: true });
    const tech = (await getJson<{ technicians: Tech[] }>(page, '/api/admin/technicians')).technicians.find((x) => x.techNo === TECH.techNo)!;

    // 后台「预约」：规则卡片（待确认的默认值）
    await page.goto('/admin/bookings');
    await expect(page.getByTestId('booking-rules')).toContainText('预约规则');
    await expect(page.getByTestId('booking-rule-open')).toHaveValue(/\d{2}:\d{2}/);

    // ② 前台「预约」：门店导航进去（8.2.3 起技师预约单独一项权限、收银员没有，用值班经理）。
    // 店主 2026-12-14（TB5）：技师预约从这一页撤掉——没有技师那一栏、没有「一报多」与「预约技师」
    await relogin(page, 'zhangjl');
    const me = await getJson<{ today: string }>(page, '/api/auth/me');
    const tomorrow = new Date(Date.parse(`${me.today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    await clickNav(page, '预约');
    await expect(page.getByTestId('bookings')).toBeVisible();
    await expect(page.getByTestId('bookings-space')).toBeVisible();
    await expect(page.getByTestId('bookings-technician')).toHaveCount(0);
    await expect(page.getByTestId('booking-batch')).toHaveCount(0);
    await expect(page.getByTestId('booking-tech-link')).toHaveCount(0);

    // ③ 明天两张技师预约（E8、一张靠前、一张在能约的最后一个时段；技师预约页的新建弹窗不在这一条里点）
    const free = (await getJson<{ startsAt: string; endsAt: string; free: number }[]>(page, `/api/bookings/slots?kind=technician&date=${tomorrow}&itemId=${item.id}&technicianId=${tech.id}`)).filter(
      (x) => x.free > 0,
    );
    expect(free.length, '明天 E8 能约的时段').toBeGreaterThan(4);
    // 前台体验 05：第一张约在 at，改时间时要选的 next 是紧挨着的下一格，和它自己重叠（at 那一格还没做完）
    const at = free.findIndex((x, i) => i + 1 < free.length - 1 && Date.parse(free[i + 1]!.startsAt) < Date.parse(x.endsAt));
    expect(at, '有一格和下一格重叠的时段').toBeGreaterThanOrEqual(0);
    const next = free[at + 1]!;
    const book = async (startsAt: string, guestName: string) =>
      (await (
        await send(page, 'post', '/api/tech-bookings', {
          clientKey: crypto.randomUUID(),
          bookingType: 'store',
          technicianId: tech.id,
          itemId: item.id,
          guestName,
          guestPhone: '13900001234',
          startsAt,
        })
      ).json()) as { id: number; bookingNo: string };
    const first = await book(free[at]!.startsAt, 'E2E 电话客人');
    const late = await book(free.at(-1)!.startsAt, 'E2E 爽约客人');

    // ④ 技师预约页翻到明天：改时间（前台原来的弹窗，跟着挪过来，TB5）——晚一格
    await page.goto('/crm/tech-bookings');
    await page.getByRole('button', { name: '后一天' }).click();
    const row = page.getByTestId(`tb-row-${first.bookingNo}`);
    await expect(row).toContainText('E2E 电话客人');
    await expect(row).toContainText(`${TECH.techNo} 号 ${TECH.name}`);
    await page.getByTestId(`tb-reschedule-${first.bookingNo}`).click();
    const action = page.getByTestId('booking-action');
    // 钟点照页面的写法（src/client/lib/utils.ts 的 formatTime，门店时区）
    const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Shanghai' });
    const slotOf = (iso: string) => action.getByTestId(`booking-slot-${clock.format(new Date(iso))}`);
    // 前台体验 05（TY11）：现在的时段标「现在」、不能再选；别人占着的不能选；晚一格和自己重叠，但那是它自己占的，能直接改过去
    await expect(action.getByTestId('booking-reschedule-now')).toContainText('它自己占的时段可以直接改过去');
    await expect(slotOf(free[at]!.startsAt)).toContainText('现在');
    await expect(slotOf(free[at]!.startsAt)).toBeDisabled();
    await expect(slotOf(free.at(-1)!.startsAt)).toBeDisabled();
    await expect(slotOf(next.startsAt)).toBeEnabled();
    await slotOf(next.startsAt).click();
    await page.getByTestId('booking-action-submit').click();
    await expect(row).toContainText(clock.format(new Date(next.startsAt)), { timeout: 15_000 });

    // ⑤ 取消：写原因
    await page.getByTestId(`tb-cancel-${first.bookingNo}`).click();
    await page.getByTestId('tb-cancel-reason').fill('E2E 客人改天');
    await page.getByTestId('tb-action-submit').click();
    await expect(row).toContainText('已取消', { timeout: 15_000 });
    await expect(row).toContainText('E2E 客人改天');
    await expect(page.getByTestId(`tb-reschedule-${first.bookingNo}`)).toHaveCount(0);

    // ⑥ 记爽约（前台原来的弹窗）：这张记成「已超时」，不再有改时间、爽约
    await page.getByTestId(`tb-noshow-${late.bookingNo}`).click();
    await expect(page.getByTestId('booking-action')).toContainText('不再占时段');
    await page.getByTestId('booking-action-submit').click();
    await expect(page.getByTestId(`tb-row-${late.bookingNo}`)).toContainText('已超时', { timeout: 15_000 });
    await expect(page.getByTestId(`tb-noshow-${late.bookingNo}`)).toHaveCount(0);
  });

  // 店主 2026-12-14《技师预约功能需求》（docs/TECH_1213.md 第 10 节，TB1）：技师预约从前台「预约」下面挪到技师组（上钟轮播与技师管理之间），
  // 点进去侧栏停在技师组、不落到前台；原来的地址跳到新地址。只看页面，不建预约
  test('技师预约在技师组：候钟大屏（原上钟轮播）与技师管理之间，点进去侧栏停在技师组；旧地址跳过来', async ({ page }) => {
    await login(page, 'linlan');
    const before = await getJson<{ rules: { enabled: boolean } }>(page, '/api/admin/technicians');
    if (!before.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });
    try {
      await page.goto('/crm/clockroom');
      const group = page.getByTestId('nav-domain-technicians');
      // 等技师组的入口出来再读（evaluateAll 不等：页面还在取会话时读到的是空的，verify 在 4878af8 上碰到过）
      await expect(group.locator('[data-nav-item="技师管理"]')).toBeAttached({ timeout: 30_000 });
      const labels = await group.locator('[data-nav-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-nav-item')));
      expect(labels.indexOf('技师预约'), labels.join('、')).toBe(labels.indexOf('候钟大屏') + 1);
      expect(labels.indexOf('技师管理'), labels.join('、')).toBe(labels.indexOf('技师预约') + 1);
      await clickNav(page, '技师预约');
      await expect(page).toHaveURL(/\/crm\/tech-bookings$/);
      await expect(page.getByTestId('tb-new')).toBeVisible();
      await expect(navItem(page, '技师预约')).toHaveAttribute('aria-current', 'page');
      await expect(navItem(page, '预约')).not.toHaveAttribute('aria-current', 'page');
      // 不再落到前台：侧栏不收成前台台面的一列图标
      await expect(page.getByTestId('store-rail')).not.toHaveAttribute('data-icon-only', 'true');
      // 旧地址（书签、浏览器历史）带着页签跳到新地址
      await page.goto('/crm/bookings/technicians/query');
      await expect(page).toHaveURL(/\/crm\/tech-bookings\/query$/);
      await expect(page.getByTestId('tb-from')).toBeVisible();
      // TB5：一报多在技师预约页的页头（前台原来的弹窗），页头不再有回前台的「全部预约」
      await page.goto('/crm/tech-bookings');
      await expect(page.getByTestId('tb-back')).toHaveCount(0);
      await page.getByTestId('tb-batch').click();
      await expect(page.getByTestId('batch-booking-rows')).toBeVisible();
      await page.getByRole('dialog').getByRole('button', { name: '取消' }).click();
    } finally {
      if (!before.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: false });
    }
  });
});
