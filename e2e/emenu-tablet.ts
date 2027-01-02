// 平板点餐的进门步骤（店主 2027-01-02 起免密，docs/EMENU_BUFFET_DRINKS.md 第 2 节）：平板打开就能用，不输密码——
// 选区域（只有一个能点的直接进）→ 选桌 → 填手牌和人数 → 马上进菜单；到「下单」才输点单密码。
// 拦在浏览器里的合成用例用 mockDesk 补上选桌页的几个接口（一份菜单、几张空桌），再用 enterViaDesk 走一遍；
// 选桌页本身（分区、清台、改人数……）的用例在 e2e/emenu-desk.spec.ts，接真门店系统的整条流程在 e2e/emenu-buffet-drinks.spec.ts。
import { expect, type BrowserContext, type Page } from '@playwright/test';
import type { TabletResume, TabletSeatCheck, TabletTable, TabletZones } from '../src/shared/emenu-menus';

/** 合成接口里服务员的点单密码 */
export const DESK_PIN = '246810';
const REVISION = 'a'.repeat(64);

const DESK_PATHS = /^\/api\/emenu\/(zones|tables|guest\/verify|staff-check|tables\/\d+\/(resume|clear|edit))$/;

export interface DeskMock {
  /** 选桌页核对过的手牌与桌（GET /api/emenu/guest/verify） */
  seats: { tag: string; tableId: number }[];
}

/**
 * 补上选桌页的合成接口：这一餐一份菜单（id 7）、空桌 tables（默认 A01，id 从 1 起）；在店的只有 guest 这张手牌（默认 A8060）。
 * 普通桌在「大厅」（id 1），buffet 里的桌在「自助区」（id 2，自助位置）；只有一种桌时平板直接进它的选桌页，两种都有先选区域。
 * 要在用例自己的 `**\/api/emenu/**` 拦截之后注册（后注册的先匹配），只接选桌页这几条，别的照旧落到用例自己的拦截
 */
export async function mockDesk(
  target: Page | BrowserContext,
  tables: string[] = ['A01'],
  { buffet = [], guest = { visitId: 1, tagCode: 'A8060' } }: { buffet?: string[]; guest?: { visitId: number; tagCode: string } } = {},
): Promise<DeskMock> {
  const seen: DeskMock = { seats: [] };
  const areaOf = (name: string) => (buffet.includes(name) ? { id: 2, name: '自助区', buffet: true } : { id: 1, name: '大厅', buffet: false });
  const list = tables.map(
    (name, i): TabletTable => ({
      id: i + 1,
      name,
      group: /^[a-z]/i.test(name) ? name[0]!.toUpperCase() : '其他',
      state: 'free',
      area: areaOf(name).name,
      buffet: areaOf(name).buffet,
      guests: null,
      tags: [],
      since: null,
      orders: 0,
    }),
  );
  const zones: TabletZones = {
    meal: { key: 'lunch', name: '午餐', until: 870 },
    zones: [1, 2].flatMap((id) => {
      const mine = tables.filter((t) => areaOf(t).id === id);
      return mine.length ? [{ ...areaOf(mine[0]!), tables: mine.length, menus: [{ id: 7, name: '大厅', nameEn: '' }] }] : [];
    }),
  };
  const digits = (s: string) => s.replace(/[^0-9]/g, '');
  await target.route(
    (url) => DESK_PATHS.test(url.pathname),
    (route, request) => {
      const url = new URL(request.url());
      const refuse = (status: number, code: string, message: string) => route.fulfill({ status, json: { error: { code, message } } });
      if (url.pathname === '/api/emenu/zones') return route.fulfill({ json: zones });
      if (url.pathname === '/api/emenu/tables') {
        const zone = zones.zones.find((z) => z.id === Number(url.searchParams.get('zone')));
        return zone
          ? route.fulfill({ json: { zone: { id: zone.id, name: zone.name, buffet: zone.buffet }, tables: list.filter((t) => t.area === zone.name) } })
          : refuse(404, 'NOT_FOUND', '这个区域不存在');
      }
      if (url.pathname === '/api/emenu/guest/verify') {
        const tag = (url.searchParams.get('tag') ?? '').toUpperCase();
        const table = list.find((t) => t.id === Number(url.searchParams.get('tableId')));
        seen.seats.push({ tag, tableId: Number(url.searchParams.get('tableId')) });
        if (!table) return refuse(404, 'NOT_FOUND', '这张桌不存在');
        if (tag !== guest.tagCode && tag !== digits(guest.tagCode)) return refuse(404, 'TAG_NOT_IN_STORE', `手牌 ${tag} 现在没有在店客人，请核对牌号`);
        const seat: TabletSeatCheck = {
          ...guest,
          tableId: table.id,
          tableName: table.name,
          buffet: table.buffet,
          open: false,
          guests: null,
          checkedAt: new Date().toISOString(),
          tableRevision: REVISION,
        };
        return route.fulfill({ json: seat });
      }
      const pin = (request.postDataJSON() as { pin?: string } | null)?.pin;
      if (pin !== DESK_PIN) return refuse(403, 'PIN_INVALID', '点单密码不正确');
      if (url.pathname === '/api/emenu/staff-check') return route.fulfill({ json: { ok: true, displayName: '服务员' } });
      const resume = /^\/api\/emenu\/tables\/(\d+)\/resume$/.exec(url.pathname);
      const table = resume && list.find((t) => t.id === Number(resume[1]));
      if (!table) return refuse(404, 'NOT_FOUND', '没有');
      const body: TabletResume = {
        tableName: table.name,
        buffet: table.buffet,
        guests: 2,
        tags: [{ visitId: guest.visitId, code: guest.tagCode }],
        checkedAt: new Date().toISOString(),
        tableRevision: REVISION,
      };
      return route.fulfill({ json: body });
    },
  );
  return seen;
}

