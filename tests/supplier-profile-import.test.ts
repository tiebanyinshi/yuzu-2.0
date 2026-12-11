// ERP 供应链模块优化需求 10（店主 2026-12-10《供应商入库信息表模版》，docs/ERP_SUPPLY_1209.md 第 7 节）：
//   · 档案多入库资料与结算资料（迁移 664）：对话框新建、修改带 profile，信用代码核校验位、同一个代码只一家、境内主体必填、个人不许填；
//   · 按模板导入：主档由维护档案的人导（新的一律待审核、写停用的建成停用、编码空着按 S + 流水号、已有的跳过不覆盖），
//     结算资料只有应付岗能导（对上新建的或已有的供应商；收款账户记成导入的人改的、待另一人复核，店主导入的算复核过）；
//     有一处问题整份不写，预览里同意跳过的只写没问题的供应商（ES32：同一家有一行有问题整家不写）；同一个文件只写一次；操作编号重提得到原来那次。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { creditCodeProblem, joinList, normalizeCreditCode, readImportEmail } from '../src/shared/supplier-profile';
import { buildWorkbook, type WbSheet } from '../src/server/lib/xlsx';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
let buyer: string;
let payer: string;
let payerId: number;

beforeAll(async () => {
  ctx = await setup();
  await createStaff(ctx.sql, { username: 'sp-buyer', displayName: '采购小周', role: 'backoffice', duties: ['purchase'], password: PASSWORD, mustChangePassword: false });
  payerId = await createStaff(ctx.sql, { username: 'sp-payer', displayName: '应付小钱', role: 'backoffice', duties: ['payable'], password: PASSWORD, mustChangePassword: false });
  buyer = await login(ctx.app, 'sp-buyer');
  payer = await login(ctx.app, 'sp-payer');
});
afterAll(async () => ctx?.close());

/** 照 GB 32100 算出校验位，造合法的统一社会信用代码（与被测的实现无关：下面另用三个真实代码核对实现） */
function credit(body17: string) {
  const chars = '0123456789ABCDEFGHJKLMNPQRTUWXY';
  const w = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];
  const sum = [...body17].reduce((s, c, i) => s + chars.indexOf(c) * w[i]!, 0);
  return body17 + chars[(31 - (sum % 31)) % 31];
}

type Cell = string | number | null;
const MAIN_HEAD = [
  '供应商全称',
  '主体类型',
  '统一社会信用代码',
  '供货品类',
  '联系人',
  '联系电话',
  '适用门店',
  '供货方式',
  '主供商品或服务',
  '联系邮箱',
  '所在地及地址',
  '我方采购负责人',
  '资质附件链接',
  '供应商状态',
  '供应商编码',
  '备注',
];
const SETTLE_HEAD = ['供应商全称', '供应商编码', '结算方式', '账期（天）', '结算币种', '可开票类型', '收款户名', '开户银行及支行', '银行账号', '备注'];
const book = (sheets: { name: string; rows: Cell[][] }[]) =>
  buildWorkbook(sheets.map((s): WbSheet => ({ name: s.name, widths: Array(16).fill(12), rows: s.rows.map((cells) => ({ cells })) }))).toString('base64');
const file = (fileName: string, b64: string) => ({ fileName, xlsxBase64: b64, encoding: '' });
const mainRow = (o: Partial<Record<(typeof MAIN_HEAD)[number], Cell>>) => MAIN_HEAD.map((h) => o[h] ?? '');
const settleRow = (o: Partial<Record<(typeof SETTLE_HEAD)[number], Cell>>) => SETTLE_HEAD.map((h) => o[h] ?? '');
const preview = (cookie: string, body: unknown) => api(ctx.app, cookie, 'POST', '/api/inventory/supplier-imports/preview', body);
const apply = (cookie: string, body: object, clientKey = randomUUID()) => api(ctx.app, cookie, 'POST', '/api/inventory/supplier-imports', { ...body, clientKey });

interface Row {
  id: number;
  code: string;
  name: string;
  contact: string;
  phone: string;
  email: string;
  mainGoods: string;
  admission: string;
  active: boolean;
  entityType: string;
  creditCode: string;
  categories: string;
  stores: string;
  supplyMode: string;
  note: string;
  payTerms: string;
  paymentDays: number | null;
  currency: string;
  settlement: string;
  bankAccount: string;
  bankChangedBy: number | null;
  bankVerifiedBy: number | null;
}
const supplier = async (name: string) =>
  (
    await ctx.sql<Row[]>`
      SELECT id, code, name, contact, phone, email, main_goods, admission, active, entity_type, credit_code, categories, stores, supply_mode, note, pay_terms, payment_days, currency, settlement,
             bank_account, bank_changed_by, bank_verified_by
      FROM suppliers WHERE name = ${name}`
  )[0];

