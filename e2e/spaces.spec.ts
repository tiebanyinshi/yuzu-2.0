// 空间台账浏览器验收（RQ-004 第一段；店主 2026-12-14 瘦身后，docs/SPACES.md 第 15 节、PENDING_DECISIONS KT1–KT7）：
// 页面上不再有核对状态、品牌名提醒、别名面板、面积、编码图原始标注、导出空间清单、旧模版导入；
// 留下的每一样走一遍：新建空间（显示名空着用房号）→「楼层与区域」建区域、放空间 → 树上修改详情（库里原来的面积、原始标注原样留着）
// → 停用、在「停用的空间」里改回在用 →「客房」里新建房间挂接空间（房号 = 编码）→ 停用这间、在页底「停用着、还挂着空间的」里取消挂接（JG63）；导入结果不明时在页面上方查回、按原内容重新提交，只写一次。
// 编码带时间戳（可重复执行）；结束时取消挂接、停用这次的空间与区域，免得之后新建客房房间被要求选空间。
// 依赖演示数据（仅独立演示库），账号店主 linlan，密码 yuzu2026。
import { expect, test, type Page } from '@playwright/test';
import type { RoomsAdmin } from '../src/shared/rooms';
import type { Space, SpaceLedger } from '../src/shared/spaces';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;
async function send<T = Record<string, unknown>>(page: Page, method: 'POST' | 'PUT', url: string, data: unknown): Promise<T> {
  const res = method === 'POST' ? await page.request.post(url, { data }) : await page.request.put(url, { data });
  expect(res.ok(), `${url} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}
const ledgerOf = (page: Page) => getJson<SpaceLedger>(page, '/api/admin/spaces');
const spaceOf = async (page: Page, code: string) => (await ledgerOf(page)).spaces.find((x) => x.code === code)!;
/** 改一个空间：其余几样原样带回 */
const putSpace = (page: Page, s: Space, patch: Partial<Space>) =>
  send<SpaceLedger>(page, 'PUT', `/api/admin/spaces/${s.id}`, {
    floorId: s.floorId,
    zoneId: s.zoneId,
    businessType: s.businessType,
    capacity: s.capacity,
    areaCentiM2: s.areaCentiM2,
    displayName: s.displayName,
    nameEn: s.nameEn,
    sellable: s.sellable,
    sourceLabel: s.sourceLabel,
    note: s.note,
    active: s.active,
    version: s.version,
    ...patch,
  });

/** 结束时收尾：这次的客房房间取消挂接并停用，这次的空间、区域停用（台账里没有在用的客房时，新建房间不要求选空间） */
async function cleanup(page: Page, codes: string[], zoneName: string) {
  const admin = await getJson<RoomsAdmin>(page, '/api/admin/rooms');
  for (const room of admin.rooms.filter((r) => r.spaceCode && codes.includes(r.spaceCode))) {
    await send(page, 'PUT', `/api/admin/rooms/rooms/${room.id}`, {
      roomNo: `X${room.spaceCode!.slice(1)}`,
      floor: room.floor,
      roomTypeId: room.roomTypeId,
      sortOrder: room.sortOrder,
      active: false,
      spaceId: null,
      linkReason: 'E2E 结束清理',
    });
  }
  const ledger = await ledgerOf(page);
  for (const s of ledger.spaces.filter((x) => codes.includes(x.code) && x.active)) await putSpace(page, s, { active: false });
  const zone = (await ledgerOf(page)).zones.find((z) => z.name === zoneName && z.active);
  if (zone) await send(page, 'PUT', `/api/admin/spaces/zones/${zone.id}`, { name: zone.name, nameEn: zone.nameEn, note: zone.note, sortOrder: zone.sortOrder, active: false, version: zone.version });
}

test.describe('空间台账（店主 2026-12-14 瘦身后）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会写入台账的流程只在门店电脑尺寸执行一次');

  test('新建空间 → 建区域、放空间 → 改详情（面积、原始标注不丢）→ 停用、改回在用 → 客房房间挂接空间；去掉的几样不再出现', async ({ page }) => {
    const s = String(Date.now()).slice(-5);
    const [spa, room] = [1, 2].map((n) => `E${s}${n}`) as [string, string];
    const zoneName = `E2E 区 ${s}`;
    await login(page, 'linlan');
    try {
      // 店主 2026-12-15（FJ1）：台账一栏与「新建空间」跟着房型树搬到后台「房间」；空间台账只剩楼层与区域、底图、实时位置
      await page.goto('/admin/rooms');
      await expect(page.getByRole('heading', { name: '房间', exact: true })).toBeVisible();
      await expect(page.getByTestId('spaces-summary')).toBeVisible();
      // 去掉的几样（KT2、KT3、KT6）
      await expect(page.getByTestId('spaces-export')).toHaveCount(0);
      await expect(page.getByTestId('spaces-unverified')).toHaveCount(0);
      await expect(page.getByTestId('spaces-nobrand')).toHaveCount(0);
      const l3 = (await ledgerOf(page)).floors.find((f) => f.code === 'L3')!;

      // 新建空间：没有面积、编码图原始标注、核对状态；显示名空着用房号
      for (const [code, type, name] of [
        [spa, 'SPA', `E2E SPA ${s}`],
        [room, '客房', ''],
      ] as const) {
        await page.getByTestId('spaces-new').click();
        const dialog = page.getByRole('dialog', { name: '新建空间' });
        await expect(dialog).not.toContainText('面积');
        await expect(dialog).not.toContainText('编码图原始标注');
        await expect(dialog).not.toContainText('核对');
        await dialog.getByTestId('space-code').fill(code);
        await dialog.getByTestId('space-floor').selectOption(String(l3.id));
        await dialog.getByTestId('space-type').fill(type);
        await dialog.getByTestId('space-capacity').fill('2');
        if (name) await dialog.getByTestId('space-name').fill(name);
        await dialog.getByTestId('space-save').click();
        await expect(page.getByText(`已新建空间 ${code}`)).toBeVisible();
        await expect(dialog).toHaveCount(0);
      }
      const created = await spaceOf(page, room);
      expect([created.displayName, created.verifyStatus, created.capacity]).toEqual([room, 'confirmed', 2]);

      // 楼层与区域（空间台账）：L3 建区域，再把两间放进来
      await page.goto('/admin/spaces');
      await expect(page.getByRole('heading', { name: '空间台账' })).toBeVisible();
      await expect(page.getByTestId('subnav-zones')).toHaveAttribute('aria-current', 'page');
      await page.getByTestId('zone-new-L3').click();
      await page.getByTestId('zone-name').fill(zoneName);
      await page.getByTestId('zone-save').click();
      await expect(page.getByText(`已新建区域「${zoneName}」`)).toBeVisible();
      await page.getByTestId(`zone-fill-${zoneName}`).click();
      const fill = page.getByRole('dialog', { name: `给「${zoneName}」放空间` });
      await fill.getByTestId('zone-spaces-search').fill(`E${s}`);
      await fill.getByTestId(`zone-space-${spa}`).click();
      await fill.getByTestId(`zone-space-${room}`).click();
      await fill.getByTestId('zone-spaces-save').click();
      await expect(page.getByText(`2 个空间放进了「${zoneName}」`)).toBeVisible();
      await expect(page.getByTestId('floor-L3')).toContainText(zoneName);
      const zoneId = (await ledgerOf(page)).zones.find((z) => z.name === zoneName)!.id;
      expect((await spaceOf(page, spa)).zoneId).toBe(zoneId);

      // 库里原来有面积、编码图原始标注的（以前导入的）：页面上不显示，改详情保存以后原样留着（KT4）
      await putSpace(page, await spaceOf(page, spa), { areaCentiM2: 1250, sourceLabel: `E2E 标注 ${s}` });
      await page.goto('/admin/rooms');
      await page.getByTestId('room-tree-search').fill(spa);
      await page.getByTestId(`room-tree-room-${spa}`).click();
      await expect(page.getByTestId('room-tree-space-code')).toHaveText(spa);
      await page.getByTestId('room-tree-space-edit').click();
      const edit = page.getByRole('dialog', { name: new RegExp(`空间 ${spa}`) });
      await expect(edit).not.toContainText('别名');
      await edit.getByTestId('space-name').fill(`E2E SPA 改 ${s}`);
      await edit.getByTestId('space-capacity').fill('3');
      await edit.getByTestId('space-save').click();
      const saved = page.locator('[aria-live="polite"]').getByText(`空间 ${spa} 已保存`, { exact: true });
      await expect(saved).toBeVisible();
      const firstNotice = await saved.evaluateHandle((el) => el);
      const edited = await spaceOf(page, spa);
      expect([edited.displayName, edited.capacity, edited.areaCentiM2, edited.sourceLabel, edited.zoneId]).toEqual([`E2E SPA 改 ${s}`, 3, 1250, `E2E 标注 ${s}`, zoneId]);

      // 停用（树上）→ 默认隐藏不再显示「停用的空间」→ 通过 API 改回在用
      await page.getByTestId('room-tree-space-stop').click();
      await page.getByTestId('room-tree-space-stop-confirm').click();
      await expect(page.getByText(`${spa} 已停用`)).toBeVisible();
      await expect(page.getByTestId('spaces-inactive-toggle')).toHaveCount(0);
      expect((await spaceOf(page, spa)).active).toBe(false);
      const stopped = await spaceOf(page, spa);
      await send(page, 'PUT', `/api/admin/spaces/${stopped.id}`, {
        floorId: stopped.floorId,
        zoneId: stopped.zoneId,
        businessType: stopped.businessType,
        displayName: stopped.displayName,
        capacity: stopped.capacity,
        areaCentiM2: stopped.areaCentiM2,
        sourceLabel: stopped.sourceLabel,
        active: true,
        version: stopped.version,
      });
      expect((await spaceOf(page, spa)).active).toBe(true);
      expect(firstNotice).toBeTruthy();

      // 「客房」里新建房间：选空间，房号就是编码
      let admin = await getJson<RoomsAdmin>(page, '/api/admin/rooms');
      if (!admin.types.some((t) => t.active)) admin = await send<RoomsAdmin>(page, 'POST', '/api/admin/rooms/types', { name: `E2E 空间房型 ${s}`, kind: 'daily', price: 20000 });
      const type = admin.types.find((t) => t.active)!;
      const target = admin.spaces.find((x) => x.code === room)!;
      expect(admin.spaceRequired).toBe(true);
      await page.goto('/admin/rooms/hotel');
      await page.getByTestId('rooms-room-new').click();
      const roomDialog = page.getByRole('dialog', { name: '新建房间' });
      await roomDialog.getByTestId('rooms-room-space').selectOption(String(target.id));
      await expect(roomDialog.getByTestId('rooms-room-no')).toHaveValue(room);
      await expect(roomDialog.getByTestId('rooms-room-no')).toBeDisabled();
      await roomDialog.getByTestId('rooms-room-type').selectOption(String(type.id));
      await roomDialog.getByTestId('rooms-room-save').click();
      await expect(page.getByText(`已新建房间「${room}」`)).toBeVisible();
      await expect(page.getByTestId(`rooms-room-${room}`)).toContainText(`空间 ${room}`);

      // JG63：停用这间以后清单里不列了，它还挂着空间——收在页底一行，点开取消挂接，空间才停得了
      const tail = page.getByTestId('rooms-stopped-linked');
      await page.getByTestId(`rooms-room-${room}`).getByRole('button', { name: '编辑' }).click();
      const editDialog = page.getByRole('dialog', { name: '编辑房间' });
      await editDialog.getByRole('radio', { name: '停用' }).click();
      await editDialog.getByTestId('rooms-room-save').click();
      await expect(editDialog).toBeHidden();
      await expect(page.getByTestId(`rooms-room-${room}`)).toHaveCount(0);
      await expect(tail.getByTestId('rooms-stopped-linked-toggle')).toContainText('停用着、还挂着空间的');
      await expect(tail.getByTestId(`rooms-stopped-${room}`)).toBeHidden();
      const held = await spaceOf(page, room);
      const refused = await page.request.put(`/api/admin/spaces/${held.id}`, { data: { ...held, active: false } });
      expect(refused.status()).toBe(409);
      expect(await refused.text()).toContain('房间 → 客房');
      await tail.getByTestId('rooms-stopped-linked-toggle').click();
      await tail.getByTestId(`rooms-stopped-unlink-${room}`).click();
      await page.getByRole('button', { name: '客房房间已停用' }).click();
      await page.getByTestId('rooms-stopped-unlink-confirm').click();
      await expect(page.getByText(`已取消挂接「${room}」`)).toBeVisible();
      await expect(page.getByTestId(`rooms-stopped-${room}`)).toHaveCount(0);
      await putSpace(page, await spaceOf(page, room), { active: false });
      expect((await spaceOf(page, room)).active).toBe(false);
      // 改回在用，再新建房间选它：按原来那间恢复，房号不会撞
      await putSpace(page, await spaceOf(page, room), { active: true });
      const before = (await getJson<RoomsAdmin>(page, '/api/admin/rooms')).rooms.find((r) => r.roomNo === room)!;
      const back = await send<RoomsAdmin>(page, 'POST', '/api/admin/rooms/rooms', { roomNo: '', roomTypeId: type.id, spaceId: before.spaceId ?? target.id });
      expect(back.rooms.filter((r) => r.roomNo === room)).toEqual([expect.objectContaining({ id: before.id, active: true, spaceId: target.id })]);

      // 回到台账：一栏写着客房已挂接
      await page.goto('/admin/rooms');
      await expect(page.getByTestId('spaces-summary')).toContainText('已挂接客房房间');
    } finally {
      await cleanup(page, [spa, room], zoneName);
    }
    expect((await getJson<RoomsAdmin>(page, '/api/admin/rooms')).spaces.some((x) => x.code === room && x.active)).toBe(false);
  });

  test('导入：没有旧模版了；写入时结果不明（响应丢了）→ 页面上方查回、按原内容重新提交，只写一次', async ({ page }) => {
    const s = String(Date.now()).slice(-5);
    // 房型名带「按摩」：新房间的业态照房型名推（第 4 批起房间只从《房间与房价》导，FJ25）
    const name = `E2E按摩${s.slice(-3)}`;
    const code = `Q3${s}`;
    await login(page, 'linlan');
    try {
      await page.goto('/admin/rooms/import');
      await expect(page.getByTestId('room-type-import')).toBeVisible();
      await expect(page.getByTestId('space-import-legacy')).toHaveCount(0);
      const csv = ['房型,房间号,几人间', `${name},${code},单人间`].join('\r\n');
      await page.getByTestId('room-type-file').setInputFiles({ name: `e2e-spaces-${s}.csv`, mimeType: 'text/csv', buffer: Buffer.from(`﻿${csv}`, 'utf8') });
      await page.getByTestId('room-type-preview').click();
      await page.getByTestId(`room-type-confirm-${name}`).getByText('该房型系统中不存在，是否确定创建？').click();
      await expect(page.getByTestId('room-type-overlay-summary')).toContainText('新建 1');

      // 请求没到服务端就断了：页面记下待确认，查回不到就按原内容重新提交
      let dropped = false;
      await page.route('**/api/admin/spaces/room-types/imports', (r) => {
        if (dropped || r.request().method() !== 'POST') return r.fallback();
        dropped = true;
        return r.abort('connectionreset');
      });
      await page.getByTestId('room-type-apply').click();
      await expect(page.getByText('导入结果待确认', { exact: true })).toBeVisible();
      await page.unroute('**/api/admin/spaces/room-types/imports');
      const pending = page.getByTestId('erp-pending');
      await expect(pending).toContainText('空间台账导入结果待确认');
      await pending.getByTestId('erp-pending-resend').click();
      await expect(page.getByText('空间台账导入已登记')).toBeVisible();
      await expect(pending).toHaveCount(0);
      await expect(page.getByTestId('room-type-history')).toContainText(`e2e-spaces-${s}.csv`);
      const ledger = await ledgerOf(page);
      expect(ledger.spaces.filter((x) => x.code === code).map((x) => x.active)).toEqual([true]);
    } finally {
      const sp = (await ledgerOf(page)).spaces.find((x) => x.code === code && x.active);
      if (sp) await putSpace(page, sp, { active: false });
    }
  });
});
