// 价格总览的「从旧设置换算」（店主 2026-12-15 第 2 批 2c，docs/ROOM_BILLING_1215.md 第 8 节、FJ47）浏览器验收：
// 自己建两个开房计时房的房型（自编业态）——一个有一间房、一个没房间。那间房的业态没设过房费，换算是「原样换过来 · 不收房费」、先勾上；
// 没房间的「换不了」、勾不了。只写自己建的那一个（别的先勾上的去掉），总览变成「不收房费」；再打开是「跟现在一样」。
// 做完把房间停用删掉、两个房型停用。账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test('从旧设置换算：有房间的换成「不收房费」写进去，没房间的换不了，再看跟现在一样', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会建两个房型和一间房（做完删掉、停用），只在门店电脑尺寸跑一次');
  await login(page, 'linlan');
  const s = String(Date.now()).slice(-5);
  const name = `E2E换算${s}`;
  const empty = `E2E空房型${s}`;
  const code = `Q${s}`;
  const ids: number[] = [];
  for (const [n, type, order] of [
    [name, `换算${s}`, 9300],
    [empty, `空房${s}`, 9301],
  ] as const) {
    const made = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
      name: n,
      source: 'party',
      businessTypes: [type],
      sortOrder: order,
      groupName: '',
      department: 'leisure',
    });
    ids.push(made.categories.find((c) => c.name === n)!.id);
  }
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${code},换算${s},2,E2E 换算房,,E2E 换算房,E2E`].join('\r\n');
  await call(page, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: 'e2e-room-fee-convert.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() });
  try {
    await page.goto('/admin/rooms/types');
    const overview = page.getByTestId('room-price-overview');
    await expect(overview.getByTestId(`room-price-fee-${name}`)).toHaveText('未定价');
    await overview.getByTestId('room-price-convert').click();
    const dlg = page.getByTestId('fee-convert-dialog');
    await expect(dlg.getByTestId(`fee-convert-status-${name}`)).toHaveText('原样换过来');
    await expect(dlg.getByTestId(`fee-convert-plan-${name}`)).toContainText('不收房费');
    await expect(dlg.getByTestId(`fee-convert-row-${name}`)).toContainText(`不收房费：${code}`);
    await expect(dlg.getByTestId(`fee-convert-pick-${name}`)).toBeChecked();
    await expect(dlg.getByTestId(`fee-convert-status-${empty}`)).toHaveText('换不了');
    await expect(dlg.getByTestId(`fee-convert-pick-${empty}`)).toBeDisabled();
    await expect(dlg.getByTestId(`fee-convert-notes-${empty}`)).toHaveText('这个房型还没有房间，旧设置里找不到它的价');

    // 只写自己建的这一个：演示库里别的房型先勾上的去掉。每次取剩下的第一个（`:checked` 取一次 all() 再逐个去勾，
    // 勾掉一个后面的就往前挪，会跳过、最后等一个已经不在的框到超时：CI 演示库先勾上 5 个时出过）
    const others = dlg.locator(`input[type="checkbox"]:checked:not([data-testid="fee-convert-pick-${name}"])`);
    for (let left = await others.count(); left > 0; left = await others.count()) {
      await others.first().uncheck();
      await expect(others).toHaveCount(left - 1);
    }
    await expect(page.getByTestId('fee-convert-count')).toHaveText('选了 1 个房型');
    await page.getByTestId('fee-convert-save').click();
    await expect(dlg).toHaveCount(0);
    await expect(overview.getByTestId(`room-price-fee-${name}`)).toHaveText('不收房费');
    await expect(overview.getByTestId(`room-price-fee-${empty}`)).toHaveText('未定价');

    await overview.getByTestId('room-price-convert').click();
    await expect(dlg.getByTestId(`fee-convert-status-${name}`)).toHaveText('跟现在一样');
    await expect(dlg.getByTestId(`fee-convert-pick-${name}`)).toBeDisabled();
    await page.getByRole('button', { name: '取消', exact: true }).click();
    await expect(dlg).toHaveCount(0);
  } finally {
    const ledger = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
    const sp = ledger.spaces.find((x) => x.code === code);
    if (sp) {
      const body = {
        floorId: sp.floorId,
        zoneId: sp.zoneId,
        businessType: sp.businessType,
        capacity: sp.capacity,
        areaCentiM2: sp.areaCentiM2,
        displayName: sp.displayName,
        nameEn: sp.nameEn,
        sellable: sp.sellable,
        sourceLabel: sp.sourceLabel,
        note: sp.note,
      };
      const off = sp.active ? await call<SpaceLedger>(page, 'put', `/api/admin/spaces/${sp.id}`, { ...body, active: false, version: sp.version }) : ledger;
      const now = off.spaces.find((x) => x.id === sp.id)!;
      await call(page, 'post', '/api/admin/spaces/delete', { spaces: [{ id: now.id, version: now.version }] });
    }
    const cats = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories;
    for (const id of ids) {
      const c = cats.find((x) => x.id === id);
      if (c?.active)
        await call(page, 'put', `/api/admin/room-categories/${id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
    }
  }
});
