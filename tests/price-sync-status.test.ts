// 价目表与房间、台位的同步没做成（店主 2026-12-26，docs/PRICE_CATALOG.md 第 18 节）：主操作照样算成、留痕、亮提示、点「重新同步」补上；
// 商品库在保存时当场跟上，跟不上也不影响保存。以前这几处裸调：切换生效明明成了却回「本次未生效」，或者悄悄没同步。
// 让某一步写不进去：测试库里临时加触发器（按审计动作拦），用完删掉。全部是合成数据。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { PriceActivateResult, PriceCatalogEntry, PriceCatalogOverview, PriceCatalogSet, PriceImportPreview } from '../src/shared/price-catalog';
import type { PriceSyncRetryResult, PriceSyncStatus } from '../src/shared/price-sync';
import type { ProductLibrary } from '../src/shared/product-library';
import type { RoomCategoriesAdmin } from '../src/shared/room-center';
import type { UsageRules } from '../src/shared/usages';
import type { ItemRoomGroupsAdmin } from '../src/shared/item-room-groups';
import type { Catalog } from '../src/shared/types';
import { coversSync, runCatalogSync, supersededBy } from '../src/server/modules/price-sync-status';
import { createStaff } from '../src/server/modules/staff';
import { api, login, ok, PASSWORD, setup, type TestContext } from './helpers';
import { priceSheet, priceWorkbook, type Row } from './price-workbook';

const URL = '/api/admin/price-catalog';
let ctx: TestContext;
let boss: string;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'boss', displayName: '合成店总', role: 'store_manager', password: PASSWORD, mustChangePassword: false });
  boss = await login(ctx.app, 'boss');
});
afterAll(async () => ctx?.close());

const HEAD: Row = ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'];
/** 一份价目表：电竞台的价 + 三个按摩项目 */
const book = (play: { price: string; extra: string }, massagePrice = 380) =>
  priceWorkbook({
    娱乐价格: priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['大厅电竞', 2, play.price, `加钟/${play.extra}`]]),
    按摩及助浴价格: priceSheet('按摩及助浴价格', [
      HEAD,
      ['SPA', 1, '合成精油一', 'SPA房间', '60min', massagePrice, '', '', '', '', '', '', 'SPA房间'],
      ['SPA', 2, '合成精油二', 'SPA房间', '70min', 680, 780, '', '', '', '', '', 'SPA房间'],
      ['足疗', 3, '合成足疗一', '足浴房间', '60min', 300, '', '', '', '', '', '', '足浴房间'],
    ]),
  });

async function draftOf(xlsxBase64: string, title: string): Promise<number> {
  const file = { fileName: `${title}.xlsx`, xlsxBase64 };
  const p = await ok<PriceImportPreview & { digest: string }>(api(ctx.app, ctx.owner, 'POST', `${URL}/import/preview`, file));
  expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
  const assignments = Object.fromEntries((p.roomSync?.items ?? []).map((i) => [i.entryKey, i.suggestedGroup]));
  const made = await ok<PriceCatalogSet>(
    api(ctx.app, ctx.owner, 'POST', `${URL}/import`, { ...file, title, previewDigest: p.digest, opKey: randomUUID(), roomGroupAssignments: assignments, roomSyncConfirmed: true }),
    201,
  );
  return made.id;
}
const activate = (draftId: number, cookie = ctx.owner) => api<PriceActivateResult>(ctx.app, cookie, 'POST', `${URL}/activate`, { draftId, opKey: randomUUID(), countReason: '用例：合成的小表' });
const overview = async () => ok<PriceCatalogOverview>(api(ctx.app, ctx.owner, 'GET', URL));
const status = async (cookie = ctx.owner) => (await ok<PriceSyncStatus>(api(ctx.app, cookie, 'GET', `${URL}/sync-status`))).failures;
const retry = (ids: string[], cookie = ctx.owner) => ok<PriceSyncRetryResult>(api(ctx.app, cookie, 'POST', `${URL}/sync-status/retry`, { ids }));
const pricing = async () => (await ok<UsageRules>(api(ctx.app, ctx.owner, 'GET', '/api/admin/usage-rules'))).pricing['大厅电竞'];
const audited = async (action: string) => (await ctx.sql<{ detail: { label: string; kind: string } }[]>`SELECT detail FROM audit_logs WHERE action = ${action} ORDER BY id`).map((r) => r.detail);
const entries = async () => (await ok<PriceCatalogSet>(api(ctx.app, ctx.owner, 'GET', `${URL}/sets/${(await overview()).active!.id}`))).entries;
const entry = async (name: string) => (await entries()).find((e) => e.name === name)!;
const groupOf = async (name: string) => {
  const g = await ok<ItemRoomGroupsAdmin>(api(ctx.app, ctx.owner, 'GET', '/api/admin/item-room-groups'));
  const i = g.items.find((x) => x.name === name)!;
  return g.groups.find((x) => x.id === i.groupId)?.name ?? null;
};
const save = (e: PriceCatalogEntry, change: Partial<PriceCatalogEntry>, cookie = ctx.owner) =>
  api(ctx.app, cookie, 'POST', `${URL}/entries/${e.id}`, { ...e, ...change, opKey: randomUUID(), reason: '用例改价' });

