// 康美养生「排队等房」二级页面与 VIP 优先服务（店主 2026-12-19，迁移 1027–1028）浏览器 E2E 验收：
//   1. 从「康美养生」页头「排队等房」入口进入二级页 /crm/room-center/waits，左侧主导航不增模块且高亮留在「康美养生」，点「← 返回康美养生」返回；
//   2. 页头无多余门店/部门副标题、左侧表单无多余「在店手牌」快捷区、无任何演示/模拟按钮；
//   3. 未满房拦截：选中有空闲房间的目标房型，立即提示「还有空闲的……不需要排队等房」，点「去安排空闲的…」跳回康美养生并选中该空房；
//   4. 满房排队与 VIP 2:1：房间占满后登记普通客与 VIP 客，按 2:1 展示实际插队名额与排序原因，普通客未满 20 分钟不可加入优先保护；
//   5. 全设备自适应（PC 1920×1080、商米 D3 Pro 1280×720、小米平板 6S Pro 1355×903、商米 V3 手持机 360×800）：零横向溢出、核心控件清晰可见可点。
// 依赖演示库（店主 linlan / yuzu2026），测试完毕全量清理临时房型、空间、项目、排队与来访。

import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCategoriesAdmin, RoomCenterBoard } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 打开 3 张空闲在店女宾手牌，返回 { visitId, tagCode }[] */
async function checkinGuests(page: Page, count: number): Promise<{ visitId: number; tagCode: string }[]> {
  const tags = (await call<{ tags: BoardTag[] }>(page, 'get', '/api/frontdesk/board')).tags;
  const free = tags.filter((t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && !t.visit).slice(0, count);
  expect(free.length, '演示库空闲女宾手牌不足').toBe(count);
  const out: { visitId: number; tagCode: string }[] = [];
  for (const t of free) {
    const r = await call<{ visits: { id: number }[] }>(page, 'post', '/api/frontdesk/checkins', {
      clientKey: randomUUID(),
      guests: [{ tagCode: t.code, zone: 'female' }],
    });
    out.push({ visitId: r.visits[0]!.id, tagCode: t.code });
  }
  return out;
}

test.describe('康美养生排队等房二级页面与自适应排版', () => {
  test.setTimeout(60_000);

  test('入口跳转、未满房拦截、VIP 2:1 排队展示与四端视口零溢出', async ({ page, browser }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建临时房型与手牌（结束全量清理），只在门店电脑项目跑一次并切换四端视口检查自适应');
    await login(page, 'linlan');

    const suffix = String(Date.now()).slice(-4);
    const catName = `E2E等房${suffix}`;
    const bizType = `E${suffix}休息厅`;
    const roomCode = `W${suffix}`;
    const itemName = `E2E等房SPA${suffix}`;
    let catId = 0;
    let spaceId = 0;
    let itemId = 0;
    let guests: { visitId: number; tagCode: string }[] = [];

    try {
      const ledger0 = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
      const floorId = ledger0.floors.find((f) => f.active)!.id;

      // 1. 建专用测试房型（唯一休息厅业态，不与现有房型抢业态）+ 1 间绑定该房型的专用房间 + 1 个限定该房型的项目
      const catAdmin = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
        name: catName,
        source: 'hall',
        businessTypes: [bizType],
        sortOrder: 9500,
        groupName: catName,
        department: 'kangmei',
      });
      catId = catAdmin.categories.find((c) => c.name === catName)!.id;

      const spAfter = await call<SpaceLedger>(page, 'post', '/api/admin/spaces', {
        code: roomCode,
        floorId,
        zoneId: null,
        businessType: bizType,
        capacity: 1,
        areaCentiM2: null,
        displayName: `等房测试 ${roomCode}`,
        nameEn: '',
        sellable: true,
        sourceLabel: '',
        note: '',
        verifyStatus: 'confirmed',
        roomCategoryId: catId,
      });
      spaceId = spAfter.spaces.find((s) => s.code === roomCode)!.id;

      const itemRes = await call<{ items: { id: number; name: string }[] }>(page, 'post', '/api/items', {
        name: itemName,
        category: '合成等房',
        technicianRequired: true,
        price: 29800,
        durationMinutes: 90,
        roomCategoryIds: [catId],
      });
      itemId = itemRes.items.find((i) => i.name === itemName)!.id;
      guests = await checkinGuests(page, 3);

      // 2. 进入「康美养生」，从页头「排队等房」进入二级页，确认无新侧栏模块、无冗余信息、返回按钮可用
      await page.goto('/crm/room-center');
      await expect(page.getByTestId('room-desk')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('navigation', { name: '主导航' })).not.toContainText('排队等房');
      await page.getByTestId('room-waits-open').click();
      await expect(page).toHaveURL(/\/crm\/room-center\/waits/);
      await expect(page.getByTestId('room-waits-page')).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('room-waits-title')).toHaveText('排队等房');
      // 确认已移除店主圈出的多余项与模拟按钮
      await expect(page.getByTestId('room-waits-form')).not.toContainText('在店手牌');
      await expect(page.getByTestId('room-waits-page')).not.toContainText('模拟');

      // 3. 未满房拦截：选中测试项目与有空闲房的房型，立即提示「还有空闲的……不需要排队等房」
      await page.getByTestId('wait-tag-input').fill(guests[1]!.tagCode);
      await page.getByTestId('wait-tag-lookup').click();
      await expect(page.getByTestId('wait-guest-card')).toContainText(guests[1]!.tagCode, { timeout: 10_000 });
      await page.getByTestId('wait-item-select').selectOption(String(itemId), { timeout: 10_000 });
      await page.getByTestId(`wait-cat-${catId}`).click({ timeout: 10_000 });
      await expect(page.getByTestId('wait-free-block')).toContainText(`还有空闲的「${catName}」`, { timeout: 10_000 });
      await expect(page.getByTestId('wait-free-block')).toContainText(roomCode);
      await expect(page.getByTestId('wait-free-block')).toContainText('不需要排队等房');
      await expect(page.getByTestId('wait-submit-btn')).toHaveCount(0);

      // 点击「去安排空闲的…」回到康美养生并定位该空房
      await page.getByTestId('wait-go-free-room').click();
      await expect(page).toHaveURL(/\/crm\/room-center$/);
      await expect(page.getByTestId('room-desk')).toBeVisible();

      // 4. 占满该房型唯一一间房（先开房候排），回到排队等房二级页登记 1 位普通客 + 1 位 VIP 客
      await call(page, 'post', `/api/room-center/rooms/${spaceId}/register`, {
        clientKey: randomUUID(),
        tagCode: guests[0]!.tagCode,
        itemId,
        tier: 'standard',
        quantity: 1,
        callType: 'rotation',
        awaitTech: true,
        sellerNo: '',
        note: '',
        start: 'later',
        expectedTotal: 29800,
      });

      await page.getByTestId('room-waits-open').click();
      await expect(page.getByTestId('room-waits-page')).toBeVisible();
      await page.getByTestId('wait-item-select').selectOption(String(itemId));
      await page.getByTestId(`wait-cat-${catId}`).click();
      await expect(page.getByTestId('wait-full-ready')).toContainText(`「${catName}」已满`);

      // 登记普通客
      await page.getByTestId('wait-tag-input').fill(guests[1]!.tagCode);
      await page.getByTestId('wait-tag-lookup').click();
      await expect(page.getByTestId('wait-guest-card')).toContainText(guests[1]!.tagCode);
      await page.getByTestId('wait-submit-btn').click();
      await expect(page.getByTestId('room-waits-list')).toContainText(guests[1]!.tagCode, { timeout: 15_000 });

      // 登记 VIP 客（应按 2:1 实际插队排到普通客之前，占名额 1/2）
      await page.getByTestId('wait-tag-input').fill(guests[2]!.tagCode);
      await page.getByTestId('wait-tag-lookup').click();
      await expect(page.getByTestId('wait-guest-card')).toContainText(guests[2]!.tagCode);
      await page.getByTestId('wait-vip-checkbox').check();
      await page.getByTestId('wait-submit-btn').click();

      const rows = page.getByTestId('room-waits-list').locator('li');
      await expect(rows).toHaveCount(2, { timeout: 15_000 });
      await expect(rows.nth(0)).toContainText(guests[2]!.tagCode);
      await expect(rows.nth(0)).toContainText('VIP');
      await expect(rows.nth(0)).toContainText('占优先名额 1/2');
      await expect(rows.nth(1)).toContainText(guests[1]!.tagCode);
      await expect(rows.nth(1)).toContainText('未满 20 分钟');

      // 先占住（防并发 BK29）：另一处登录正在取消同一位，这里写着谁；点取消先问，先不处理就收起来
      const waitId = (await rows
        .nth(1)
        .getByTestId(/^room-wait-cancel-/)
        .getAttribute('data-testid'))!
        .split('-')
        .at(-1)!;
      const other = await browser.newContext({ baseURL: info.project.use.baseURL });
      const li = await other.newPage();
      try {
        await login(li, 'linlan');
        await li.goto('/crm/room-center/waits');
        await li.getByTestId(`room-wait-cancel-${waitId}`).click();
        await expect(page.getByTestId(`room-wait-held-by-${waitId}`)).toContainText('正在处理', { timeout: 20_000 });
        await page.getByTestId(`room-wait-cancel-${waitId}`).click();
        await expect(page.getByTestId('record-held')).toContainText('后点的会没改成');
        await page.getByTestId('record-held-swap').click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(li.getByTestId('room-wait-cancel-confirm')).toBeVisible();
        await li.goto('about:blank');
        await expect(page.getByTestId(`room-wait-held-by-${waitId}`)).toHaveCount(0, { timeout: 20_000 });
      } finally {
        await other.close();
      }

      // 5. 四端视口自适应排版验证（无横向溢出、核心控件可见）
      const viewports = [
        { name: 'PC 1920×1080', width: 1920, height: 1080, mobile: false },
        { name: '商米 D3 Pro 1280×720', width: 1280, height: 720, mobile: false },
        { name: '小米平板 6S Pro 1355×903', width: 1355, height: 903, mobile: false },
        { name: '商米 V3 手持机 360×800', width: 360, height: 800, mobile: true },
      ];
      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const overflow = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        expect(overflow.scrollWidth, `${vp.name} 出现横向溢出`).toBeLessThanOrEqual(overflow.innerWidth + 1);
        await expect(page.getByTestId('room-waits-back'), `${vp.name} 返回按钮可见`).toBeVisible();
        if (vp.mobile) {
          await expect(page.getByTestId('room-waits-mobile-switch')).toBeVisible();
          await expect(page.getByTestId('room-waits-list')).toBeVisible();
          await page.getByTestId('room-waits-mobile-switch').getByRole('radio', { name: '新增排队等房' }).click();
          await expect(page.getByTestId('room-waits-form')).toBeVisible();
          await page
            .getByTestId('room-waits-mobile-switch')
            .getByRole('radio', { name: /排队列表/ })
            .click();
        } else {
          await expect(page.getByTestId('room-waits-form')).toBeVisible();
          await expect(page.getByTestId('room-waits-list')).toBeVisible();
        }
      }

      // 恢复默认视口，点击「← 返回康美养生」验证返回正常
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByTestId('room-waits-back').click();
      await expect(page).toHaveURL(/\/crm\/room-center$/);
      await expect(page.getByTestId('room-desk')).toBeVisible();
    } finally {
      // 清理排队、退房、撤销来访、停用临时项目/房间/房型
      try {
        const b = await call<RoomCenterBoard>(page, 'get', '/api/room-center');
        for (const w of b.waits.filter((x) => guests.some((g) => g.visitId === x.visitId))) {
          await page.request.post(`/api/room-center/waits/${w.id}/cancel`, { data: {} });
        }
        if (spaceId) {
          const r = b.rooms.find((x) => x.spaceId === spaceId);
          if (r && r.status === 'in_use') {
            const p = await call<{ unpaidTotal: number }>(page, 'get', `/api/room-center/rooms/${spaceId}/checkout-preview`);
            await page.request.post(`/api/room-center/rooms/${spaceId}/checkout`, {
              data: { clientKey: randomUUID(), expectedVersion: r.version, seenUnpaid: p.unpaidTotal, inHouse: true },
            });
          }
          const b2 = await call<RoomCenterBoard>(page, 'get', '/api/room-center');
          const r2 = b2.rooms.find((x) => x.spaceId === spaceId);
          if (r2?.status === 'dirty') {
            await page.request.post(`/api/room-center/rooms/${spaceId}/cleaned`, { data: { clientKey: randomUUID(), expectedVersion: r2.version } });
          }
          const b3 = await call<RoomCenterBoard>(page, 'get', '/api/room-center');
          const r3 = b3.rooms.find((x) => x.spaceId === spaceId);
          if (r3?.status === 'inspect') {
            await page.request.post(`/api/room-center/rooms/${spaceId}/inspected`, { data: { clientKey: randomUUID(), expectedVersion: r3.version } });
          }
        }
        for (const g of guests) {
          await page.request.post(`/api/frontdesk/visits/${g.visitId}/cancel`, { data: { clientKey: randomUUID(), reason: 'E2E 清理' } });
        }
        if (itemId) await page.request.put(`/api/items/${itemId}`, { data: { name: itemName, category: '合成等房', technicianRequired: true, price: 29800, active: false } });
        if (spaceId) {
          const ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
          const sp = ledger.spaces.find((x) => x.id === spaceId);
          if (sp) await page.request.put(`/api/admin/spaces/${spaceId}`, { data: { ...sp, active: false, sellable: false } });
        }
        if (catId) {
          const ca = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
          const cat = ca.categories.find((x) => x.id === catId);
          if (cat) await page.request.put(`/api/admin/room-categories/${catId}`, { data: { ...cat, active: false, version: cat.version } });
        }
      } catch {
        // 清理失败不影响原错误暴露
      }
    }
  });
});