describe('信用代码与分隔（纯函数）', () => {
  it('真实的代码过、改一位不过；长度、字母另报', () => {
    for (const c of ['91350100M000100Y43', '91110000600037341L', '914403001922038216']) expect(creditCodeProblem(c)).toBeNull();
    expect(creditCodeProblem('91350100M000100Y44')).toMatch(/校验位/);
    expect(creditCodeProblem('9135010')).toMatch(/18 位/);
    expect(creditCodeProblem('91350100M00010OY43')).toMatch(/不用 I、O、Z、S、V/);
    expect(joinList('布草， 工服/布草;清洁剂')).toBe('布草、工服、清洁剂');
  });

  it('信用代码去掉看不见的字符、全角换半角；联系邮箱写「无」当没填，认不出的不记（店主 2026-12-11）', () => {
    // 从网页复制来的夹着零宽空格、BOM：看着 18 位，原来读出来 19、20 位
    expect(normalizeCreditCode(' 9135\u200b0100m000100y43\ufeff')).toBe('91350100M000100Y43');
    expect(normalizeCreditCode('９１３５０１００Ｍ０００１００Ｙ４３')).toBe('91350100M000100Y43');
    for (const t of ['', '无', ' 暂无 ', '没有', '/', '-', '—', 'N/A', 'none']) expect(readImportEmail(t), t).toEqual({ email: '', note: 'none' });
    expect(readImportEmail('Li＠Example．cn')).toEqual({ email: 'Li@Example.cn', note: 'ok' });
    expect(readImportEmail('mailto:a@x.cn')).toEqual({ email: 'a@x.cn', note: 'ok' });
    expect(readImportEmail('a@x.cn；b@y.cn')).toEqual({ email: 'a@x.cn', note: 'several' });
    expect(readImportEmail('abc#qq.com')).toEqual({ email: '', note: 'bad' });
  });
});

