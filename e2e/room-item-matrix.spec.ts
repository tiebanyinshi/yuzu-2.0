// 「房间 → 项目与房间」（店主 2026-12-15 FJ24、FJ35，docs/ROOM_BILLING_1215.md 第 5 节）浏览器验收：
// 自己建一个编造分类的项目、两个休息大厅类的房型（各管一种自编的大厅业态、各一间床位；技师业态都已归默认房型，演示库一开始没有房间），在表里把房型甲设成「首选」、乙设成「不能做」，保存；点开这一行看单个项目「跟分类」，
// 单独设到一个房型、改回跟分类；房型树上「能做的项目」写着首选、点过去就是这一页。做完还原，项目、房间、房型停用。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { priceNameKey, type PriceCatalogEntry, type PriceCatalogOverview } from '../src/shared/price-catalog';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import type { Catalog } from '../src/shared/types';
import { passPortal } from './portal';

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 有生效的全品类价目表时，「项目与房间」只列价目表里的技师项目（XF7）；这里把合成测试项目挂进价目表，返回清理函数 */
async function registerInActivePriceList(page: Page, itemId: number, name: string, section: '康疗' | '大堂按摩' = '康疗'): Promise<() => Promise<void>> {
  const ov = await call<PriceCatalogOverview>(page, 'get', '/api/admin/price-catalog');
  if (!ov.active) return async () => {};
  const setId = ov.active.id;
  const entry = await call<PriceCatalogEntry>(page, 'post', `/api/admin/price-catalog/sets/${setId}/entries`, {
    opKey: randomUUID(),
    sheet: 'massage',
    kind: 'massage',
    section,
    name,
    priceMode: 'single',
    priceCents: 9900,
    durationMinutes: 60,
  });
  const entryKey = priceNameKey(entry);
  await call(page, 'post', '/api/admin/price-catalog/links', { opKey: randomUUID(), entryKey, itemId });
  return async () => {
    await call(page, 'post', '/api/admin/price-catalog/links', { opKey: randomUUID(), entryKey, itemId: null });
    const latestSet = await call<{ entries: PriceCatalogEntry[] }>(page, 'get', `/api/admin/price-catalog/sets/${setId}`);
    const latest = latestSet.entries.find((e) => e.id === entry.id);
    if (latest?.active) {
      await call(page, 'post', `/api/admin/price-catalog/entries/${entry.id}/active`, {
        opKey: randomUUID(),
        version: latest.version,
        active: false,
        reason: 'e2e cleanup',
      });
    }
  };
}

