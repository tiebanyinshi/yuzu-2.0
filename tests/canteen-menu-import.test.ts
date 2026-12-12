// 柚子饭堂后台「导入一周菜单」（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节；接口 /api/erp/canteen/menus/import[/preview]，
// 规则在 src/server/modules/canteen/menu-import.ts）：权限、先预览不写库、导入（新建、换成表里的、不用动、超出日子不导）、
// 原样重提回「没有要改的」、两次同时导入只写一次、预览以后菜单被改过拒绝、同名的菜留着编号与标签（赞不丢）、
// 手机上开着旧版本的保存被挡、手机上再保存记回饭卡、存成草稿、老版本 .xls、审计。

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businessDateOf } from '../src/shared/business-date';
import type { CanteenMenu, MenuImportPreview, MenuImportResult } from '../src/shared/canteen';
import { AppError } from '../src/server/lib/errors';
import { likeDish, listMenus, saveMenu, type CanteenSessionEmployee } from '../src/server/modules/canteen';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let tz: string;
let monday: string;
let cook: CanteenSessionEmployee;

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const admin = <T = any>(url: string, payload: unknown) => api<T>(ctx.app, ctx.owner, 'POST', url, payload);

/** 表里已经换过的格子（前面的用例导进去了，后面的用例接着用） */
const sheet: Record<string, string> = {};
/** 一周的菜单表（CSV）：一行星期、午餐晚餐各两行；change 再换掉某几格（不记进 sheet） */
function weekCsv(change: Record<string, string> = {}, note = '备注：如当天食材到货有变化，则菜单会做灵活调整；') {
  const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const cells = { ...sheet, ...change };
  const cell = (meal: string, row: number, d: number) => cells[`${meal}${row}-${d}`] ?? `${meal}${row}号菜${d}`;
  const rows = [
    ['', '', ...days],
    ['午餐', '大荤', ...days.map((_, d) => cell('午', 1, d))],
    ['', '青菜', ...days.map((_, d) => cell('午', 2, d))],
    ['晚餐', '大荤', ...days.map((_, d) => cell('晚', 1, d))],
    ['', '汤', ...days.map((_, d) => cell('晚', 2, d))],
    [note],
  ];
  return rows.map((r) => r.join(',')).join('\n');
}
const file = (csv = weekCsv(), extra: Record<string, unknown> = {}) => ({ fileName: '员工餐菜单.csv', csv, firstDate: monday, publish: true, ...extra });

async function preview(body: Record<string, unknown>): Promise<MenuImportPreview> {
  const r = await admin<MenuImportPreview>('/api/erp/canteen/menus/import/preview', body);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}
async function importWeek(body: Record<string, unknown>): Promise<MenuImportResult> {
  const p = await preview(body);
  const r = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...body, planHash: p.planHash });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}
const menus = () => listMenus(ctx.sql, monday, addDays(monday, 6), { drafts: true });
const menuOf = async (date: string, meal: string) => (await menus()).find((m) => m.date === date && m.meal === meal)!;

/** 手机上「厨房」保存一份菜单（员工小程序照调的 saveMenu） */
async function phoneSave(m: CanteenMenu, change: (d: CanteenMenu['dishes']) => CanteenMenu['dishes'], version = m.version) {
  try {
    return await saveMenu(ctx.sql, cook, m.date, m.meal, { clientKey: randomUUID(), version, dishes: change(m.dishes), note: m.note, published: m.published }, tz);
  } catch (e) {
    if (e instanceof AppError) return { error: e.code };
    throw e;
  }
}

beforeAll(async () => {
  ctx = await setup();
  tz = ctx.config.timezone;
  const today = businessDateOf(new Date(), tz, 0);
  const wd = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  monday = addDays(today, 7 - wd);
  expect((await api(ctx.app, ctx.owner, 'PUT', '/api/erp/modules', { modules: { canteen: true } })).status).toBe(200);
  const made = await admin('/api/erp/canteen/employees', { empNo: 'CK1', name: '王师傅', departmentId: null });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const [e] = await ctx.sql<CanteenSessionEmployee[]>`SELECT id, emp_no, name, role, avatar, department_id, code_epoch FROM canteen_employees WHERE id = ${made.body.employee.id}`;
  cook = { ...e!, id: Number(e!.id), departmentId: null, codeEpoch: Number(e!.codeEpoch) };
});

afterAll(async () => {
  await ctx?.close();
});

