// 8.1.35 福田迁移第二批：技师名册导入（docs/FUTIAN_MIGRATION.md 第 2.4 节）。全部是合成数据。
//   · 认旧系统「技师导入模板」的表头（前面有填写须知也行）；性别必填、等级没写按专业、Excel 日期序号与文字日期都认；
//   · 在第二家店里导：技师号已有的跳过、组别没有的建、按组别跳过（测试组）；只预览不写；再导一次什么都不建。

import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { legacyDate, parseGradeMap, parseTechnicianTable, parseTechnicianTableLoose, TECHNICIAN_IMPORT_HEADERS } from '../src/shared/technician-import';
import { csvToTable } from '../src/shared/csv-read';
import { importTechnicians } from '../src/server/modules/technician-import';
import { runInStore } from '../src/server/lib/store-context';
import { api, setup, type TestContext } from './helpers';

const HEADER = ['技师号', '姓名', '性别', '手机号', '技师类型', '技师等级', '入职日期', '是否挂牌', '挂牌日期', '技师组别', '昵称'];

test('技师导入模板解析', async ({ step }) => {
  await step('CSV 引号没有配对：整份拒绝，不只导前半段（Codex 审查）', () => {
    expect(() => csvToTable('技师号,姓名,性别\n1,甲,女\n2,"乙,女\n3,丙,男\n')).toThrow(/第 3 行的引号没有配对/);
    expect(csvToTable('技师号,姓名,性别\n1,"甲,乙",女\n')).toEqual([
      ['技师号', '姓名', '性别'],
      ['1', '甲,乙', '女'],
    ]);
  });
  await step('日期：Excel 序号、文字日期；认不出来的报出来', () => {
    expect(legacyDate('44965')).toBe('2023-02-08');
    expect(legacyDate('2021-05-06 00:00:00')).toBe('2021-05-06');
    expect(legacyDate('2021/5/6')).toBe('2021-05-06');
    expect(legacyDate('')).toBeNull();
    expect(legacyDate('2021-02-30')).toBeUndefined();
    expect(legacyDate('昨天')).toBeUndefined();
  });
  await step('旧系统的星级按 --grade-map 对照；写错的对照报出来', () => {
    const map = parseGradeMap('一星=专业，五星=资深, 七星=优选');
    expect(map).toEqual({ 一星: 'professional', 五星: 'premium', 七星: 'premium' });
    const p = parseTechnicianTable([HEADER, ['1', '甲', '女', '', '', '五星', '', '', '', '', ''], ['2', '乙', '女', '', '', '八星', '', '', '', '', '']], {
      gradeMap: map as Record<string, 'professional' | 'premium'>,
    });
    expect(p.rows.map((r) => r.grade)).toEqual(['premium']);
    expect(p.errors[0]!.message).toContain('--grade-map');
    // 12.08 起没有「标准」等级（TK1）
    expect(parseGradeMap('一星=标准')).toContain('看不懂');
  });
  await step('表头前有填写须知也认；性别必填、等级没写按专业、技师号格式与重复报出来', () => {
    const p = parseTechnicianTable([
      ['填写须知：请勿修改表头'],
      HEADER,
      ['9001', '甲', '女', '', '', '', '44965', '是', '', '按摩师A组', '小甲'],
      ['9002', '乙', '男', '', '', '专业', '2024-08-27', '是', '', '', ''],
      ['9003', '丙', '', '', '', '', '', '是', '', '', ''],
      ['9001', '丁', '女', '', '', '', '', '是', '', '', ''],
      ['ABCDEFG', '戊', '女', '', '', '资深', '', '是', '', '', ''],
      ['', '', '', '', '', '', '', '', '', '', ''],
    ]);
    expect(p.rows).toEqual([
      {
        line: 3,
        techNo: '9001',
        name: '甲',
        gender: 'female',
        grade: 'professional',
        group: '按摩师A组',
        nickname: '小甲',
        hiredOn: '2023-02-08',
        phone: null,
        heightCm: null,
        weightKg: null,
        star: null,
      },
      { line: 4, techNo: '9002', name: '乙', gender: 'male', grade: 'professional', group: null, nickname: '', hiredOn: '2024-08-27', phone: null, heightCm: null, weightKg: null, star: null },
    ]);
    expect(p.errors.map((e) => e.line)).toEqual([5, 6, 7]);
    expect(p.errors[0]!.message).toContain('性别');
    expect(p.errors[1]!.message).toContain('重复');
    expect(p.errors[2]!.message).toMatch(/技师号.*等级|1–6 位/);
    expect(parseTechnicianTable([['a', 'b']]).errors[0]!.message).toContain('表头');
  });
  await step('取消技师星级（2027-01-02）：模板不含星级列，旧表残留星级列静默忽略，仅填工号与姓名时选填列漏填或删列不报错', () => {
    expect(TECHNICIAN_IMPORT_HEADERS).not.toContain('星级');
    const withStar = parseTechnicianTableLoose([
      ['工号', '姓名', '星级'],
      ['301', '陈一', '3星'],
      ['302', '陈二', '无效星级文本'],
    ]);
    expect(withStar.errors).toEqual([]);
    expect(withStar.rows.map((r) => ({ techNo: r.techNo, name: r.name, gender: r.gender, grade: r.grade, star: r.star }))).toEqual([
      { techNo: '301', name: '陈一', gender: null, grade: 'professional', star: null },
      { techNo: '302', name: '陈二', gender: null, grade: 'professional', star: null },
    ]);
    const minimal = parseTechnicianTableLoose([
      ['工号', '姓名'],
      ['303', '陈三'],
    ]);
    expect(minimal.errors).toEqual([]);
    expect(minimal.rows[0]).toMatchObject({ techNo: '303', name: '陈三', gender: null, grade: 'professional', phone: null, heightCm: null, weightKg: null, star: null });
  });
});