/** 平板上了选桌页（选区域或选桌都算）：打开平板、下完单、返回、没人动以后都停在这里 */
export async function expectDesk(page: Page, view?: 'zones' | 'menus' | 'tables'): Promise<void> {
  const desk = page.getByTestId('emenu-desk');
  await expect(desk).toBeVisible();
  if (view) await expect(desk).toHaveAttribute('data-view', view);
}

/** 填手牌和人数（人数 1–8 点快捷键，更多的直接填），点「进菜单」 */
export async function fillSeat(page: Page, { tag = '8060', guests = '2' }: { tag?: string; guests?: string } = {}): Promise<void> {
  await expect(page.getByTestId('emenu-desk-seat')).toBeVisible();
  await page.getByTestId('emenu-desk-seat-tag').fill(tag);
  if (Number(guests) <= 8) await page.getByTestId(`emenu-desk-seat-guests-${guests}`).click();
  else await page.getByTestId('emenu-desk-seat-guests').fill(guests);
  await page.getByTestId('emenu-desk-seat-ok').click();
}

/** 从打开平板到菜单：（有几个区域时）选区域 → 点空桌 → 手牌、人数 → 进菜单。zone 是区域的名字，只有一个能点的区域不用给 */
export async function enterViaDesk(page: Page, { zone, table = 'A01', tag, guests }: { zone?: string; table?: string; tag?: string; guests?: string } = {}): Promise<void> {
  await expectDesk(page);
  if (zone && (await page.getByTestId('emenu-desk').getAttribute('data-view')) === 'zones') await page.getByTestId('emenu-desk').getByRole('button', { name: zone }).click();
  await page.getByTestId(`emenu-desk-table-${table}`).click();
  await fillSeat(page, { ...(tag ? { tag } : {}), ...(guests ? { guests } : {}) });
  await expect(page.getByTestId('emenu-header')).toBeVisible();
}

/** 工作台的预览（/emenu?studio=<码>）没有选桌页：直接是欢迎页，点一下进菜单（样例客人 A8060、桌 A01，不找真的客人） */
export async function enterPreview(page: Page): Promise<void> {
  await page.getByTestId('emenu-start').click();
  await expect(page.getByTestId('emenu-header')).toBeVisible();
}