describe('导入一周菜单', () => {
  it('没有「管理员工食堂」权限的不能预览、不能导入', async () => {
    for (const url of ['/api/erp/canteen/menus/import/preview', '/api/erp/canteen/menus/import']) {
      const r = await api(ctx.app, ctx.clerk, 'POST', url, file());
      expect(r.status).toBe(403);
    }
  });

  it('预览不写库；导入新建 14 份、直接发布，经办人是后台账号，按菜名带出表情', async () => {
    const p = await preview(file());
    expect([p.firstDate, p.dateSource, p.days.length, p.meals]).toEqual([monday, 'input', 7, ['lunch', 'dinner']]);
    expect(p.counts).toEqual({ create: 14, update: 0, same: 0, skip: 0 });
    expect(p.note).toBe('如当天食材到货有变化，则菜单会做灵活调整');
    expect(p.items[0]).toMatchObject({
      date: monday,
      meal: 'lunch',
      status: 'create',
      before: null,
      dishes: [
        { name: '午1号菜0', category: '大荤' },
        { name: '午2号菜0', category: '青菜' },
      ],
    });
    expect(await menus()).toEqual([]);

    const r = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...file(), planHash: p.planHash });
    expect(r.body).toEqual({ firstDate: monday, counts: { create: 14, update: 0, same: 0, skip: 0 }, nothingToDo: false });
    const all = await menus();
    expect(all).toHaveLength(14);
    const [owner] = await ctx.sql<{ displayName: string }[]>`SELECT display_name FROM staff WHERE id = ${ctx.ownerId}`;
    expect(all.every((m) => m.published && m.version === 1 && m.note === '如当天食材到货有变化，则菜单会做灵活调整' && m.updatedByName === owner!.displayName)).toBe(true);
    const rows = await ctx.sql<{ updatedBy: number | null; updatedByStaff: number; publishedAt: Date | null }[]>`SELECT updated_by, updated_by_staff, published_at FROM canteen_menus`;
    expect(rows.every((x) => x.updatedBy === null && Number(x.updatedByStaff) === ctx.ownerId && x.publishedAt !== null)).toBe(true);
    const sunDinner = all.find((m) => m.date === addDays(monday, 6) && m.meal === 'dinner')!;
    expect(sunDinner.dishes.map((d) => d.name)).toEqual(['晚1号菜6', '晚2号菜6']);
    expect(sunDinner.dishes.every((d) => /^[a-z0-9]{8}$/.test(d.id) && d.emoji !== '' && d.tags.length === 0)).toBe(true);

    const [audit] = await ctx.sql<{ detail: Record<string, unknown> }[]>`SELECT detail FROM audit_logs WHERE action = 'canteen_menu_import' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ fileName: '员工餐菜单.csv', firstDate: monday, publish: true, updated: [], skipped: [] });
    expect((audit!.detail.created as string[]).length).toBe(14);
  });

  it('原样重提：都已经是表里的样子，回「没有要改的」，不再写；再预览都是「不用动」', async () => {
    const before = await menus();
    const p = await preview(file());
    expect(p.counts).toEqual({ create: 0, update: 0, same: 14, skip: 0 });
    const again = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...file(), planHash: '0'.repeat(64) });
    expect(again.body).toEqual({ firstDate: monday, counts: { create: 0, update: 0, same: 14, skip: 0 }, nothingToDo: true });
    expect((await menus()).map((m) => m.version)).toEqual(before.map((m) => m.version));
  });

  it('换了几道菜再导：同名的留编号、表情、标签与赞；换掉的菜的赞在预览上写明；手机上开着旧版本的保存被挡', async () => {
    const lunch = await menuOf(monday, 'lunch');
    // 手机上给第一道加「辣」、改表情，员工给两道都点赞
    const saved = (await phoneSave(lunch, (ds) => ds.map((d, i) => (i === 0 ? { ...d, emoji: '🔥', tags: ['spicy'] } : d)))) as CanteenMenu;
    expect(saved.version).toBe(2);
    for (const d of saved.dishes) await likeDish(ctx.sql, cook, { menuId: saved.id, dishId: d.id, liked: true });
    const [afterPhone] = await ctx.sql<{ updatedBy: number; updatedByStaff: number | null }[]>`SELECT updated_by, updated_by_staff FROM canteen_menus WHERE id = ${saved.id}`;
    expect([Number(afterPhone!.updatedBy), afterPhone!.updatedByStaff]).toEqual([cook.id, null]);

    // 表里周一午餐的第二道换成新菜，周二晚餐的汤也换了
    Object.assign(sheet, { '午2-0': '清炒菜心', '晚2-1': '番茄蛋汤' });
    const csv = weekCsv();
    const p = await preview(file(csv));
    expect(p.counts).toEqual({ create: 0, update: 2, same: 12, skip: 0 });
    const item = p.items.find((i) => i.date === monday && i.meal === 'lunch')!;
    expect(item).toMatchObject({ status: 'update', before: { dishes: ['午1号菜0', '午2号菜0'], published: true, updatedByName: '王师傅', lostLikes: 1 } });

    const r = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...file(csv), planHash: p.planHash });
    expect(r.body.counts.update).toBe(2);
    const now = await menuOf(monday, 'lunch');
    expect(now.version).toBe(3);
    expect(now.dishes[0]).toEqual(saved.dishes[0]);
    expect(now.dishes[0]).toMatchObject({ emoji: '🔥', tags: ['spicy'] });
    expect(now.dishes[1]!.name).toBe('清炒菜心');
    expect(now.dishes[1]!.id).not.toBe(saved.dishes[1]!.id);
    // 留下的那道菜的赞还在，换掉的那道的赞不算到新菜上
    expect(now.likes).toEqual({ [saved.dishes[0]!.id]: 1 });

    // 手机上还开着第 2 版的：保存被挡（菜单刚被别人改过）；拿到最新的再存，记回饭卡
    expect(await phoneSave(saved, (ds) => ds)).toEqual({ error: 'MENU_CHANGED' });
    const again = (await phoneSave(now, (ds) => ds.map((d) => ({ ...d, tags: [] })))) as CanteenMenu;
    expect([again.version, again.updatedByName]).toEqual([4, '王师傅']);
    const [row] = await ctx.sql<{ updatedBy: number; updatedByStaff: number | null }[]>`SELECT updated_by, updated_by_staff FROM canteen_menus WHERE id = ${now.id}`;
    expect([Number(row!.updatedBy), row!.updatedByStaff]).toEqual([cook.id, null]);
  });

  it('预览以后菜单被改过：导入拒绝（IMPORT_CHANGED），一份都不写', async () => {
    Object.assign(sheet, { '午1-2': '糖醋排骨', '晚1-3': '水煮鱼' });
    const csv = weekCsv();
    const p = await preview(file(csv));
    expect(p.counts.update).toBe(2);
    // 预览以后，厨房在手机上把周三午餐删成一道
    const wed = await menuOf(addDays(monday, 2), 'lunch');
    expect(((await phoneSave(wed, (ds) => ds.slice(0, 1))) as CanteenMenu).dishes).toHaveLength(1);
    const r = await admin('/api/erp/canteen/menus/import', { ...file(csv), planHash: p.planHash });
    expect([r.status, r.body.error.code]).toEqual([409, 'IMPORT_CHANGED']);
    expect((await menuOf(addDays(monday, 3), 'dinner')).dishes[0]!.name).toBe('晚1号菜3');
    expect((await menuOf(addDays(monday, 2), 'lunch')).dishes.map((d) => d.name)).toEqual(['午1号菜2']);
    // 重新预览：周三午餐的「原来」是手机上刚存的那一道；换了发布方式也算预览以后变了
    const p2 = await preview(file(csv));
    expect(p2.counts.update).toBe(2);
    expect(p2.items.find((i) => i.date === addDays(monday, 2) && i.meal === 'lunch')!.before!.dishes).toEqual(['午1号菜2']);
    const draft = await admin('/api/erp/canteen/menus/import', { ...file(csv, { publish: false }), planHash: p2.planHash });
    expect([draft.status, draft.body.error.code]).toEqual([409, 'IMPORT_CHANGED']);
  });

  it('两次同时导入同一份：只写一次，另一次回「没有要改的」', async () => {
    Object.assign(sheet, { '午1-4': '香煎三文鱼' });
    const csv = weekCsv();
    const p = await preview(file(csv));
    expect(p.counts.update).toBe(3);
    const [a, b] = await Promise.all([1, 2].map(() => admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...file(csv), planHash: p.planHash })));
    expect([a!.status, b!.status]).toEqual([200, 200]);
    expect([a!.body.nothingToDo, b!.body.nothingToDo].sort()).toEqual([false, true]);
    const fri = await menuOf(addDays(monday, 4), 'lunch');
    expect([fri.dishes[0]!.name, fri.version]).toEqual(['香煎三文鱼', 2]);
    expect((await menuOf(addDays(monday, 2), 'lunch')).dishes.map((d) => d.name)).toEqual(['糖醋排骨', '午2号菜2']);
  });

  it('存成草稿：表里的那几餐都撤回成草稿（员工看不到），备注也照表换', async () => {
    const r = await importWeek(file(weekCsv({}, '备注：周末加餐'), { publish: false }));
    expect(r.counts.update).toBe(14);
    const all = await menus();
    expect(all.every((m) => !m.published && m.note === '周末加餐')).toBe(true);
    expect(await listMenus(ctx.sql, monday, addDays(monday, 6), { drafts: false })).toEqual([]);
    const rows = await ctx.sql<{ publishedAt: Date | null }[]>`SELECT published_at FROM canteen_menus`;
    expect(rows.every((x) => x.publishedAt === null)).toBe(true);
  });

  it('超出能改的日子（往后 30 天以外）：不导，写明原因', async () => {
    const far = addDays(monday, 35);
    const p = await preview(file(weekCsv(), { firstDate: far }));
    expect(p.counts).toEqual({ create: 0, update: 0, same: 0, skip: 14 });
    expect(p.items[0]!.reason).toBe('只能导入往前 7 天到往后 30 天的菜单');
    const r = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...file(weekCsv(), { firstDate: far }), planHash: p.planHash });
    expect(r.body.nothingToDo).toBe(true);
    expect(await listMenus(ctx.sql, far, addDays(far, 6), { drafts: true })).toEqual([]);
  });

  it('老版本的 .xls（WPS、Excel 97 存的）直接导；设置里没开的餐次在预览上提醒', async () => {
    const xls = readFileSync(new URL('./fixtures/xls/canteen-week.xls', import.meta.url)).toString('base64');
    const next = addDays(monday, 7);
    const body = { fileName: '汤崎员工餐菜单-12.14-12.20.xls', xlsxBase64: xls, firstDate: next, publish: true };
    const p = await preview(body);
    expect([p.firstDate, p.counts.create, p.issues]).toEqual([next, 14, []]);
    const r = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...body, planHash: p.planHash });
    expect(r.body.counts.create).toBe(14);
    const fri = (await listMenus(ctx.sql, addDays(next, 4), addDays(next, 4), { drafts: true })).find((m) => m.meal === 'lunch')!;
    expect(fri.dishes.map((d) => d.name)).toEqual(['香煎鸡扒', '土豆焖鸡', '蒜蓉菜心', '时蔬']);

    const supper = await preview(file(',周一,周二\n夜宵,馄饨,炒粉\n', { firstDate: addDays(monday, 14) }));
    expect(supper.issues.map((i) => i.message)).toEqual(['「设置」里没开夜宵：导进去以后员工小程序和这里的菜单页都看不到，要用先在「设置」里打开']);
  });

  it('表里某一餐的菜名都太长（一道都没收下）：那一餐不动原来的，不会换成空菜单', async () => {
    const wk = addDays(monday, 14);
    const body = (lunch: string) => file(`,周一,周二\n午餐,${lunch},青菜\n`, { firstDate: wk });
    expect((await importWeek(body('红烧肉'))).counts.create).toBe(2);
    const long = '超长的菜名一二三四五六七八九十一二三四五六七八';
    const p = await preview(body(long));
    expect(p.items.map((i) => [i.date, i.status])).toEqual([[addDays(wk, 1), 'same']]);
    expect(p.issues.map((i) => i.message)).toEqual([`${Number(wk.slice(5, 7))}月${Number(wk.slice(8))}日（周一）午餐「${long}」超过 20 个字，没有导入这道`]);
    const r = await admin<MenuImportResult>('/api/erp/canteen/menus/import', { ...body(long), planHash: p.planHash });
    expect(r.body.nothingToDo).toBe(true);
    const [mon] = await listMenus(ctx.sql, wk, wk, { drafts: true });
    expect([mon!.dishes.map((d) => d.name), mon!.version]).toEqual([['红烧肉'], 1]);
  });

  it('文件不对、认不出哪一周：422 写明怎么改', async () => {
    const bad = await admin('/api/erp/canteen/menus/import/preview', { fileName: 'a.xls', xlsxBase64: Buffer.from('not excel').toString('base64'), publish: true });
    expect([bad.status, bad.body.error.code]).toEqual([422, 'IMPORT_FILE_INVALID']);
    const noDate = await admin('/api/erp/canteen/menus/import/preview', { fileName: 'menu.csv', csv: ',周一,周二\n午餐,a,b\n', publish: true });
    expect([noDate.status, noDate.body.error.code]).toEqual([422, 'CANTEEN_MENU_NO_DATE']);
    const noPlan = await admin('/api/erp/canteen/menus/import', file());
    expect(noPlan.status).toBe(400);
  });
});