/** 这几样审计写不进去：各同步都在自己的事务里记审计，一拦整个同步就回滚 */
async function failing<T>(where: string, fn: () => Promise<T>): Promise<T> {
  await ctx.sql.unsafe(`
    CREATE OR REPLACE FUNCTION test_fail_sync() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF ${where} THEN RAISE EXCEPTION 'sync down'; END IF; RETURN NEW; END $$`);
  await ctx.sql.unsafe(`CREATE TRIGGER test_fail_sync BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_fail_sync()`);
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    return await fn();
  } finally {
    quiet.mockRestore();
    await ctx.sql.unsafe(`DROP TRIGGER IF EXISTS test_fail_sync ON audit_logs`);
    await ctx.sql.unsafe(`DROP FUNCTION IF EXISTS test_fail_sync()`);
  }
}
const LEISURE = `NEW.action = 'leisure_setup'`;
const ROOMS = `NEW.detail->>'action' = 'room_sync'`;

describe('同步没做成：主操作算成、留痕、能重做', () => {
  it('切换生效时两样都没同步成：价目表照样生效，亮两条提示；重新同步以后补上、提示消失、审计里有始有终', async () => {
    await ok(activate(await draftOf(book({ price: '39/2h', extra: '19.9' }), '合成一版')));
    const rooms = await ok<RoomCategoriesAdmin>(api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories'));
    expect(rooms.categories.length).toBeGreaterThan(0);
    const plan = await ok<{ floors: { id: number }[] }>(api(ctx.app, ctx.owner, 'GET', '/api/admin/leisure/plan'));
    await ok(api(ctx.app, ctx.owner, 'POST', '/api/admin/leisure/setup', { floorId: plan.floors[0]!.id, types: [{ name: '大厅电竞', prefix: 'DJ' }] }));
    expect(await pricing()).toMatchObject({ minMinutes: 120, extraPrice: 1990 });
    expect(await status()).toEqual([]);

    const draft = await draftOf(book({ price: '59/3h', extra: '29' }), '合成二版');
    const act = await failing(`${LEISURE} OR ${ROOMS}`, () => activate(draft));
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    expect(act.body.active?.title).toBe('合成二版');
    expect(act.body.leisure?.skippedAll).toContain('重新同步');
    expect(act.body.roomSync?.skippedAll).toContain('重新同步');
    // 台位还按旧的起步时长、加钟收：提示说的就是这件事
    expect(await pricing()).toMatchObject({ minMinutes: 120, extraPrice: 1990 });
    const list = await status();
    expect(list.map((f) => f.kind).sort()).toEqual(['leisure', 'rooms']);
    expect(list.every((f) => f.source.includes('合成二版') && f.staffName === '测试店主' && f.reason !== '')).toBe(true);
    expect((await audited('price_sync_failed')).map((d) => d.kind).sort()).toEqual(['leisure', 'rooms']);

    const r = await retry(list.map((f) => f.id));
    expect(r).toMatchObject({ failures: [], done: 2, skipped: [] });
    expect(await pricing()).toMatchObject({ minMinutes: 180, extraPrice: 2900 });
    expect(await status()).toEqual([]);
    expect((await audited('price_sync_retried')).map((d) => d.kind).sort()).toEqual(['leisure', 'rooms']);
  });

  it('整体回滚：台位计费跟着回到上一版；没跟上的也亮提示', async () => {
    const back = await ok<PriceActivateResult>(api(ctx.app, ctx.owner, 'POST', `${URL}/rollback`, { activeId: (await overview()).active!.id, opKey: randomUUID(), reason: '用例：退回上一版' }));
    expect(back.active?.title).toBe('合成一版');
    expect(await pricing()).toMatchObject({ minMinutes: 120, extraPrice: 1990 });

    const draft = await draftOf(book({ price: '69/3h', extra: '35' }), '合成三版');
    await ok(activate(draft));
    expect(await pricing()).toMatchObject({ minMinutes: 180, extraPrice: 3500 });
    const again = await failing(LEISURE, async () =>
      api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', `${URL}/rollback`, { activeId: (await overview()).active!.id, opKey: randomUUID(), reason: '用例：再退回' }),
    );
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(await status()).toEqual([expect.objectContaining({ kind: 'leisure' })]);
    // 换到别的一次切换、同样整份对过台位：旧的那条跟着清掉，不用再点
    await ok(activate(await draftOf(book({ price: '49/2h', extra: '25' }), '合成四版')));
    expect(await pricing()).toMatchObject({ minMinutes: 120, extraPrice: 2500 });
    expect(await status()).toEqual([]);
  });

  it('改一条娱乐价：台位的加钟、起步时长当场跟上；没跟上的，价钱照样改了、只亮提示', async () => {
    const e = await entry('大厅电竞');
    const first = await save(e, { extraPriceCents: 3100 });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const now = await entry('大厅电竞');
    expect((await pricing())!.extraPrice).toBe(3100);

    const res = await failing(LEISURE, () => save(now, { extraPriceCents: 3300 }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await pricing())!.extraPrice).toBe(3100);
    const [f] = await status();
    expect(f).toMatchObject({ kind: 'leisure', source: '改「大厅电竞」' });

    // 店总有「管理价目」没有「系统设置」：看得到、点了告诉要谁来；店主点了就补上
    expect(await status(boss)).toHaveLength(1);
    const mine = await retry([f!.id], boss);
    expect(mine.done).toBe(0);
    expect(mine.skipped.join()).toContain('系统设置');
    expect(mine.failures).toHaveLength(1);
    expect(await retry([f!.id])).toMatchObject({ failures: [], done: 1 });
    expect((await pricing())!.extraPrice).toBe(3300);
  });

  it('店总自己改了娱乐价：台位没权限跟着改，照样亮提示；没有要改的不亮', async () => {
    const e = await entry('大厅电竞');
    expect((await save(e, { extraPriceCents: 3600 }, boss)).status).toBe(200);
    const list = await status();
    expect(list).toHaveLength(1);
    expect(list[0]!.reason).toContain('系统设置');
    await retry(list.map((f) => f.id));
    expect((await pricing())!.extraPrice).toBe(3600);
    // 只改说明、价钱没动：没有要跟的，不亮
    const now = await entry('大厅电竞');
    expect((await save(now, { note: '只改备注' }, boss)).status).toBe(200);
    expect(await status()).toEqual([]);
  });

  it('「项目与房间」存了、没写回价目表：面板的设置在，重新同步只补价目表，不把面板盖回去', async () => {
    const rooms = await ok<RoomCategoriesAdmin>(api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories'));
    const foot = rooms.categories.find((c) => c.businessTypes.includes('足浴'))!;
    const spa = await groupOf('合成精油一');
    const footGroup = await groupOf('合成足疗一');
    expect(spa).not.toBeNull();
    const allowed = [...new Set([...(rooms.itemCategories[String(foot.id)] ?? []), spa!, footGroup!])];
    const before = (await entry('合成精油一')).massageRoomTypes ?? [];
    expect(before).not.toContain('足浴');
    const saved = await failing(`NEW.detail->>'action' = 'matrix_sync_back'`, () =>
      api<RoomCategoriesAdmin>(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types: [{ categoryId: foot.id, categories: allowed, preferred: [] }] }),
    );
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.itemCategories[String(foot.id)]).toContain(spa);
    expect((await entry('合成精油一')).massageRoomTypes ?? []).toEqual(before);
    const list = await status();
    expect(list.map((f) => f.kind)).toEqual(['massage_types']);

    expect(await retry(list.map((f) => f.id))).toMatchObject({ failures: [], done: 1 });
    expect((await entry('合成精油一')).massageRoomTypes).not.toEqual(before);
    const after = await ok<RoomCategoriesAdmin>(api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories'));
    expect(after.itemCategories[String(foot.id)]).toContain(spa);
  });

  it('面板没写回价目表时，整份同步又没做成（切换原样重提）：两条都留着，重新同步先写回、再重设，面板不被盖；换了一份的才照新的那份来', async () => {
    const rooms = () => ok<RoomCategoriesAdmin>(api(ctx.app, ctx.owner, 'GET', '/api/admin/room-categories'));
    const foot = (await rooms()).categories.find((c) => c.businessTypes.includes('足浴'))!;
    const canDo = async () => (await rooms()).itemCategories[String(foot.id)] ?? [];
    const types = async () => (await entry('合成精油一')).massageRoomTypes ?? [];
    const BACK = `NEW.detail->>'action' = 'matrix_sync_back'`;
    const savePanel = (categories: string[]) => failing(BACK, () => api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types: [{ categoryId: foot.id, categories, preferred: [] }] }));
    const kinds = async () => (await status()).map((f) => f.kind).sort();

    // 上一条用例让足浴房能做这一类了，先改回不能做
    const spa = (await groupOf('合成精油一'))!;
    await ok(api(ctx.app, ctx.owner, 'PUT', '/api/admin/room-item-matrix', { types: [{ categoryId: foot.id, categories: (await canDo()).filter((g) => g !== spa), preferred: [] }] }));
    expect(await status()).toEqual([]);
    // 切换生效时排房没同步成；接着面板上改了、也没写回价目表；再把那次切换原样提交一遍，还是没同步成
    const body = { draftId: await draftOf(book({ price: '49/2h', extra: '25' }), '合成五版'), opKey: randomUUID(), countReason: '用例：合成的小表' };
    const first = await failing(ROOMS, () => api<PriceActivateResult>(ctx.app, ctx.owner, 'POST', `${URL}/activate`, body));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await kinds()).toEqual(['rooms']);
    const before = await types();
    expect(before).not.toContain('足浴');
    await savePanel([...new Set([...(await canDo()), spa])]);
    expect(await kinds()).toEqual(['massage_types', 'rooms']);
    expect((await failing(ROOMS, () => api(ctx.app, ctx.owner, 'POST', `${URL}/activate`, body))).status).toBe(200);
    expect(await kinds()).toEqual(['massage_types', 'rooms']);
    expect(await retry((await status()).map((f) => f.id))).toMatchObject({ failures: [], done: 2 });
    expect(await canDo()).toContain(spa);
    expect(await types()).not.toEqual(before);

    // 面板又改了没写回，这时换了一份价目表、排房没同步成：面板该照新的那份来，旧面板不再写进新表
    await savePanel((await canDo()).filter((g) => g !== spa));
    expect(await kinds()).toEqual(['massage_types']);
    const next = await draftOf(book({ price: '49/2h', extra: '25' }), '合成六版');
    await failing(ROOMS, () => activate(next));
    expect(await kinds()).toEqual(['rooms']);

    // 晚到的旧切换重提：那份已经不生效了，什么都没做，不能把还没写回的面板改动清掉
    await retry((await status()).map((f) => f.id));
    expect(await status()).toEqual([]);
    const late = { draftId: await draftOf(book({ price: '49/2h', extra: '25' }), '合成七版'), opKey: randomUUID(), countReason: '用例：合成的小表' };
    await failing(ROOMS, () => api(ctx.app, ctx.owner, 'POST', `${URL}/activate`, late));
    await ok(activate(await draftOf(book({ price: '49/2h', extra: '25' }), '合成八版')));
    expect(await status()).toEqual([]);
    const now = await canDo();
    await savePanel(now.includes(spa) ? now.filter((g) => g !== spa) : [...now, spa]);
    expect(await kinds()).toEqual(['massage_types']);
    expect((await api(ctx.app, ctx.owner, 'POST', `${URL}/activate`, late)).status).toBe(200);
    expect(await kinds()).toEqual(['massage_types']);
    await retry((await status()).map((f) => f.id));
    expect(await status()).toEqual([]);
  });

  it('没有管价目或系统设置权限的看不到、点不了', async () => {
    expect((await api(ctx.app, ctx.clerk, 'GET', `${URL}/sync-status`)).status).toBe(403);
    expect((await api(ctx.app, ctx.clerk, 'POST', `${URL}/sync-status/retry`, { ids: ['x'] })).status).toBe(403);
  });
});

