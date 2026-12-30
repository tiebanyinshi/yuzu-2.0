// 房型的大类与板块（店主 2026-12-10，docs/CRM_ROOM_FLOW.md 第 18 节）浏览器验收：后台「房间 → 房型与房价」按板块、大类列房型，
// 修改里能改大类与板块；康美养生的页签按大类合并、下面一行是细分房型，没有「其他」页签；改到休闲娱乐的房型去休闲娱乐的房间页。
// 自己建三个房型（编造的业态）：两个各建一间房，一个空着（店主 2026-12-14：一间房都没有的房型不出页签，停用不要求选业态），做完房间、房型都停用。
// 账号：店主 linlan，密码 yuzu2026（仅独立演示库）。
// 店主 2026-12-10 改成左树右详情（第 22 节）：自己建一间编造业态的空间，搜出来、改房号、按房号归房型、把它的业态设成台位再去掉，做完停用、规则还原。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { SpaceLedger } from '../src/shared/spaces';
import type { UsageRules } from '../src/shared/usages';
import { loginToMain as login } from './portal';

async function call<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const tabNamed = (page: Page, name: string) => page.getByTestId('room-tabs').getByRole('tab', { name: new RegExp(`^${name}\\s`) });

test.describe('房型的大类与板块（店主 2026-12-10）', () => {
  test('后台按板块、大类列房型，改板块；房态页签按大类合并、下面一行细分房型，没有「其他」', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建房型、改板块（做完停用），只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const s = String(Date.now()).slice(-4);
    const [G, A, B, E] = [`E2E大类${s}`, `E2E甲${s}`, `E2E乙${s}`, `E2E空${s}`];
    const made: number[] = [];
    const spaces: number[] = [];
    const floorId = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).floors.find((f) => f.active)!.id;
    try {
      for (const [name, type, room] of [
        [A, `E${s}甲`, `EA${s}`],
        [B, `E${s}乙`, `EB${s}`],
        [E, `E${s}空`, null],
      ] as const) {
        const d = await call<RoomCategoriesAdmin>(page, 'post', '/api/admin/room-categories', {
          name,
          // 编造的业态不是技师服务类，按大厅类建
          source: 'hall',
          businessTypes: [type],
          sortOrder: 9000,
          groupName: G,
          department: 'kangmei',
        });
        made.push(d.categories.find((c) => c.name === name)!.id);
        // 店主 2026-12-14：一间房都没有的房型不出页签——甲、乙各建一间房，「空」一间都不建
        if (room) {
          const l = await call<SpaceLedger>(page, 'post', '/api/admin/spaces', {
            code: room,
            floorId,
            zoneId: null,
            businessType: type,
            capacity: 1,
            areaCentiM2: null,
            displayName: `${name}房`,
            nameEn: '',
            sellable: true,
            sourceLabel: '',
            note: '',
            verifyStatus: 'confirmed',
          });
          spaces.push(l.spaces.find((x) => x.code === room)!.id);
        }
      }

      // 后台：康美养生下面一个大类，两个细分房型
      await page.goto('/admin/rooms');
      const kangmei = page.getByTestId('room-category-section-kangmei');
      await expect(kangmei.getByTestId(`room-category-group-${G}`)).toBeVisible();
      await expect(kangmei.getByTestId(`room-category-${A}`)).toBeVisible();
      await expect(kangmei.getByTestId(`room-category-${B}`)).toBeVisible();
      // 规则另在「房间 → 规则」页签（首次打开才挂上）
      await expect(page.getByTestId('room-center-rules')).toHaveCount(0);

      // 康美养生：页签一个大类（不单列两个细分房型）；点开下面一行「全部大类」与两个细分房型；没有「其他」
      await page.goto('/crm/room-center');
      await expect(page.getByTestId('room-tabs').getByRole('tab', { name: /^全部/ })).toBeVisible();
      await expect(tabNamed(page, '其他')).toHaveCount(0);
      await expect(tabNamed(page, A)).toHaveCount(0);
      await tabNamed(page, G).click();
      // 一间房都没有的「空」不在下面那一行（店主 2026-12-14）
      await expect(page.getByTestId('room-subtabs').getByRole('button', { name: new RegExp(`^${E}\\s`) })).toHaveCount(0);
      const sub = page.getByTestId('room-subtabs');
      await expect(sub.getByRole('button', { name: new RegExp(`^全部${G}\\s`) })).toHaveAttribute('aria-pressed', 'true');
      await sub.getByRole('button', { name: new RegExp(`^${B}\\s`) }).click();
      await expect(sub.getByRole('button', { name: new RegExp(`^${B}\\s`) })).toHaveAttribute('aria-pressed', 'true');
      await expect(page).toHaveURL(new RegExp(`tab=c${made[1]}`));

      // 后台把乙改到休闲娱乐：大类照旧带着；康美养生只剩甲（只有一个房型的大类就是房型本身），乙到休闲娱乐的房间页
      await page.goto('/admin/rooms');
      // 2026-12-10 起房态房型是左树右详情：先在树上点这个房型，「修改」在右边
      await page.getByTestId(`room-category-${B}`).click();
      await page.getByTestId(`room-category-edit-${B}`).click();
      const dlg = page.getByTestId('room-category-dialog');
      await expect(dlg.getByTestId('room-category-group')).toHaveValue(G);
      await expect(dlg.getByTestId('room-category-dept-kangmei')).toHaveAttribute('aria-checked', 'true');
      // 店主 2026-12-15（FJ20）：板块只看房型上设的，没有「按业态分」
      await expect(dlg.getByTestId('room-category-dept-auto')).toHaveCount(0);
      await dlg.getByTestId('room-category-dept-leisure').click();
      await page.getByTestId('room-category-save').click();
      await expect(dlg).toHaveCount(0);
      await expect(page.getByTestId('room-category-section-leisure').getByTestId(`room-category-${B}`)).toBeVisible();
      const after = await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories');
      expect(after.categories.find((c) => c.name === B)).toMatchObject({ groupName: G, department: 'leisure' });

      await page.goto('/crm/room-center');
      await expect(tabNamed(page, A)).toBeVisible();
      await expect(tabNamed(page, G)).toHaveCount(0);
      await expect(tabNamed(page, B)).toHaveCount(0);
      await page.goto('/crm/leisure/rooms');
      await expect(tabNamed(page, B)).toBeVisible();

      // 店主 2026-12-14：没有房间的房型停用不要求选业态——业态全去掉、直接停用
      const empty = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((c) => c.name === E)!;
      await call(page, 'put', `/api/admin/room-categories/${empty.id}`, { name: E, source: empty.source, businessTypes: [], sortOrder: empty.sortOrder, active: false, version: empty.version });
    } finally {
      // 房间、房型不删，停用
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
      for (const id of made) {
        const c = d.categories.find((x) => x.id === id)!;
        if (c.active)
          await call(page, 'put', `/api/admin/room-categories/${id}`, { name: c.name, source: c.source, businessTypes: c.businessTypes, sortOrder: c.sortOrder, active: false, version: c.version });
      }
    }
  });
});