test('项目与房间：设首选、不能做，保存；单个项目单独设、改回跟分类；房型树与消费项目指过来', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改房型能做的项目（做完还原），只在门店电脑尺寸跑一次');
  await login(page);
  const s = String(Date.now()).slice(-5);
  const cat = `E2E类${s}`;
  const name = `E2E项目${s}`;
  const made = await call<Catalog>(page, 'post', '/api/items', { name, category: cat, durationMinutes: 60, technicianRequired: true, price: 9900 });
  const itemId = made.items.find((i) => i.name === name)!.id;
  const unlinkPrice = await registerInActivePriceList(page, itemId, name);
  const floorId = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).floors.find((f) => f.active)!.id;
  const spaces: number[] = [];
  const made2: number[] = [];
  // 两个休息大厅类的房型，各管一种自编的大厅业态（名字带「大厅」，能安排技师），各一间这个业态的床位
  for (const [tag, room] of [
    ['甲', `MA${s}`],
    ['乙', `MB${s}`],
  ] as const) {
    const d = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
      name: `E2E房${tag}${s}`,
      source: 'hall',
      businessTypes: [`大厅${tag}${s}`],
      sortOrder: 9100,
      groupName: '',
      department: 'kangmei',
    });
    made2.push(d.categories.find((c) => c.name === `E2E房${tag}${s}`)!.id);
    const l = await call<SpaceLedger>(page, 'post', '/api/admin/spaces', {
      code: room,
      floorId,
      zoneId: null,
      businessType: `大厅${tag}${s}`,
      capacity: 1,
      areaCentiM2: null,
      displayName: `E2E房${tag}`,
      nameEn: '',
      sellable: true,
      sourceLabel: '',
      note: '',
      verifyStatus: 'confirmed',
    });
    spaces.push(l.spaces.find((x) => x.code === room)!.id);
  }
  const before = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
  const [a, b] = made2.map((id) => before.categories.find((c) => c.id === id)!) as [RoomCategoriesAdmin['categories'][number], RoomCategoriesAdmin['categories'][number]];
  try {
    await page.goto('/admin/rooms/items');
    const card = page.getByTestId('room-item-matrix');
    await expect(card).toBeVisible();
    await expect(page.getByTestId('subnav-items')).toHaveAttribute('aria-current', 'page');
    const cellA = card.getByTestId(`rim-cell-${a.name}-${cat}`);
    const cellB = card.getByTestId(`rim-cell-${b.name}-${cat}`);
    await expect(cellA).toHaveValue('ok');
    await expect(card.getByTestId('rim-save')).toBeDisabled();
    await cellA.selectOption('preferred');
    await cellB.selectOption('no');
    await expect(card.getByTestId('rim-save')).toContainText('2 列');
    await card.getByTestId('rim-save').click();
    await expect(page.getByText('项目与房间已保存（2 列）')).toBeVisible();
    await expect(card.getByTestId('rim-save')).toBeDisabled();
    const saved = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
    expect(saved.itemPreferred[String(a.id)]).toContain(cat);
    expect(saved.itemCategories[String(b.id)] ?? []).not.toContain(cat);
    // 原来不限的房型改「不能做」以后别的类照旧能做
    for (const other of before.itemCategoryOptions.filter((x) => x !== cat)) expect(saved.itemCategories[String(b.id)] ?? [other]).toContain(other);

    // 点开这一行：单个项目跟分类；单独设到房型甲，再改回跟分类
    await card.getByTestId(`rim-expand-${cat}`).click();
    const row = card.getByTestId(`rim-item-${name}`);
    await expect(row).toContainText('跟分类');
    await row.getByTestId(`rim-item-edit-${name}`).click();
    const dialog = page.getByTestId('rim-item-dialog');
    await dialog.getByTestId(`item-rooms-whole-${a.name}`).click();
    await page.getByTestId('rim-item-save').click();
    await expect(page.getByText(`「${name}」能在哪些房间做已保存`)).toBeVisible();
    await expect(row).toContainText('能做');
    await row.getByTestId(`rim-item-edit-${name}`).click();
    await page.getByTestId('rim-item-dialog').getByTestId(`item-rooms-whole-${a.name}`).click();
    await expect(page.getByTestId('rim-item-save')).toHaveText('改回跟分类');
    await page.getByTestId('rim-item-save').click();
    await expect(page.getByText(`「${name}」改回跟分类`)).toBeVisible();
    expect((await call<Catalog>(page, 'get', '/api/catalog?all=1')).items.find((i) => i.id === itemId)).toMatchObject({ roomCategoryIds: [], roomSpaceIds: [] });

    // 房型树上「能做的项目」写着首选、点过去就是这一页
    await page.goto('/admin/rooms');
    await page.getByTestId(`room-category-${a.name}`).click();
    await expect(page.getByTestId(`room-category-item-text-${a.name}`)).toContainText(`首选：`);
    await page.getByTestId(`room-category-items-${a.name}`).click();
    await expect(page).toHaveURL(/\/admin\/rooms\/items$/);
  } finally {
    await unlinkPrice();
    // 还原：两个房型改回不限、没有首选；项目、房间、房型停用（不删）
    await call(page, 'put', '/api/admin/room-item-matrix', { types: made2.map((id) => ({ categoryId: id, categories: null, preferred: [] })) });
    const cur = (await call<Catalog>(page, 'get', '/api/catalog?all=1')).items.find((i) => i.id === itemId)!;
    await call(page, 'put', `/api/items/${itemId}`, { name: cur.name, category: cur.category, durationMinutes: 60, technicianRequired: true, price: 9900, active: false });
    const l = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
    for (const id of spaces) {
      const sp = l.spaces.find((x) => x.id === id)!;
      await call(page, 'put', `/api/admin/spaces/${id}`, {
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
        active: false,
        version: sp.version,
      });
    }
    const d = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
    for (const id of made2) {
      const c = d.categories.find((x) => x.id === id)!;
      if (c.active)
        await call(page, 'put', `/api/admin/room-categories/${id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
    }
  }
});

// 店主 2026-12-18「轰趴房要能做很多其他项目」（RF136，docs/CRM_ROOM_FLOW.md 第 72 节）：轰趴房（开单即占用、业态带派对）也进表，
// 没设过写「照价目表」、照实显示；改一格保存以后照表；「改回照价目表」再存回去。做完还原，项目、房型停用。
test('项目与房间：轰趴房也进表，没设照价目表，改一格照表、能改回', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '会改房型能做的项目（做完还原），只在门店电脑尺寸跑一次');
  await login(page);
  const s = String(Date.now()).slice(-5);
  const cat = `E2E类${s}`;
  const name = `E2E项目${s}`;
  const made = await call<Catalog>(page, 'post', '/api/items', { name, category: cat, durationMinutes: 60, technicianRequired: true, price: 9900 });
  const itemId = made.items.find((i) => i.name === name)!.id;
  const unlinkPrice = await registerInActivePriceList(page, itemId, name, '大堂按摩');
  const party = `E2E轰趴${s}`;
  const d0 = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
    name: party,
    source: 'party',
    businessTypes: [`派对${s}`],
    sortOrder: 9100,
    groupName: '',
    department: 'leisure',
  });
  const partyId = d0.categories.find((c) => c.name === party)!.id;
  try {
    await page.goto('/admin/rooms/items');
    const card = page.getByTestId('room-item-matrix');
    await expect(card.getByTestId(`rim-col-${party}`)).toBeVisible();
    await expect(card.getByTestId(`rim-col-price-${party}`)).toHaveText('照价目表');
    // 不在价目表里的技师项目照原来能进轰趴房
    const cell = card.getByTestId(`rim-cell-${party}-${cat}`);
    await expect(cell).toHaveValue('ok');
    await cell.selectOption('no');
    await expect(card.getByTestId(`rim-col-price-${party}`)).toHaveCount(0);
    await card.getByTestId('rim-save').click();
    await expect(page.getByText('项目与房间已保存（1 列）')).toBeVisible();
    const saved = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
    expect(saved.itemCategories[String(partyId)]).toBeDefined();
    expect(saved.itemCategories[String(partyId)]).not.toContain(cat);
    await expect(cell).toHaveValue('no');
    await card.getByTestId(`rim-col-any-${party}`).click();
    await expect(card.getByTestId(`rim-col-price-${party}`)).toHaveText('照价目表');
    await card.getByTestId('rim-save').click();
    // 上一次保存的「已保存（1 列）」提示可能还在，不按提示认：存完按钮变回不能点，库里这一列回到没设
    await expect(card.getByTestId('rim-save')).toBeDisabled();
    await expect.poll(async () => (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).itemCategories[String(partyId)]).toBeUndefined();
  } finally {
    await unlinkPrice();
    await call(page, 'put', '/api/admin/room-item-matrix', { types: [{ categoryId: partyId, categories: null, preferred: [] }] });
    const cur = (await call<Catalog>(page, 'get', '/api/catalog?all=1')).items.find((i) => i.id === itemId)!;
    await call(page, 'put', `/api/items/${itemId}`, { name: cur.name, category: cur.category, durationMinutes: 60, technicianRequired: true, price: 9900, active: false });
    const c = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((x) => x.id === partyId)!;
    if (c.active)
      await call(page, 'put', `/api/admin/room-categories/${partyId}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
  }
});