let ctx: TestContext;
let storeId = 0;
beforeAll(async () => {
  ctx = await setup();
  const entity = await api(ctx.app, ctx.owner, 'POST', '/api/admin/entities', { name: '技师导入主体' });
  storeId = (await api(ctx.app, ctx.owner, 'POST', '/api/admin/stores', { code: 'TI', name: '技师导入店', entityId: entity.body.id })).body.id as number;
}, 90_000);
afterAll(async () => ctx.close());

test('技师名册导入（第二家店）', async ({ step }) => {
  await step('预览不写；导入建技师与分组（测试组跳过）；技师号已有的跳过；再导一次什么都不建；本店不受影响', async () => {
    const parsed = parseTechnicianTable([
      HEADER,
      ['101', '甲', '女', '', '', '', '44965', '是', '', '按摩师A组', ''],
      ['102', '乙', '男', '', '', '优选', '', '是', '', '按摩师A组', ''],
      ['103', '丙', '女', '', '', '专业', '', '是', '', '采耳B组', ''],
      ['199', '测', '女', '', '', '', '', '是', '', '测试组', ''],
    ]);
    expect(parsed.errors).toEqual([]);
    const count = async () => (await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technicians WHERE store_id = ${storeId}`)[0]!.n;
    const dry = await runInStore(storeId, () => importTechnicians(ctx.sql, parsed.rows, { apply: false, staffId: null, skipGroups: ['测试组'] }));
    expect(dry).toMatchObject({ total: 4, created: 3, existing: [], skippedByGroup: 1, groupsCreated: ['按摩师A组', '采耳B组'], byGrade: { premium: 1, professional: 2 } });
    expect(await count()).toBe(0);
    // 本店已有一位 101：不影响第二家店
    await ctx.sql`INSERT INTO technicians (store_id, tech_no, name, gender, grade) VALUES (1, '101', '本店甲', 'female', 'standard') ON CONFLICT DO NOTHING`;
    const done = await runInStore(storeId, () => importTechnicians(ctx.sql, parsed.rows, { apply: true, staffId: null, skipGroups: ['测试组'] }));
    expect(done.created).toBe(3);
    const rows = await ctx.sql<{ techNo: string; grade: string; hiredOn: string | null; groupName: string | null }[]>`
      SELECT t.tech_no, t.grade, to_char(t.hired_on, 'YYYY-MM-DD') AS hired_on, g.name AS group_name
      FROM technicians t LEFT JOIN technician_groups g ON g.id = t.group_id WHERE t.store_id = ${storeId} ORDER BY t.tech_no`;
    expect(rows).toEqual([
      { techNo: '101', grade: 'professional', hiredOn: '2023-02-08', groupName: '按摩师A组' },
      { techNo: '102', grade: 'premium', hiredOn: null, groupName: '按摩师A组' },
      { techNo: '103', grade: 'professional', hiredOn: null, groupName: '采耳B组' },
    ]);
    const again = await runInStore(storeId, () => importTechnicians(ctx.sql, parsed.rows, { apply: true, staffId: null, skipGroups: ['测试组'] }));
    expect(again).toMatchObject({ created: 0, existing: ['101', '102', '103'], groupsCreated: [] });
    expect(await count()).toBe(3);
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technician_groups WHERE store_id = ${storeId}`)[0]!.n).toBe(2);
    const [audit] = await ctx.sql<{ detail: { created: number } }[]>`SELECT detail FROM audit_logs WHERE action = 'technicians_imported' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.created).toBe(3);
  });
  await step('表里的组别对上这家店停用了的组（大小写、首尾空格不同也算）：预览说重新启用，导入时启用它、技师挂上去，不撞唯一索引（Codex 审查）', async () => {
    await ctx.sql`INSERT INTO technician_groups (store_id, name, sort_order, active) VALUES (${storeId}, 'Spa组', 50, false)`;
    const parsed = parseTechnicianTable([HEADER, ['201', '丁', '女', '', '', '', '', '是', '', ' spa组 ', '']]);
    expect(parsed.errors).toEqual([]);
    const dry = await runInStore(storeId, () => importTechnicians(ctx.sql, parsed.rows, { apply: false, staffId: null }));
    expect(dry).toMatchObject({ created: 1, groupsCreated: [], groupsReactivated: ['Spa组'] });
    const done = await runInStore(storeId, () => importTechnicians(ctx.sql, parsed.rows, { apply: true, staffId: null }));
    expect(done.created).toBe(1);
    const [row] = await ctx.sql<{ groupName: string; groupActive: boolean }[]>`
      SELECT g.name AS group_name, g.active AS group_active FROM technicians t JOIN technician_groups g ON g.id = t.group_id WHERE t.store_id = ${storeId} AND t.tech_no = '201'`;
    expect(row).toEqual({ groupName: 'Spa组', groupActive: true });
    expect((await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM technician_groups WHERE store_id = ${storeId} AND lower(btrim(name)) = 'spa组'`)[0]!.n).toBe(1);
  });
});