describe('哪次做成能清掉哪条旧记录', () => {
  const rooms = (setId: number, onlyEntryKeys: string[] | null) => ({ kind: 'rooms' as const, setId, onlyEntryKeys });
  const massage = (touchedGroups: string[], itemIds: number[] = []) => ({ kind: 'massage_types' as const, touchedGroups, newlyConfiguredCategoryIds: [], itemIds, itemRooms: [] });
  it('范围盖得住才算：一部分清不掉整份，别的价目表清不掉这一份，反过来的方向清不掉', () => {
    expect(coversSync({ kind: 'leisure', types: ['台球'] }, { kind: 'leisure', types: null })).toBe(true);
    expect(coversSync({ kind: 'leisure', types: null }, { kind: 'leisure', types: ['台球'] })).toBe(false);
    expect(coversSync({ kind: 'leisure', types: ['台球'] }, { kind: 'leisure', types: ['电竞'] })).toBe(false);
    expect(coversSync(rooms(1, ['a']), rooms(1, null))).toBe(true);
    expect(coversSync(rooms(1, null), rooms(1, ['a']))).toBe(false);
    expect(coversSync(rooms(1, ['a']), rooms(2, null))).toBe(false);
    // 整份按价目表重设过面板：没写回去的面板改动已经被它盖过，不用再补；只重设几条的不算
    expect(coversSync(massage(['SPA']), rooms(1, null))).toBe(true);
    expect(coversSync(massage(['SPA']), rooms(1, ['a']))).toBe(false);
    expect(coversSync(rooms(1, null), massage(['SPA']))).toBe(false);
    expect(coversSync(massage(['SPA'], [1]), massage(['SPA', '足疗'], [1, 2]))).toBe(true);
    expect(coversSync(massage(['SPA'], [3]), massage(['SPA'], [1]))).toBe(false);
  });

  it('又没做成的时候，只顶掉同一个方向的旧记录；面板没写回的，换了一份价目表才顶掉', () => {
    const panel = { ...massage(['SPA']), setId: 1 };
    expect(supersededBy(panel, rooms(1, null))).toBe(false);
    expect(supersededBy(panel, rooms(2, null))).toBe(true);
    expect(supersededBy(panel, rooms(2, ['a']))).toBe(false);
    expect(supersededBy(massage(['SPA']), rooms(2, null))).toBe(false);
    expect(supersededBy(rooms(1, ['a']), rooms(1, null))).toBe(true);
    expect(supersededBy(rooms(1, null), panel)).toBe(false);
  });

  it('同一份价目表排房接连没做成：先前抄下的人工确认分类留着，不因为草稿方案被换掉就丢了', async () => {
    const setId = (await overview()).active!.id;
    const op = { actor: { id: (await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM staff WHERE username = 'boss'`)[0]!.id } as never, ip: '127.0.0.1' };
    const fail = async (redo: Parameters<typeof runCatalogSync>[2]['redo']) => {
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await runCatalogSync({ sql: ctx.sql }, op, { source: '用例', redo }, () => Promise.reject(new Error('坏了')));
      quiet.mockRestore();
    };
    await fail({ ...rooms(setId, null), assignments: { k: 'SPA' } });
    await fail(rooms(setId, null));
    const [row] = await ctx.sql<{ value: { redo: { assignments?: Record<string, string> } }[] }[]>`SELECT value FROM settings WHERE key LIKE 'price_sync_failures_%'`;
    expect(row!.value).toHaveLength(1);
    expect(row!.value[0]!.redo.assignments).toEqual({ k: 'SPA' });
    await ctx.sql`DELETE FROM settings WHERE key LIKE 'price_sync_failures_%'`;
  });

  it('先开始、后做完的那次成功，清不掉它开始以后才记下的新失败', async () => {
    const actor = { id: (await ctx.sql<{ id: number }[]>`SELECT id::int AS id FROM staff WHERE username = 'boss'`)[0]!.id } as never;
    const op = { actor, ip: '127.0.0.1' };
    const job = { source: '用例', redo: { kind: 'leisure' as const, types: null } };
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    let started!: () => void;
    const running = new Promise<void>((done) => (started = done));
    const slow = runCatalogSync({ sql: ctx.sql }, op, job, async () => {
      started();
      await held;
    });
    await running;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runCatalogSync({ sql: ctx.sql }, op, job, () => Promise.reject(new Error('坏了')));
    quiet.mockRestore();
    release();
    expect((await slow).ok).toBe(true);
    expect(await status()).toHaveLength(1);
    // 之后再做成一次才清
    await new Promise((done) => setTimeout(done, 5));
    expect((await runCatalogSync({ sql: ctx.sql }, op, job, async () => undefined)).ok).toBe(true);
    expect(await status()).toEqual([]);
  });
});

describe('商品库当场跟上', () => {
  const library = () => ok<ProductLibrary>(api(ctx.app, ctx.owner, 'GET', '/api/admin/product-library'));
  const item = (name: string) => api<Catalog>(ctx.app, ctx.owner, 'POST', '/api/items', { name, category: '商品', price: 1200, note: '', active: true, sortOrder: 0 });

  it('新建消费项目、票种、价目表的一项：不等每分钟那次，回包回来商品库里就有、有编码；改名也跟着', async () => {
    const made = await item('合成泳镜');
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body.items.find((i) => i.name === '合成泳镜')!.skuCode).toMatch(/^[A-Z]{2}\d{4,}$/);
    const t = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/ticket-types', { name: '合成早鸟票', price12h: 9900, price24h: 12900 });
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect((await library()).products.find((p) => p.name === '合成早鸟票')?.skuCode).toBeTruthy();
    const e = await entry('合成精油二');
    expect((await save(e, { name: '合成精油二改' })).status).toBe(200);
    expect((await library()).products.some((p) => p.name === '合成精油二改')).toBe(true);
  });

  it('同时保存几样：一样都不漏（后到的搭还没开始的那一次）', async () => {
    const names = Array.from({ length: 6 }, (_, i) => `合成并发${i}`);
    const all = await Promise.all(names.map(item));
    expect(all.every((r) => r.status === 200)).toBe(true);
    const lib = await library();
    expect(names.filter((n) => !lib.products.find((p) => p.name === n)?.skuCode)).toEqual([]);
  });

  it('商品库写不进去：保存照样成、留一条审计（十分钟内同一个毛病不重复记），好了以后下一次一起补上', async () => {
    await ctx.sql.unsafe(`CREATE OR REPLACE FUNCTION test_fail_sku() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'sku down'; END $$`);
    await ctx.sql.unsafe(`CREATE TRIGGER test_fail_sku BEFORE INSERT ON product_skus FOR EACH ROW EXECUTE FUNCTION test_fail_sku()`);
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const name of ['合成浴帽', '合成梳子']) {
        const r = await item(name);
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        expect(r.body.items.find((i) => i.name === name)!.skuCode).toBeNull();
      }
      const failed = (await audited('product_library')).filter((d) => (d as { action?: string }).action === 'sync_failed');
      expect(failed).toHaveLength(1);
      expect(failed[0]!.label).toContain('新建消费项目');
    } finally {
      quiet.mockRestore();
      await ctx.sql.unsafe(`DROP TRIGGER IF EXISTS test_fail_sku ON product_skus`);
      await ctx.sql.unsafe(`DROP FUNCTION IF EXISTS test_fail_sku()`);
    }
    await item('合成拖鞋');
    const lib = await library();
    expect(['合成浴帽', '合成梳子', '合成拖鞋'].filter((n) => !lib.products.find((p) => p.name === n)?.skuCode)).toEqual([]);
  });
});
