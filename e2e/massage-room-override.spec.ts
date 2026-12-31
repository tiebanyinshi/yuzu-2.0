// 重点观察：全品类价目表按新表导入支持房型、平常只显示支持房型、大堂项目所有非客房房间支持、康美部手动跨房型须二次确认且客房禁止；到期 2027-02-19；来源 PR #867
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { getJson } from './api';
import { buildWorkbook, type WbSheet } from '../src/server/lib/xlsx';
import type { BoardTag } from '../src/shared/frontdesk';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { restoreItemRoomGroupsAfterEach } from './item-room-groups-restore';
import { afterPasswordChange, loginThroughPortal as login } from './portal';

const sheet = (name: string, rows: (string | number | null)[][], merges: string[] = []): WbSheet => ({
  name,
  widths: [10],
  rows: rows.map((cells) => ({ cells })),
  merges,
});

const newMassageBook = () =>
  buildWorkbook([
    sheet(
      'Sheet1',
      [
        ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
        ['康养', 1, 'E2E古法中式', '房间', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
        ['头疗', 10, 'E2E头疗入静套餐', '房间', '120', 1280, 1480, '', '', '', '', '', '头疗房间'],
        ['足疗', 39, 'E2E足部疗愈', '大堂/房间', '40min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
        [null, 40, 'E2E伊索足浴', '房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
        ['小项', 50, 'E2E古法艾灸', '房间', '30min', 300, 400, '', '', '', '', '', '中医房间'],
        ['助浴', 51, 'E2E经络搓背', '浴区', '45min', 300, '男/女', '', '', '', '', '', '浴区'],
        [null, 70, '', '', '', '', '', '', '', '', '', '', ''],
      ],
      ['A4:A5'],
    ),
  ]);

async function send<T = unknown>(page: Page, method: 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? {} : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test.describe('全品类价目表支持房型导入与康美部特殊跨房型二次确认', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会切换演示库价目草稿，只在门店电脑尺寸执行一次');
  restoreItemRoomGroupsAfterEach();

  test('上传新表生效 → 平常只显支持房型 → 大堂全非客房支持 → 康美部手动跨房型二次确认出单', async ({ page, browser }) => {
    await login(page, 'linlan');
    await expect(page.getByRole('navigation', { name: /主导航|后台/ }).first()).toBeVisible({ timeout: 30_000 });

    // 1. 后台「全品类价目表」单独上传新表（工作表名 Sheet1，含新板块/大堂/中医房/空编号 70），预览 0 错误 → 导入草稿 → 切换生效
    await page.goto('/admin/catalog/full');
    const root = page.getByTestId('price-catalog');
    await expect(root.getByTestId('price-catalog-import')).toBeVisible();
    await root.getByTestId('price-catalog-target').selectOption('massage');
    await root.getByTestId('price-catalog-file').setInputFiles({
      name: '新全品类价目表.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: newMassageBook(),
    });
    await root.getByTestId('price-catalog-preview').click();
    const preview = root.getByTestId('price-catalog-preview-result');
    await expect(preview).toContainText('没有问题：6 项');
    await expect(preview.getByTestId('price-catalog-issues')).toContainText('70');
    // MC2：旧「支持房型」列跳过并给温和提示，无需存疑确认直接放行导入
    await expect(root.getByTestId('price-room-sync-warning')).toHaveCount(0);
    await expect(root.getByTestId('price-catalog-apply')).toBeEnabled();
    await root.getByTestId('price-catalog-apply').click();
    await expect(root.getByTestId('price-catalog-done')).toContainText('已导入草稿');

    const overview = await getJson<{ active: { id: number } | null; draft: { id: number } | null }>(page, '/api/admin/price-catalog');
    const hadActive = !!overview.active;
    const beforeRoomsAdmin = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
    const savedMatrixBackup = beforeRoomsAdmin.categories
      .filter((c) => c.active && (c.source === 'service' || c.source === 'hall'))
      .map((c) => ({
        categoryId: c.id,
        categories: beforeRoomsAdmin.itemCategories[String(c.id)] ?? [],
        preferred: beforeRoomsAdmin.itemPreferred[String(c.id)] ?? [],
      }));
    expect(overview.draft?.id).toBeTruthy();
    await send(page, 'post', '/api/admin/price-catalog/activate', {
      draftId: overview.draft!.id,
      countReason: 'E2E 排房单闸门与跨房型二次确认验收',
      opKey: randomUUID(),
    });

    // 2. 准备隔离房号（SPA/按摩/头疗/足浴/中医/大厅/客房）、配置门店房间矩阵（MC2 / MC4）、手牌与康美部员工账号
    const ledger = await getJson<SpaceLedger>(page, '/api/admin/spaces');
    const needed = [
      ['S981', 'SPA', 'E2E验证SPA房'],
      ['M981', '按摩', 'E2E验证按摩房'],
      ['T981', '头疗', 'E2E验证头疗房'],
      ['F981', '足浴', 'E2E验证足浴房'],
      ['Z981', '中医', 'E2E验证中医房'],
      ['L981', '休息大厅', 'E2E验证大厅床位'],
      ['R981', '客房', 'E2E验证客房'],
    ].filter(([code]) => !ledger.spaces.some((s) => s.code === code));
    if (needed.length) {
      const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', ...needed.map(([code, type, name]) => `L3,${code![0]},${code},${type},1,${name},,${code},E2E`)].join('\r\n');
      await send(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-override-rooms.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
    }
    let roomsAdminNow = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
    let origSharedMassageCat: { id: number; name: string; source: string; businessTypes: string[]; sortOrder: number } | null = null;
    let createdHeadCatId: number | null = null;
    if (!roomsAdminNow.categories.some((c) => c.active && c.businessTypes.includes('中医'))) {
      roomsAdminNow = await send<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', { name: '中医房', source: 'service', businessTypes: ['中医'], active: true });
    }
    const massageCat = roomsAdminNow.categories.find((c) => c.active && c.businessTypes.includes('按摩'));
    const headCat = roomsAdminNow.categories.find((c) => c.active && c.businessTypes.includes('头疗'));
    if (massageCat && headCat && massageCat.id === headCat.id) {
      origSharedMassageCat = { id: massageCat.id, name: massageCat.name, source: massageCat.source, businessTypes: [...massageCat.businessTypes], sortOrder: massageCat.sortOrder };
      roomsAdminNow = await send<RoomCategoriesAdmin>(page, 'put', `/api/admin/room-categories/${massageCat.id}`, {
        name: massageCat.name,
        source: massageCat.source,
        businessTypes: massageCat.businessTypes.filter((x) => x !== '头疗'),
        sortOrder: massageCat.sortOrder,
        active: true,
        version: massageCat.version,
      });
      roomsAdminNow = await send<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', { name: '头疗房', source: 'service', businessTypes: ['头疗'], active: true });
      createdHeadCatId = roomsAdminNow.categories.find((c) => c.active && c.businessTypes.includes('头疗'))!.id;
    }
    const catByBt = (bt: string) => roomsAdminNow.categories.find((c) => c.active && c.businessTypes.includes(bt))!.id;
    await send(page, 'put', '/api/admin/room-item-matrix', {
      types: [
        { categoryId: catByBt('SPA'), categories: ['康养', '足疗'], preferred: [] },
        { categoryId: catByBt('按摩'), categories: ['康养', '足疗'], preferred: [] },
        { categoryId: catByBt('头疗'), categories: ['康养', '头疗', '足疗'], preferred: ['头疗'] },
        { categoryId: catByBt('足浴'), categories: ['足疗'], preferred: ['足疗'] },
        { categoryId: catByBt('中医'), categories: ['小项', '足疗'], preferred: [] },
        { categoryId: catByBt('休息大厅'), categories: ['足疗'], preferred: [] },
      ],
    });
    const admin = await getJson<{ rules: { enabled: boolean } }>(page, '/api/admin/technicians');
    if (!admin.rules.enabled) await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });

    const phone = `1${String(Date.now()).slice(-10)}`;
    const { temporaryPassword } = await send<{ temporaryPassword: string }>(page, 'post', '/api/staff', {
      phone,
      displayName: '康美跨房测试员',
      position: 'kangmei.staff',
    });

    const board = await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board');
    const freeTag = board.tags.find((t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && !t.visit)?.code;
    expect(freeTag).toBeTruthy();
    await send(page, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: freeTag!, zone: 'female' }] });

    // 3. 以康美部员工登录打开「项目安排」
    const kmCtx = await browser.newContext({ viewport: { width: 1366, height: 840 } });
    const km = await kmCtx.newPage();
    try {
      await login(km, phone, temporaryPassword);
      await km.fill('#cur', temporaryPassword);
      await km.fill('#new', 'Kangmei2026');
      await km.fill('#confirm', 'Kangmei2026');
      await km.getByRole('button', { name: '保存新密码' }).click();
      await afterPasswordChange(km);
      await km.goto('/crm/room-arrange');
      await expect(km.getByTestId('room-arrange')).toBeVisible({ timeout: 30_000 });

      // 刷入第 1 位手牌
      await km.getByTestId('arrange-tag-1').fill(freeTag!);
      await km.getByTestId('arrange-tag-1').press('Enter');
      await expect(km.getByTestId('arrange-guest-1')).toContainText('女');

      // 选项目：E2E头疗入静套餐（支持房型：头疗房间）
      await km.getByTestId('arrange-item-1').click();
      await km.getByTestId('arrange-item-search').fill('E2E头疗入静套餐');
      await km.getByTestId('arrange-item-search').press('Enter');
      await expect(km.getByTestId('arrange-item-1')).toContainText('E2E头疗入静套餐');

      // 正常态选房：只显示头疗房 T981，不显示按摩房 M981、足浴房 F981、客房 R981
      await km.getByTestId('arrange-room-1').click();
      const picker = km.getByTestId('arrange-room-picker');
      await expect(picker.getByTestId('arrange-room-option-T981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-M981')).toHaveCount(0);
      await expect(picker.getByTestId('arrange-room-option-F981')).toHaveCount(0);
      await expect(picker.getByTestId('arrange-room-option-R981')).toHaveCount(0);

      // 特殊情况：康美部点击开启「显示其他非客房房型」→ M981 出现且标提醒，客房 R981 仍不出现
      await picker.getByTestId('arrange-room-override-toggle').click();
      await expect(picker.getByTestId('arrange-room-option-M981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-override-tag-M981')).toContainText('非支持房型 · 需二次确认');
      await expect(picker.getByTestId('arrange-room-option-R981')).toHaveCount(0);

      // 点击 M981 弹出二次确认提醒；先取消确认不选中，再点一次确认硬性安排
      await picker.getByTestId('arrange-room-option-M981').click();
      await expect(km.getByTestId('arrange-room-override-ask')).toContainText('E2E头疗入静套餐');
      await expect(km.getByTestId('arrange-room-override-ask')).toContainText('头疗房');
      await km.getByTestId('arrange-room-override-cancel').click();
      await expect(km.getByTestId('arrange-room-override-ask')).toHaveCount(0);

      await picker.getByTestId('arrange-room-option-M981').click();
      await km.getByTestId('arrange-room-override-confirm').click();
      await expect(km.getByTestId('arrange-room-1')).toContainText('M981');
      await expect(km.getByTestId('arrange-room-override-badge-1')).toContainText('特殊跨房型（已确认）');

      // 换选大堂项目「E2E足部疗愈」（大堂/足浴房间）验证所有非客房房间直接显示，客房仍不显示
      await km.getByTestId('arrange-room-clear-1').click();
      await km.getByTestId('arrange-item-1').click();
      await km.getByTestId('arrange-item-search').fill('E2E足部疗愈');
      await km.getByTestId('arrange-item-search').press('Enter');
      await km.getByTestId('arrange-room-1').click();
      await expect(picker.getByTestId('arrange-room-option-S981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-M981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-T981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-F981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-Z981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-L981')).toBeVisible();
      await expect(picker.getByTestId('arrange-room-option-R981')).toHaveCount(0);
      await km.getByRole('button', { name: '返回' }).click();

      // 切回 E2E头疗入静套餐 → 手选 M981 二次确认 → 核对出单框带「特殊跨房型」→ 确认出单成功
      await km.getByTestId('arrange-item-1').click();
      await km.getByTestId('arrange-item-search').fill('E2E头疗入静套餐');
      await km.getByTestId('arrange-item-search').press('Enter');
      await km.getByTestId('arrange-room-1').click();
      await picker.getByTestId('arrange-room-override-toggle').click();
      await picker.getByTestId('arrange-room-option-M981').click();
      await km.getByTestId('arrange-room-override-confirm').click();

      await km.getByTestId('arrange-submit').click();
      await expect(km.getByTestId('arrange-review-1')).toContainText('特殊跨房型');
      await expect(km.getByTestId('arrange-review-1')).toContainText('M981');
      await km.getByTestId('arrange-confirm').click();
      await expect(km.getByTestId('arrange-done')).toContainText('已出 1 单');
    } finally {
      await kmCtx.close();
      // 用完恢复（R29）：收掉 M981 的候排房态、撤销测试手牌来访、回滚价目表到原生效版本，不污染同通道后续用例
      const roomCard = async () =>
        (
          await getJson<{ rooms: { spaceId: number | null; code: string; status: string; version: number; guests: { sessions: { id: number; status: string }[] }[] }[] }>(page, '/api/room-center')
        ).rooms.find((r) => r.code === 'M981');
      let m = await roomCard();
      if (m?.spaceId) {
        for (const s of m.guests.flatMap((g) => g.sessions)) {
          if (s.status === 'waiting') await page.request.post(`/api/clockroom/sessions/${s.id}/void`, { data: { reason: 'E2E 收尾' } });
        }
        m = await roomCard();
        if (m?.spaceId && m.status === 'in_use') await page.request.post(`/api/room-center/rooms/${m.spaceId}/checkout`, { data: { clientKey: randomUUID(), expectedVersion: m.version } });
        m = await roomCard();
        if (m?.spaceId && m.status === 'dirty') await page.request.post(`/api/room-center/rooms/${m.spaceId}/cleaned`, { data: { clientKey: randomUUID(), expectedVersion: m.version } });
        m = await roomCard();
        if (m?.spaceId && m.status === 'inspect') await page.request.post(`/api/room-center/rooms/${m.spaceId}/inspected`, { data: { clientKey: randomUUID(), expectedVersion: m.version } });
      }
      const visitId = (await getJson<{ tags: BoardTag[] }>(page, '/api/frontdesk/board')).tags.find((t) => t.code === freeTag)?.visit?.id;
      if (visitId) {
        const v = await getJson<{ status: string; lines: { id: number; status: string }[] }>(page, `/api/frontdesk/visits/${visitId}`);
        if (v.status === 'open') {
          for (const l of v.lines.filter((x) => x.status === 'active')) await page.request.post(`/api/frontdesk/lines/${l.id}/void`, { data: { reason: 'E2E 收尾' } });
          await page.request.post(`/api/frontdesk/visits/${visitId}/cancel`, { data: { reason: 'E2E 收尾' } });
        }
      }
      if (hadActive) {
        const afterOv = await getJson<{ active: { id: number } | null; previous: { id: number } | null }>(page, '/api/admin/price-catalog');
        if (afterOv.active && afterOv.previous) {
          await page.request.post('/api/admin/price-catalog/rollback', { data: { activeId: afterOv.active.id, reason: 'E2E 用完恢复原价目表', opKey: randomUUID() } });
        }
      }
      if (createdHeadCatId !== null) {
        const curAdmin = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
        const head = curAdmin.categories.find((c) => c.id === createdHeadCatId);
        if (head?.active) {
          await page.request.put(`/api/admin/room-categories/${head.id}`, {
            data: { name: head.name, source: head.source, businessTypes: head.businessTypes, sortOrder: head.sortOrder, active: false, version: head.version },
          });
        }
      }
      if (origSharedMassageCat) {
        const curAdmin = await getJson<RoomCategoriesAdmin>(page, '/api/admin/room-categories');
        const cur = curAdmin.categories.find((c) => c.id === origSharedMassageCat!.id);
        if (cur) {
          await page.request.put(`/api/admin/room-categories/${cur.id}`, {
            data: {
              name: origSharedMassageCat.name,
              source: origSharedMassageCat.source,
              businessTypes: origSharedMassageCat.businessTypes,
              sortOrder: origSharedMassageCat.sortOrder,
              active: true,
              version: cur.version,
            },
          });
        }
      }
      if (savedMatrixBackup.length > 0) {
        await page.request.put('/api/admin/room-item-matrix', { data: { types: savedMatrixBackup } });
      }
    }
  });
});