describe('档案对话框带入库资料（迁移 664）', () => {
  it('新建带资料、修改不带资料保持原样；境内企业没代码、个人填代码、代码重复都拒绝', async () => {
    const code = credit('91440300MA5000001');
    const profile = { entityType: 'domestic', creditCode: code.toLowerCase(), categories: '布草，工服', stores: '宝安店', supplyMode: 'both', email: 'a@b.cn', paymentDays: 30, currency: 'cny' };
    const r = await api(ctx.app, buyer, 'POST', '/api/inventory/suppliers', { code: 'DLG1', name: '对话框布草', profile });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    let s = (await supplier('对话框布草'))!;
    expect([s.entityType, s.creditCode, s.categories, s.supplyMode, s.paymentDays, s.currency, s.admission]).toEqual(['domestic', code, '布草、工服', 'both', 30, 'CNY', 'pending']);

    const list = await api(ctx.app, buyer, 'GET', '/api/inventory/suppliers?all=1');
    expect(list.body.find((x: { id: number }) => x.id === s.id).profile).toMatchObject({ entityType: 'domestic', creditCode: code, stores: '宝安店' });

    const put = await api(ctx.app, buyer, 'PUT', `/api/inventory/suppliers/${s.id}`, { code: 'DLG1', name: '对话框布草', contact: '老周' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    s = (await supplier('对话框布草'))!;
    expect(s.creditCode).toBe(code);

    const noCode = await api(ctx.app, buyer, 'POST', '/api/inventory/suppliers', { code: 'DLG2', name: '没代码', profile: { entityType: 'individual' } });
    expect(noCode.status).toBe(400);
    expect(JSON.stringify(noCode.body)).toContain('统一社会信用代码');
    const person = await api(ctx.app, buyer, 'POST', '/api/inventory/suppliers', { code: 'DLG3', name: '个人', profile: { entityType: 'person', creditCode: credit('91440300MA5000009') } });
    expect(person.status).toBe(400);
    expect(JSON.stringify(person.body)).toContain('身份证号');
    const dup = await api(ctx.app, buyer, 'POST', '/api/inventory/suppliers', { code: 'DLG4', name: '同主体', profile: { entityType: 'domestic', creditCode: code } });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CREDIT_CODE_EXISTS');
  });
});

describe('按模板导入', () => {
  it('下载的模板有三张表；原样导入说表里没有填全称的行', async () => {
    const t = await ctx.app.inject({ method: 'GET', url: '/api/inventory/supplier-imports/template', headers: { cookie: buyer } });
    expect(t.statusCode).toBe(200);
    const pv = await preview(buyer, file('供应商入库信息表.xlsx', t.rawPayload.toString('base64')));
    expect(pv.status).toBe(422);
    expect(pv.body.error.message).toContain('没有填了供应商全称的行');
  });

  it('主档：新的待审核、停用的建成停用、编码空着按 S 流水号接着编；已有的资料不一样要先选，选了不更新就不动；重提同一个编号得到原来那次，同一个文件只写一次', async () => {
    const old = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/suppliers', { code: 'S007', name: '老供应商', profile: { entityType: 'domestic', creditCode: credit('91440300MA5000002') } });
    expect(old.status).toBe(201);
    const b64 = book([
      {
        name: '供应商主档',
        rows: [
          MAIN_HEAD,
          mainRow({
            供应商全称: '澜山香氛耗材商行',
            主体类型: '个体工商户',
            统一社会信用代码: credit('92440300MA5000003'),
            供货品类: '洗护、香氛',
            联系人: '林',
            联系电话: '0755-1234',
            适用门店: '宝安店',
            供货方式: '现货',
            供应商状态: '启用',
          }),
          mainRow({
            供应商全称: '海外布草公司',
            主体类型: '境外企业',
            供货品类: '布草',
            联系人: 'Tom',
            联系电话: '+852 1234',
            适用门店: '宝安店、南山店',
            供应商状态: '停用',
            供应商编码: 'HK01',
            备注: '境外',
          }),
          mainRow({ 供应商全称: '张师傅维修', 主体类型: '个人', 供货品类: '维修', 联系人: '张', 联系电话: '138', 适用门店: '宝安店', 联系邮箱: 'zhang@x.cn', 资质附件链接: 'https://pan.example/z' }),
          mainRow({ 供应商全称: '老供应商新名字', 主体类型: '境内企业', 统一社会信用代码: credit('91440300MA5000002'), 供货品类: '杂货', 联系人: '王', 联系电话: '139', 适用门店: '宝安店' }),
        ],
      },
    ]);
    const pv = await preview(buyer, file('主档.xlsx', b64));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.issues).toEqual([]);
    expect([pv.body.mainCount, pv.body.createCount, pv.body.existingCount]).toEqual([4, 3, 1]);
    expect(pv.body.lines.map((l: { outcome: { kind: string; status?: string } }) => l.outcome.status ?? l.outcome.kind)).toEqual(['pending', 'inactive', 'pending', 'existing']);
    expect(pv.body.notices.join('；')).toContain('第 2 行写了「启用」');
    // 已有的不悄悄跳过（店主 2026-12-10）：列出来、写明会改哪几项
    expect(pv.body.existing).toHaveLength(1);
    const ex = pv.body.existing[0];
    expect([ex.code, ex.matchedBy, ex.mainRow, ex.settleRow]).toEqual(['S007', '统一社会信用代码', 5, null]);
    expect(ex.changes.map((c: { label: string }) => c.label)).toEqual(['供应商全称', '供货品类', '联系人', '联系电话', '适用门店']);
    expect(ex.changes[0]).toEqual({ label: '供应商全称', before: '老供应商', after: '老供应商新名字' });

    // 没选更新还是不更新的不写
    const none = await apply(buyer, file('主档.xlsx', b64));
    expect(none.status).toBe(422);
    expect(none.body.error.code).toBe('CHOICE_REQUIRED');
    expect(await supplier('澜山香氛耗材商行')).toBeUndefined();

    const keepOld = [{ supplierId: ex.supplierId, version: ex.version, update: false }];
    const key = randomUUID();
    const done = await apply(buyer, { ...file('主档.xlsx', b64), choices: keepOld }, key);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.import.created.map((c: { code: string }) => c.code)).toEqual(['S008', 'HK01', 'S009']);
    expect(done.body.import.updated).toEqual([]);
    expect(done.body.import.skipped).toEqual([{ row: 5, code: 'S007', name: '老供应商', reason: '选了不更新' }]);

    const a = (await supplier('澜山香氛耗材商行'))!;
    expect([a.code, a.admission, a.active, a.entityType, a.categories, a.supplyMode]).toEqual(['S008', 'pending', true, 'individual', '洗护、香氛', 'stock']);
    const [imp] = await ctx.sql<{ importId: number }[]>`SELECT import_id FROM suppliers WHERE id = ${a.id}`;
    expect(Number(imp!.importId)).toBe(done.body.import.id);
    const b = (await supplier('海外布草公司'))!;
    expect([b.active, b.stores, b.creditCode, b.note]).toEqual([false, '宝安店、南山店', '', '境外']);
    expect((await supplier('老供应商'))!.categories).toBe('');

    const again = await apply(buyer, { ...file('主档.xlsx', b64), choices: keepOld }, key);
    expect(again.status).toBe(200);
    expect(again.body.replayed).toBe(true);
    expect(again.body.import.id).toBe(done.body.import.id);
    const pv2 = await preview(buyer, file('主档.xlsx', b64));
    expect(pv2.body.duplicateOf?.id).toBe(done.body.import.id);
    const twice = await apply(buyer, file('主档.xlsx', b64));
    expect(twice.body.replayed).toBe(true);
    expect(Number((await ctx.sql`SELECT count(*)::int AS n FROM suppliers WHERE name = '澜山香氛耗材商行'`)[0]!.n)).toBe(1);

    const list = await api(ctx.app, buyer, 'GET', '/api/inventory/supplier-imports');
    expect(list.body[0].created).toHaveLength(3);
  });

  it('有一处问题整份不写：校验位、主体类型、必填、表里重复、编码对上别家', async () => {
    const c = credit('91440300MA5000004');
    const b64 = book([
      {
        name: '供应商主档',
        rows: [
          MAIN_HEAD,
          mainRow({ 供应商全称: '好的一家', 主体类型: '境内企业', 统一社会信用代码: c, 供货品类: '布草', 联系人: '甲', 联系电话: '1', 适用门店: '宝安店' }),
          mainRow({ 供应商全称: '校验位错', 主体类型: '境内企业', 统一社会信用代码: '91350100M000100Y44', 供货品类: '布草', 联系人: '乙', 联系电话: '1', 适用门店: '宝安店' }),
          mainRow({ 供应商全称: '类型错', 主体类型: '公司', 供货品类: '布草', 联系人: '丙', 联系电话: '1', 适用门店: '宝安店' }),
          mainRow({ 供应商全称: '缺联系人', 主体类型: '其他', 供货品类: '布草', 联系电话: '1', 适用门店: '宝安店' }),
          mainRow({ 供应商全称: '重复代码', 主体类型: '境内企业', 统一社会信用代码: c, 供货品类: '布草', 联系人: '丁', 联系电话: '1', 适用门店: '宝安店' }),
          mainRow({ 供应商全称: '冒用编码', 主体类型: '其他', 供货品类: '布草', 联系人: '戊', 联系电话: '1', 适用门店: '宝安店', 供应商编码: 'S007' }),
        ],
      },
    ]);
    const pv = await preview(buyer, file('有问题.xlsx', b64));
    expect(pv.status).toBe(200);
    const byRow = (row: number) =>
      pv.body.issues
        .filter((i: { row: number }) => i.row === row)
        .map((i: { message: string }) => i.message)
        .join('；');
    expect(byRow(3)).toContain('校验位');
    expect(byRow(4)).toContain('不在下拉里');
    expect(byRow(5)).toContain('没写联系人');
    expect(byRow(6)).toContain('与第 2 行重复');
    expect(byRow(7)).toContain('已经是「老供应商」的了');
    // 与第 6 行是同一家（统一社会信用代码一样）：整家不导入，第 2 行跟着记一条（ES32）
    expect(byRow(2)).toBe('同一家供应商在供应商主档第 6 行有问题：整家不导入，这一行跟着不写');
    const r = await apply(buyer, file('有问题.xlsx', b64));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('IMPORT_INVALID');
    expect(await supplier('好的一家')).toBeUndefined();
  });

  it('只导入没问题的供应商（店主 2026-12-11，ES32）：同一家的主档行、结算资料行有一行有问题整家不写，其余照写；跳过的行要与锁里算的一样；表头、权限的问题跳过也不写', async () => {
    const main = (name: string, contact: string) => mainRow({ 供应商全称: name, 主体类型: '其他', 供货品类: '杂货', 联系人: contact, 联系电话: '1', 适用门店: '宝安店' });
    const sheets = (contactOfB: string, accountOfA: string) => [
      { name: '供应商主档', rows: [MAIN_HEAD, main('跳过甲', '甲'), main('跳过乙', contactOfB), main('跳过丙', '丙')] },
      {
        name: '结算资料',
        rows: [
          SETTLE_HEAD,
          settleRow({ 供应商全称: '跳过甲', 结算方式: '月结', 收款户名: '跳过甲', 开户银行及支行: '工行', 银行账号: accountOfA }),
          settleRow({ 供应商全称: '跳过乙', 结算方式: '预付' }),
          settleRow({ 供应商全称: '跳过丙', 结算方式: '货到付款', '账期（天）': 15 }),
        ],
      },
    ];
    const b64 = book(sheets('', '6.22E+18'));
    const pv = await preview(ctx.owner, file('跳过.xlsx', b64));
    expect(pv.status).toBe(200);
    const issues = pv.body.issues as { sheet: string; row: number; message: string; wholeFile: boolean }[];
    expect(issues.every((i) => !i.wholeFile)).toBe(true);
    // 甲的收款账号不对（结算资料第 2 行）、乙没写联系人（主档第 3 行）：这两家整家不写，同一家的另一行跟着记一条
    expect([...new Set(issues.map((i) => `${i.sheet}:${i.row}`))]).toEqual(['供应商主档:2', '供应商主档:3', '结算资料:2', '结算资料:3']);
    expect(issues.find((i) => i.sheet === '供应商主档' && i.row === 2)!.message).toBe('同一家供应商在结算资料第 2 行有问题：整家不导入，这一行跟着不写');
    expect(issues.find((i) => i.sheet === '结算资料' && i.row === 3)!.message).toBe('同一家供应商在供应商主档第 3 行有问题：整家不导入，这一行跟着不写');
    expect(pv.body.createCount).toBe(1);
    expect(pv.body.lines.map((l: { row: number; bad: boolean }) => [l.row, l.bad])).toEqual([
      [2, true],
      [3, true],
      [4, false],
    ]);
    expect(pv.body.settleLines.map((l: { row: number; bad: boolean }) => [l.row, l.bad])).toEqual([
      [2, true],
      [3, true],
      [4, false],
    ]);
    const bad = pv.body.badSuppliers as { name: string; rows: string; reasons: string[] }[];
    expect(bad.map((b) => [b.name, b.rows])).toEqual([
      ['跳过甲', '供应商主档第 2 行、结算资料第 2 行'],
      ['跳过乙', '供应商主档第 3 行、结算资料第 3 行'],
    ]);
    expect(bad[0]!.reasons.join()).toContain('科学计数法');
    expect(bad[1]!.reasons.join()).not.toContain('整家不导入');
    const skip = { main: [2, 3], settle: [2, 3] };

    // 不带 skip：照旧整份不写；带的与锁里算的不一样：请重新预览
    const none = await apply(ctx.owner, file('跳过.xlsx', b64));
    expect([none.status, none.body.error.code]).toEqual([422, 'IMPORT_INVALID']);
    const stale = await apply(ctx.owner, { ...file('跳过.xlsx', b64), skip: { main: [3], settle: [2, 3] } });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'IMPORT_STALE']);
    expect(await supplier('跳过甲')).toBeUndefined();

    const key = randomUUID();
    const done = await apply(ctx.owner, { ...file('跳过.xlsx', b64), skip }, key);
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const r = done.body.import;
    expect(r.created.map((c: { name: string }) => c.name)).toEqual(['跳过丙']);
    expect(r.settled.map((x: { name: string }) => x.name)).toEqual(['跳过丙']);
    expect(r.rejected.map((x: { sheet: string; row: number; name: string }) => `${x.sheet}:${x.row}:${x.name}`)).toEqual([
      '供应商主档:2:跳过甲',
      '供应商主档:3:跳过乙',
      '结算资料:2:跳过甲',
      '结算资料:3:跳过乙',
    ]);
    expect(await supplier('跳过乙')).toBeUndefined();
    // 甲的主档那一行没问题，但结算资料有问题：整家不建（不再建一家没有结算资料的）
    expect(await supplier('跳过甲')).toBeUndefined();
    const c = (await supplier('跳过丙'))!;
    expect([c.payTerms, c.paymentDays, c.settlement]).toEqual(['cod', 15, 'cash']);
    // 原样重提得到原来那次；导入记录里留着跳过的行
    const again = await apply(ctx.owner, { ...file('跳过.xlsx', b64), skip }, key);
    expect([again.status, again.body.replayed, again.body.import.id]).toEqual([200, true, r.id]);
    const list = await api(ctx.app, ctx.owner, 'GET', '/api/inventory/supplier-imports');
    expect(list.body.find((h: { id: number }) => h.id === r.id).rejected).toHaveLength(4);

    // 改好那几行整份再导：写进去的丙认成已有、一样不用动，甲、乙新建
    const fixed = book(sheets('乙', '62220202000012346'));
    const pv2 = await preview(ctx.owner, file('跳过-改好.xlsx', fixed));
    expect([pv2.body.issues, pv2.body.badSuppliers]).toEqual([[], []]);
    expect([pv2.body.createCount, pv2.body.existingCount, pv2.body.existing.map((e: { name: string }) => e.name)]).toEqual([2, 1, []]);

    // 采购带了结算资料：权限的问题挡住整份，跳过有问题的行也不写
    const pv3 = await preview(buyer, file('跳过-采购.xlsx', fixed));
    const whole = (pv3.body.issues as { wholeFile: boolean }[]).filter((i) => i.wholeFile);
    expect(whole).toHaveLength(1);
    const blocked = await apply(buyer, { ...file('跳过-采购.xlsx', fixed), skip: { main: [], settle: [] } });
    expect([blocked.status, blocked.body.error.code]).toEqual([422, 'IMPORT_INVALID']);
    expect(await supplier('跳过乙')).toBeUndefined();
  });

  it('结算资料只有应付岗能导：采购导带结算资料的报问题；应付岗导主档 403', async () => {
    const b64 = book([
      { name: '供应商主档', rows: [MAIN_HEAD, mainRow({ 供应商全称: '采购带结算', 主体类型: '其他', 供货品类: '杂货', 联系人: '甲', 联系电话: '1', 适用门店: '宝安店' })] },
      { name: '结算资料', rows: [SETTLE_HEAD, settleRow({ 供应商全称: '采购带结算', 结算方式: '月结' })] },
    ]);
    const pv = await preview(buyer, file('采购带结算.xlsx', b64));
    expect(pv.body.issues.map((i: { sheet: string; message: string }) => `${i.sheet}:${i.message}`).join('；')).toContain('结算资料:结算资料要应付岗');
    const p2 = await preview(payer, file('采购带结算.xlsx', b64));
    expect(p2.status).toBe(403);
  });

  it('应付岗单独交结算资料：按编码、全称对上已有的供应商，改结算方式与收款账户（待另一人复核）', async () => {
    const b64 = book([
      { name: '供应商主档', rows: [MAIN_HEAD] },
      {
        name: '结算资料',
        rows: [
          SETTLE_HEAD,
          settleRow({
            供应商全称: '澜山香氛耗材商行',
            供应商编码: 'S008',
            结算方式: '预付',
            结算币种: '人民币',
            可开票类型: '增值税专用发票',
            收款户名: '澜山香氛耗材商行',
            开户银行及支行: '招商银行宝安支行',
            银行账号: '6214 8301 2345 6789',
          }),
          settleRow({ 供应商全称: '张师傅维修', 结算方式: '月结', '账期（天）': 30, 备注: '次月 5 日对账' }),
        ],
      },
    ]);
    const pv = await preview(payer, file('结算资料.xlsx', b64));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.issues).toEqual([]);
    expect(pv.body.settleLines.map((l: { target: { kind: string; code?: string }; bank: boolean }) => [l.target.code, l.bank])).toEqual([
      ['S008', true],
      ['S009', false],
    ]);
    // 已有的两家都要选；收款账户只显示后四位
    expect(pv.body.existing.map((e: { code: string; bank: boolean }) => [e.code, e.bank])).toEqual([
      ['S008', true],
      ['S009', false],
    ]);
    const bankChange = pv.body.existing[0].changes.find((c: { label: string }) => c.label === '收款账户');
    expect(bankChange.after).toBe('澜山香氛耗材商行，招商银行宝安支行，尾号 6789');
    expect(JSON.stringify(pv.body)).not.toContain('6214830123456789');
    const done = await apply(payer, {
      ...file('结算资料.xlsx', b64),
      choices: pv.body.existing.map((e: { supplierId: number; version: string }) => ({ supplierId: e.supplierId, version: e.version, update: true })),
    });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.import.settled.map((s: { code: string; bank: boolean }) => [s.code, s.bank])).toEqual([
      ['S008', true],
      ['S009', false],
    ]);
    expect(done.body.import.updated.map((u: { code: string }) => u.code)).toEqual(['S008', 'S009']);
    const a = (await supplier('澜山香氛耗材商行'))!;
    expect([a.payTerms, a.settlement, a.currency, a.bankAccount, Number(a.bankChangedBy), a.bankVerifiedBy]).toEqual(['prepay', 'cash', 'CNY', '6214830123456789', payerId, null]);
    const z = (await supplier('张师傅维修'))!;
    expect([z.payTerms, z.settlement, z.paymentDays]).toEqual(['monthly', 'credit', 30]);
    const [audit] = await ctx.sql<{ detail: { op: string; tail: string; verified: boolean } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'supplier_bank' AND target_id = ${a.id} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail).toMatchObject({ op: 'import', tail: '6789', verified: false });
  });

  it('店主一份里同时交主档与结算资料：收款账户直接算复核过；结算行对不上、账号不对的报出来', async () => {
    const bad = book([
      { name: '供应商主档', rows: [MAIN_HEAD, mainRow({ 供应商全称: '店主新加', 主体类型: '其他', 供货品类: '杂货', 联系人: '甲', 联系电话: '1', 适用门店: '宝安店' })] },
      {
        name: '结算资料',
        rows: [SETTLE_HEAD, settleRow({ 供应商全称: '查无此家', 结算方式: '月结' }), settleRow({ 供应商全称: '店主新加', 收款户名: '店主新加', 开户银行及支行: '工行', 银行账号: '6.22E+18' })],
      },
    ]);
    const pv = await preview(ctx.owner, file('店主-错.xlsx', bad));
    const msgs = pv.body.issues.map((i: { message: string }) => i.message).join('；');
    expect(msgs).toContain('对不上供应商');
    expect(msgs).toContain('科学计数法');

    const good = book([
      { name: '供应商主档', rows: [MAIN_HEAD, mainRow({ 供应商全称: '店主新加', 主体类型: '其他', 供货品类: '杂货', 联系人: '甲', 联系电话: '1', 适用门店: '宝安店' })] },
      { name: '结算资料', rows: [SETTLE_HEAD, settleRow({ 供应商全称: '店主新加', 结算方式: '货到付款', 收款户名: '店主新加', 开户银行及支行: '工行', 银行账号: '62220202000012345' })] },
    ]);
    const done = await apply(ctx.owner, file('店主.xlsx', good));
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const s = (await supplier('店主新加'))!;
    expect([s.admission, s.payTerms, s.settlement, s.bankAccount, Number(s.bankVerifiedBy)]).toEqual(['pending', 'cod', 'cash', '62220202000012345', ctx.ownerId]);
  });

  it('覆盖：已有的选了更新按表改，表里空着的格子不改原来的、准入不动；预览以后有人改过这家要重新预览', async () => {
    await ctx.sql`UPDATE suppliers SET email = 'old@x.cn', main_goods = '旧商品' WHERE code = 'S007'`;
    const b64 = book([
      {
        name: '供应商主档',
        rows: [
          MAIN_HEAD,
          mainRow({ 供应商全称: '老供应商新名字', 主体类型: '境内企业', 统一社会信用代码: credit('91440300MA5000002'), 供货品类: '杂货', 联系人: '王', 联系电话: '139', 适用门店: '宝安店' }),
        ],
      },
    ]);
    const pv = await preview(buyer, file('覆盖.xlsx', b64));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    const ex = pv.body.existing[0];
    expect(ex.code).toBe('S007');
    // 邮箱、主供商品表里空着：不在要改的里面
    expect(ex.changes.map((c: { label: string }) => c.label)).not.toContain('联系邮箱');

    // 预览以后有人改了这家：版本对不上，整份不写
    await ctx.sql`UPDATE suppliers SET phone = '140' WHERE code = 'S007'`;
    const stale = await apply(buyer, { ...file('覆盖.xlsx', b64), choices: [{ supplierId: ex.supplierId, version: ex.version, update: true }] });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('IMPORT_STALE');
    expect((await supplier('老供应商'))!.phone).toBe('140');

    const pv2 = await preview(buyer, file('覆盖.xlsx', b64));
    const ex2 = pv2.body.existing[0];
    expect(ex2.version).not.toBe(ex.version);
    const done = await apply(buyer, { ...file('覆盖.xlsx', b64), choices: [{ supplierId: ex2.supplierId, version: ex2.version, update: true }] });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.import.created).toEqual([]);
    expect(done.body.import.updated).toEqual([{ code: 'S007', name: '老供应商新名字', fields: ['供应商全称', '供货品类', '联系人', '联系电话', '适用门店'] }]);
    const s = (await supplier('老供应商新名字'))!;
    expect([s.code, s.categories, s.contact, s.phone, s.stores, s.email, s.mainGoods, s.admission]).toEqual(['S007', '杂货', '王', '139', '宝安店', 'old@x.cn', '旧商品', 'pending']);
    const [audit] = await ctx.sql<{ detail: { via: string; changes: { label: string }[] } }[]>`
      SELECT detail FROM audit_logs WHERE action = 'inventory_master_saved' AND target_type = 'supplier' AND target_id = ${s.id} ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.via).toBe('supplier_import');
    expect(audit!.detail.changes).toHaveLength(5);
  });

  it('批量准入：只列在用、待准入的，带导入批次；有一家没营业执照整批不准入；补登以后一次准入，重提不重复记；暂停的不能批量准入', async () => {
    const ids = async (...names: string[]) => Promise.all(names.map(async (n) => (await supplier(n))!.id));
    const [a, z] = (await ids('澜山香氛耗材商行', '张师傅维修')) as [number, number];
    expect((await api(ctx.app, buyer, 'GET', '/api/inventory/supplier-admissions/pending')).status).toBe(403);
    const pending = await api(ctx.app, ctx.owner, 'GET', '/api/inventory/supplier-admissions/pending');
    expect(pending.status).toBe(200);
    const codes = pending.body.map((r: { code: string }) => r.code);
    expect(codes).toEqual(expect.arrayContaining(['S008', 'S009']));
    expect(codes).not.toContain('HK01'); // 停用的不列
    const row = pending.body.find((r: { code: string }) => r.code === 'S008');
    expect([row.canApprove, row.importFileName]).toEqual([false, '主档.xlsx']);

    const blocked = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/supplier-admissions/batch', { ids: [a, z] });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('LICENSE_REQUIRED');
    expect((await supplier('澜山香氛耗材商行'))!.admission).toBe('pending');

    // 新增的同事补登营业执照；只补了一家时整批照样不写
    const license = (id: number, no: string) => api(ctx.app, buyer, 'POST', `/api/inventory/suppliers/${id}/licenses`, { kind: 'business', licenseNo: no, validUntil: '2099-12-31' });
    expect((await license(a, 'BL-A')).status).toBe(201);
    expect((await api(ctx.app, ctx.owner, 'POST', '/api/inventory/supplier-admissions/batch', { ids: [a, z] })).status).toBe(422);
    expect((await supplier('澜山香氛耗材商行'))!.admission).toBe('pending');
    expect((await license(z, 'BL-Z')).status).toBe(201);

    const done = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/supplier-admissions/batch', { ids: [z, a, a] });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.approved.map((r: { code: string }) => r.code)).toEqual(['S008', 'S009']);
    expect([(await supplier('澜山香氛耗材商行'))!.admission, (await supplier('张师傅维修'))!.admission]).toEqual(['approved', 'approved']);
    const logs = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'supplier_admission' AND target_id IN (${a}, ${z})`;
    expect(Number(logs[0]!.n)).toBe(2);
    const again = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/supplier-admissions/batch', { ids: [a, z] });
    expect([again.body.approved, again.body.already.length]).toEqual([[], 2]);
    const logs2 = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'supplier_admission' AND target_id IN (${a}, ${z})`;
    expect(Number(logs2[0]!.n)).toBe(2);
    const after = await api(ctx.app, ctx.owner, 'GET', '/api/inventory/supplier-admissions/pending');
    expect(after.body.map((r: { code: string }) => r.code)).not.toContain('S008');

    expect((await api(ctx.app, ctx.owner, 'POST', `/api/inventory/suppliers/${z}/admission`, { action: 'suspend', note: '抽检不合格' })).status).toBe(200);
    const suspended = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/supplier-admissions/batch', { ids: [z] });
    expect(suspended.status).toBe(422);
    expect(suspended.body.error.code).toBe('SUPPLIER_SUSPENDED');
  });

  it('营业执照两列（店主 2026-12-10）：新建的直接登记、能直接批量准入；已有的号码或有效期不一样要选更新、另登记一张；看不懂的有效期、只写有效期报问题；过期的照样登记并提醒', async () => {
    const head = [...MAIN_HEAD, '营业执照号码', '营业执照有效期至'];
    const row = (o: Partial<Record<string, Cell>>) => head.map((h) => o[h] ?? '');
    const base = { 主体类型: '境内企业', 供货品类: '布草', 联系人: '周', 联系电话: '13800000000', 适用门店: '宝安店' };
    const [c1, c2] = [credit('91440300MA5000011'), credit('91440300MA5000012')];
    const licenses = async (name: string) =>
      ctx.sql<{ licenseNo: string; validUntil: string | null }[]>`
        SELECT l.license_no, l.valid_until::text AS valid_until FROM supplier_licenses l JOIN suppliers s ON s.id = l.supplier_id
        WHERE s.name = ${name} AND l.kind = 'business' AND l.removed_at IS NULL ORDER BY l.id`;

    // 有问题的整份不写：有效期看不懂、只写了有效期
    const badBook = book([
      {
        name: '供应商主档',
        rows: [
          head,
          row({ ...base, 供应商全称: '执照甲布草行', 统一社会信用代码: c1, 营业执照号码: c1, 营业执照有效期至: '明年' }),
          row({ ...base, 供应商全称: '执照乙布草行', 统一社会信用代码: c2, 营业执照有效期至: '2030-01-01' }),
        ],
      },
    ]);
    const bad = await preview(buyer, file('执照-错.xlsx', badBook));
    expect(bad.status).toBe(200);
    expect(bad.body.issues.map((i: { row: number; message: string }) => `${i.row}:${i.message}`)).toEqual([
      expect.stringMatching(/^2:营业执照有效期至「明年」看不懂/),
      '3:写了营业执照有效期，没写营业执照号码',
    ]);

    // 新建：一家长期、一家写成 2099年12月31日；直接登记，导入后能直接批量准入
    const okBook = book([
      {
        name: '供应商主档',
        rows: [
          head,
          row({ ...base, 供应商全称: '执照甲布草行', 统一社会信用代码: c1, 营业执照号码: c1, 营业执照有效期至: '长期' }),
          row({ ...base, 供应商全称: '执照乙布草行', 统一社会信用代码: c2, 营业执照号码: c2, 营业执照有效期至: '2099年12月31日' }),
        ],
      },
    ]);
    const pv = await preview(buyer, file('执照.xlsx', okBook));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.issues).toEqual([]);
    expect(pv.body.lines.map((l: { license: boolean }) => l.license)).toEqual([true, true]);
    const done = await apply(buyer, file('执照.xlsx', okBook));
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect(done.body.import.licensed.map((l: { name: string }) => l.name)).toEqual(['执照甲布草行', '执照乙布草行']);
    expect(await licenses('执照甲布草行')).toEqual([{ licenseNo: c1, validUntil: null }]);
    expect(await licenses('执照乙布草行')).toEqual([{ licenseNo: c2, validUntil: '2099-12-31' }]);
    const audit = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'supplier_license' AND detail ->> 'op' = 'import'`;
    expect(Number(audit[0]!.n)).toBe(2);
    const [a, b] = [(await supplier('执照甲布草行'))!.id, (await supplier('执照乙布草行'))!.id];
    const admitted = await api(ctx.app, ctx.owner, 'POST', '/api/inventory/supplier-admissions/batch', { ids: [a, b] });
    expect(admitted.status, JSON.stringify(admitted.body)).toBe(200);
    expect(admitted.body.approved).toHaveLength(2);

    // 已有的：号码、有效期一样的不算改动；有效期不一样（这里已经过期）的要选，选了更新另登记一张、原来的不撤，并提醒过期
    const again = book([
      {
        name: '供应商主档',
        rows: [
          head,
          row({ ...base, 供应商全称: '执照甲布草行', 统一社会信用代码: c1, 营业执照号码: c1, 营业执照有效期至: '' }),
          row({ ...base, 供应商全称: '执照乙布草行', 统一社会信用代码: c2, 营业执照号码: c2, 营业执照有效期至: '2020/1/31' }),
        ],
      },
    ]);
    const pv2 = await preview(buyer, file('执照-换证.xlsx', again));
    expect(pv2.status, JSON.stringify(pv2.body)).toBe(200);
    expect(pv2.body.existing.map((e: { name: string }) => e.name)).toEqual(['执照乙布草行']);
    expect(pv2.body.existing[0].changes).toEqual([{ label: '营业执照', before: `${c2}，有效期至 2099-12-31`, after: `${c2}，有效期至 2020-01-31（另登记一张，原来的不撤）` }]);
    expect(pv2.body.notices.join('\n')).toContain('第 3 行的营业执照已经过期');
    const choices = pv2.body.existing.map((e: { supplierId: number; version: string }) => ({ supplierId: e.supplierId, version: e.version, update: true }));
    const done2 = await apply(buyer, { ...file('执照-换证.xlsx', again), choices });
    expect(done2.status, JSON.stringify(done2.body)).toBe(201);
    expect(done2.body.import.licensed.map((l: { name: string }) => l.name)).toEqual(['执照乙布草行']);
    expect(await licenses('执照乙布草行')).toEqual([
      { licenseNo: c2, validUntil: '2099-12-31' },
      { licenseNo: c2, validUntil: '2020-01-31' },
    ]);
    expect(await licenses('执照甲布草行')).toHaveLength(1);
  });

  it('联系邮箱选填（店主 2026-12-11）：写「无」「/」的当没填；认不出的这一项不导入、预览里提醒，不拦整份；信用代码夹着看不见的字符照样认', async () => {
    const c1 = credit('91440300MA5000021');
    const c2 = credit('91440300MA5000022');
    const base = { 主体类型: '其他', 供货品类: '杂货', 联系人: '甲', 联系电话: '1', 适用门店: '宝安店' };
    const b64 = book([
      {
        name: '供应商主档',
        rows: [
          MAIN_HEAD,
          mainRow({ ...base, 供应商全称: '邮箱写无', 主体类型: '境内企业', 统一社会信用代码: c1, 联系邮箱: '无' }),
          mainRow({ ...base, 供应商全称: '邮箱写斜杠', 联系邮箱: '/' }),
          mainRow({ ...base, 供应商全称: '邮箱写错', 联系邮箱: 'abc#qq.com' }),
          mainRow({ ...base, 供应商全称: '全角邮箱', 联系邮箱: 'Li＠Example．cn' }),
          mainRow({ ...base, 供应商全称: '两个邮箱', 联系邮箱: 'a@x.cn；b@y.cn' }),
          // 中间夹着零宽空格：原来报「要 18 位（现在 19 位）」
          mainRow({ ...base, 供应商全称: '代码夹零宽字符', 主体类型: '境内企业', 统一社会信用代码: `${c2.slice(0, 9)}\u200b${c2.slice(9)}` }),
        ],
      },
    ]);
    const pv = await preview(buyer, file('邮箱选填.xlsx', b64));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.issues).toEqual([]);
    const notices = pv.body.notices.join('；');
    expect(notices).toContain('第 4 行「abc#qq.com」');
    expect(notices).toContain('第 6 行的联系邮箱写了不止一个');
    expect(notices).not.toMatch(/第 [23] 行「/);
    const done = await apply(buyer, file('邮箱选填.xlsx', b64));
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const emails = await Promise.all(['邮箱写无', '邮箱写斜杠', '邮箱写错', '全角邮箱', '两个邮箱'].map(async (n) => (await supplier(n))!.email));
    expect(emails).toEqual(['', '', '', 'Li@Example.cn', 'a@x.cn']);
    expect((await supplier('代码夹零宽字符'))!.creditCode).toBe(c2);
  });

  it('全称夹着看不见的字符（店主 2026-12-11）：表里的去掉再认、再建；档案里原来夹着的照样对得上，预览写明、按表更新存成干净的；对话框也去掉', async () => {
    const dlg = await api(ctx.app, buyer, 'POST', '/api/inventory/suppliers', { code: 'ZW00', name: '对话框\u200b零宽' });
    expect(dlg.status, JSON.stringify(dlg.body)).toBe(201);
    expect(await supplier('对话框零宽')).toBeDefined();

    // 以前存进来的全称夹着零宽空格（导入、对话框都还没去的时候）
    const old = await api(ctx.app, buyer, 'POST', '/api/inventory/suppliers', { code: 'ZW01', name: '零宽老店' });
    expect(old.status, JSON.stringify(old.body)).toBe(201);
    await ctx.sql`UPDATE suppliers SET name = ${'零宽\u200b老店'} WHERE code = 'ZW01'`;

    const base = { 主体类型: '其他', 供货品类: '杂货', 联系人: '甲', 联系电话: '1', 适用门店: '宝安店' };
    const b64 = book([
      {
        name: '供应商主档',
        rows: [MAIN_HEAD, mainRow({ ...base, 供应商全称: '零宽老店' }), mainRow({ ...base, 供应商全称: '\ufeff零宽\u200b新店\u200d' })],
      },
    ]);
    const pv = await preview(buyer, file('全称零宽.xlsx', b64));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.issues).toEqual([]);
    expect(pv.body.lines.map((l: { name: string; outcome: { kind: string } }) => [l.name, l.outcome.kind])).toEqual([
      ['零宽老店', 'existing'],
      ['零宽新店', 'create'],
    ]);
    const ex = pv.body.existing[0];
    expect([ex.code, ex.matchedBy]).toEqual(['ZW01', '全称']);
    expect(ex.changes.find((c: { label: string }) => c.label === '供应商全称')).toEqual({ label: '供应商全称', before: '零宽老店（夹着看不见的字符）', after: '零宽老店' });

    const done = await apply(buyer, { ...file('全称零宽.xlsx', b64), choices: [{ supplierId: ex.supplierId, version: ex.version, update: true }] });
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    expect((await supplier('零宽老店'))!.code).toBe('ZW01');
    expect(await supplier('零宽新店')).toBeDefined();
  });
});