test.describe('房态房型树（店主 2026-12-10）', () => {
  test('树上搜到房间：改房号（旧房号留作别名）、按房号归房型再改回；台位里设上这种业态、树上多出来，再去掉', async ({ page }, info) => {
    test.skip(info.project.name !== '门店电脑', '会建空间、改台位的业态（做完停用、还原），只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const s = String(Date.now()).slice(-4);
    const [type, code, recoded, name] = [`E台${s}`, `E${s}`, `EX${s}`, `E2E台位${s}`];
    const rules = await call<UsageRules>(page, 'get', '/api/admin/usage-rules');
    const floorId = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).floors.find((f) => f.active)!.id;
    const made = await call<SpaceLedger>(page, 'post', '/api/admin/spaces', {
      code,
      floorId,
      zoneId: null,
      businessType: type,
      capacity: 4,
      areaCentiM2: null,
      displayName: name,
      nameEn: '',
      sellable: true,
      sourceLabel: '',
      note: '',
      verifyStatus: 'confirmed',
    });
    const spaceId = made.spaces.find((x) => x.code === code)!.id;
    try {
      await page.goto('/admin/rooms');
      const search = page.getByTestId('room-tree-search');
      const detail = page.getByTestId('room-tree-detail');
      // 编造的业态还没归到房型：搜房号，在「还没归到房型」下面
      await search.fill(code);
      await expect(page.getByTestId('room-tree-unplaced')).toBeVisible();
      await page.getByTestId(`room-tree-room-${code}`).click();
      await expect(detail).toContainText(name);

      // 改房号
      await detail.getByTestId('room-tree-recode').click();
      await page.getByTestId('room-tree-recode-code').fill(recoded);
      await page.getByTestId('room-tree-recode-save').click();
      await expect(page.getByTestId('room-tree-recode-code')).toHaveCount(0);
      await expect(detail.getByTestId('room-tree-space-code')).toHaveText(recoded);
      const after = (await call<SpaceLedger>(page, 'get', '/api/admin/spaces')).spaces.find((x) => x.id === spaceId)!;
      expect(after.code).toBe(recoded);
      expect(after.aliases).toEqual(expect.arrayContaining([expect.objectContaining({ alias: code, kind: 'legacy', active: true })]));

      // 按房号归到一个休闲的房型，再改回按业态归
      const party = (await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).categories.find((c) => c.active && c.source === 'party');
      if (party) {
        // 保存要等两样：归房型的请求回来、页面按它重新读空间台账（下一次保存带的版本号从那里来）。
        // 只等按钮变灰不够：请求途中按钮也是灰的，接着读接口会读到改之前的；台账还没读回来就再存一次，带的是旧版本号（409 SPACE_STALE）。
        // v8.4.78 起偶发两种症状（本机运维 2026-12-11 登记的 room-categories-e2e-assign-toBeDisabled-race）
        const saveAssign = async () => {
          const put = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes(`/api/admin/room-categories/spaces/${spaceId}/category`));
          const reread = page.waitForRequest((r) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/admin/spaces');
          await detail.getByTestId('room-tree-assign-save').click();
          const res = await put;
          expect(res.status(), await res.text()).toBe(200);
          await (await reread).response();
          await expect(detail.getByTestId('room-tree-assign-save')).toBeDisabled();
        };
        await search.fill(recoded);
        await detail.getByTestId('room-tree-assign').selectOption(String(party.id));
        await saveAssign();
        expect((await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).spaces.find((x) => x.spaceId === spaceId)).toMatchObject({ roomCategoryId: party.id });
        await detail.getByTestId('room-tree-assign').selectOption('');
        await saveAssign();
        expect((await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).spaces.find((x) => x.spaceId === spaceId)).toMatchObject({ roomCategoryId: null });
      }

      // 台位：设上这种业态，树上「台位」下面多出来；再去掉
      await search.fill('');
      await page.getByTestId('room-tree-tables').click();
      await detail.getByTestId(`room-tree-table-type-${type}`).click();
      await expect(detail.getByTestId(`room-tree-table-type-${type}`)).toHaveAttribute('aria-pressed', 'true');
      await detail.getByTestId('room-tree-tables-save').click();
      await expect(page.getByTestId(`room-tree-table-${type}`)).toBeVisible();
      expect((await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).tableTypes).toContain(type);
      await page.getByTestId(`room-tree-table-${type}`).click();
      await detail.getByTestId(`room-tree-table-remove-${type}`).click();
      await page.getByTestId('room-tree-table-remove-confirm').click();
      await expect(page.getByTestId(`room-tree-table-${type}`)).toHaveCount(0);
      expect((await call<RoomCategoriesAdmin>(page, 'get', '/api/admin/room-categories')).tableTypes).not.toContain(type);
    } finally {
      // 空间停用，开单即占用的规则（台位的业态在里面）还原
      const l = await call<SpaceLedger>(page, 'get', '/api/admin/spaces');
      const sp = l.spaces.find((x) => x.id === spaceId)!;
      await call(page, 'put', `/api/admin/spaces/${spaceId}`, {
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
      await call(page, 'put', '/api/admin/usage-rules', rules);
    }
  });
});
