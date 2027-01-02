// 8.3.25 桌台新版照旧版补的（docs/FRONTLINE_TABLES.md 第 7 节，店主 D4/D5、QM10）的纯逻辑，不要数据库：
// 拼台、挂账的单当成一张桌；这一页认哪几笔「结果待确认」、横幅「去处理」回到哪；单道菜的标记；结账时每桌的服务费 / 房费 / 低消说明；
// 合并结账敲的桌号；券；分区的空闲、待清台、维修数；F5 会员那一问认会员码。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import {
  billTile,
  briefOf,
  chargeLines,
  couponChoices,
  jumpTarget,
  markOptions,
  matchesHint,
  pendingOnPage,
  pickTables,
  resumeHintOf,
  resumeTarget,
  sameTableBills,
  sessionTableName,
  type ParkedBill,
} from '../src/client/features/frontline/tableDeskBills';
import { memberTermOf, zoneStats, type Tile } from '../src/client/features/frontline/tableDeskModel';
import type { FrontdeskPendingOp } from '../src/client/features/frontdesk/pending';
import type { CheckoutCouponOption } from '../src/shared/coupons';
import type { PendingDish, TableCheckoutPreview, TableSessionDetail } from '../src/shared/dining';
import type { TableCharge } from '../src/shared/table-charges';

type Brief = NonNullable<Tile['session']>;
const brief = (id: number, p: Partial<Brief> = {}): Brief => ({
  id,
  sessionNo: `KT${id}`,
  tableId: 1,
  guests: 2,
  guestLabel: '',
  memberId: null,
  memberName: null,
  openedAt: '2026-12-03T11:00:00.000Z',
  openedByName: '演示·傅',
  amount: 3800,
  lineCount: 1,
  pendingDishes: 1,
  mergedInto: null,
  oldestWaitingAt: null,
  ...p,
});
const table = (id: number, name: string, p: Partial<Tile> = {}): Tile => ({
  id,
  name,
  area: '休闲水吧区',
  seats: 4,
  sortOrder: 0,
  active: true,
  state: 'available',
  maintenanceReason: null,
  maintenanceUntil: null,
  stateSince: null,
  session: null,
  ...p,
});
const dish = (id: number, p: Partial<PendingDish> = {}): PendingDish => ({
  id,
  billLineId: id,
  itemId: 1,
  name: `菜${id}`,
  quantity: 1,
  note: '',
  status: 'queued',
  rushCount: 0,
  createdAt: '2026-12-03T11:10:00.000Z',
  amount: 3800,
  postedBy: 1,
  postedAt: '2026-12-03T11:10:00.000Z',
  ...p,
});
const op = (p: Partial<FrontdeskPendingOp> & Pick<FrontdeskPendingOp, 'type'>): FrontdeskPendingOp => ({
  key: `k-${p.type}`,
  url: '/x',
  body: {},
  visitId: null,
  tagCodes: [],
  summary: '',
  amount: null,
  staffName: '演示·傅',
  createdAt: '2026-12-03T11:00:00.000Z',
  ...p,
});
const parkedRow = (id: number, tableName: string): ParkedBill => ({
  id,
  sessionNo: `KT${id}`,
  tableName,
  guestLabel: '王先生',
  memberName: null,
  amount: 6200,
  parkedAt: '2026-12-03T12:00:00.000Z',
  parkedByName: '演示·傅',
  reason: '低消没结清，客户经理跟进',
});
const detail = (p: Partial<TableSessionDetail>): TableSessionDetail => ({
  id: 70,
  sessionNo: 'KT70',
  status: 'open',
  tableId: 2,
  tableName: 'B01',
  area: '景观包厢',
  guests: 6,
  guestLabel: '李总',
  member: { id: 8, memberNo: 'M8', name: '李四' },
  openedAt: '2026-12-03T10:00:00.000Z',
  openedByName: '演示·傅',
  closedAt: null,
  closeReason: null,
  billId: 1,
  billNo: 'B1',
  amount: 7600,
  lines: [{ status: 'active' }, { status: 'active' }, { status: 'voided' }] as TableSessionDetail['lines'],
  pending: [
    dish(1, { quantity: 2, createdAt: '2026-12-03T10:20:00.000Z' }),
    dish(2, { hold: true, createdAt: '2026-12-03T10:05:00.000Z' }),
    dish(3, { status: 'done', createdAt: '2026-12-03T10:01:00.000Z' }),
  ],
  moves: [],
  mergedInto: null,
  merged: [],
  parkedAt: '2026-12-03T12:00:00.000Z',
  parkReason: '低消没结清',
  ...p,
});

describe('拼台、挂账的单当成一张桌（T-M1、T-M9）', () => {
  const a = table(1, 'A01', { session: brief(10), shared: [{ id: 11, sessionNo: 'KT11', guests: 3, guestLabel: '靠窗两位', amount: 5000 }] });
  const b = table(2, 'B01', { area: '景观包厢' });
  const tables = [a, b];
  const parked = [parkedRow(70, 'B01')];

  test('开台、拼台和挂账映射到看板', async ({ step }) => {
    await step('明细 → 看板上的样子：有效明细几行、还没上几份、最早一道没出餐（等叫的、出了餐的不算）', () => {
      const x = briefOf(detail({}));
      expect(x).toMatchObject({ id: 70, tableId: 2, guests: 6, memberId: 8, memberName: '李四', amount: 7600, lineCount: 2, pendingDishes: 4, mergedInto: null });
      expect(x.oldestWaitingAt).toBe('2026-12-03T10:20:00.000Z');
      expect(briefOf(detail({ pending: [], mergedInto: { sessionId: 9, tableName: 'A09' } }))).toMatchObject({ pendingDishes: 0, mergedInto: 9, oldestWaitingAt: null });
    });
    await step('主单就是看板上那一桌；拼台的另一张换上它的开台；不在了为 null，不拿主单顶上（内测复盘，2027-01-01）', () => {
      expect(billTile(a, null, parked, tables, null)).toBe(a);
      const s = billTile(a, { kind: 'shared', sessionId: 11 }, parked, tables, null)!;
      expect(s.id).toBe(1);
      expect(s.session).toMatchObject({ id: 11, sessionNo: 'KT11', guests: 3, guestLabel: '靠窗两位', amount: 5000 });
      expect(billTile(a, { kind: 'shared', sessionId: 99 }, parked, tables, null)).toBeNull();
      // 它自己成了主单的照跟；整桌都没单了的就是这张空桌
      expect(billTile(a, { kind: 'shared', sessionId: 10 }, parked, tables, null)).toBe(a);
      expect(billTile(b, { kind: 'shared', sessionId: 99 }, parked, tables, null)).toBe(b);
    });
    await step('挂账的：照原来那张桌（区域），明细取到了按明细；列表里没了为 null', () => {
      const p = billTile(null, { kind: 'parked', sessionId: 70 }, parked, tables, null)!;
      expect(p).toMatchObject({ id: 2, name: 'B01', area: '景观包厢', shared: [] });
      expect(p.session).toMatchObject({ id: 70, amount: 6200, guestLabel: '王先生' });
      expect(billTile(null, { kind: 'parked', sessionId: 70 }, parked, tables, detail({}))!.session).toMatchObject({ id: 70, guests: 6, amount: 7600, memberName: '李四' });
      expect(billTile(null, { kind: 'parked', sessionId: 71 }, parked, tables, null)).toBeNull();
      // 原来那张桌停用了（看板上没有）：照样能看、能结
      expect(billTile(null, { kind: 'parked', sessionId: 70 }, parked, [a], detail({}))).toMatchObject({ id: 2, name: 'B01', area: '景观包厢', active: false });
    });
    await step('同一张桌的几张单：主单在前；没拼台的不用切', () => {
      expect(sameTableBills(a)).toEqual([
        { id: 10, label: '散客', amount: 3800, sessionNo: 'KT10', main: true },
        { id: 11, label: '靠窗两位', amount: 5000, sessionNo: 'KT11', main: false },
      ]);
      expect(sameTableBills(table(3, 'C1', { session: brief(12) }))).toHaveLength(1);
      expect(sameTableBills(null)).toEqual([]);
    });
    await step('一次开台是哪张桌：主单、拼台的、挂账的', () => {
      expect(sessionTableName(tables, parked, 10)).toBe('A01');
      expect(sessionTableName(tables, parked, 11)).toBe('A01');
      expect(sessionTableName(tables, parked, 70)).toBe('B01');
      expect(sessionTableName(tables, parked, 5)).toBeNull();
    });
  });
});

describe('结果待确认：五类都认、横幅「去处理」回到哪（T-M21，D5）', () => {
  const a = table(1, 'A01', { session: brief(10), shared: [{ id: 11, sessionNo: 'KT11', guests: 3, guestLabel: '', amount: 0 }] });
  const d = table(3, 'D01', { state: 'dirty' });
  const tables = [a, d];
  const parked = [parkedRow(70, 'B01')];

  test('恢复入口、处理次序与返回位置', async ({ step }) => {
    await step('?resume= 只认桌台页的五类（桌台点单回点单页）', () => {
      expect(resumeHintOf(new URLSearchParams('resume=table_return&s=70'))).toEqual({ type: 'table_return', t: null, s: 70 });
      expect(resumeHintOf(new URLSearchParams('resume=table_open&t=3'))).toEqual({ type: 'table_open', t: 3, s: null });
      expect(resumeHintOf(new URLSearchParams('resume=table_post&s=10'))).toBeNull();
      expect(resumeHintOf(new URLSearchParams('zone=散桌'))).toBeNull();
    });
    await step('看板上的桌、拼台的单、挂账的单上的那一笔：开台 / 改状态按桌台，结账 / 并台 / 返台按开台或「桌 A01」', () => {
      const list = [op({ type: 'checkin' }), op({ type: 'table_open', tableId: 99 }), op({ type: 'table_return', sessionIds: [70], tagCodes: ['这一桌'] })];
      expect(pendingOnPage(list, tables, parked, null)?.type).toBe('table_return');
      expect(pendingOnPage([op({ type: 'table_state', tableId: 3 })], tables, [], null)?.type).toBe('table_state');
      expect(pendingOnPage([op({ type: 'table_checkout', sessionIds: [11] })], tables, [], null)?.type).toBe('table_checkout');
      expect(pendingOnPage([op({ type: 'table_merge', sessionIds: [404], tagCodes: ['桌 A01'] })], tables, [], null)?.type).toBe('table_merge');
      // 已结账的单返台：那次开台不在看板上，按「桌 D01」认
      expect(pendingOnPage([op({ type: 'table_return', sessionIds: [404], tagCodes: ['桌 D01'] })], tables, [], null)?.type).toBe('table_return');
      expect(pendingOnPage([op({ type: 'table_open', tableId: 99 }), op({ type: 'table_post', sessionIds: [10] })], tables, parked, null)).toBeNull();
    });
    await step('横幅点的那一笔先处理，桌不在这一页也认', () => {
      const far = op({ type: 'table_return', key: 'far', sessionIds: [404], tagCodes: ['桌 E09'] });
      const near = op({ type: 'table_open', key: 'near', tableId: 3 });
      expect(pendingOnPage([near, far], tables, parked, { type: 'table_return', t: null, s: 404 })?.key).toBe('far');
      expect(pendingOnPage([near, far], tables, parked, null)?.key).toBe('near');
      expect(matchesHint(near, { type: 'table_open', t: 3, s: null })).toBe(true);
      expect(matchesHint(near, { type: 'table_state', t: 3, s: null })).toBe(false);
      expect(matchesHint(far, { type: 'table_return', t: null, s: 405 })).toBe(false);
    });
    await step('回到哪：开台 / 改状态那张桌；结账、并台那一桌（拼台的选那张单）；返台挂账的那张单，已结账的按桌号找', () => {
      expect(resumeTarget({ type: 'table_state', t: 3, s: null }, tables, parked, [])).toEqual({ tableId: 3, bill: null });
      expect(resumeTarget({ type: 'table_open', t: 99, s: null }, tables, parked, [])).toBeNull();
      expect(resumeTarget({ type: 'table_checkout', t: null, s: 10 }, tables, parked, [])).toEqual({ tableId: 1, bill: null });
      expect(resumeTarget({ type: 'table_merge', t: null, s: 11 }, tables, parked, [])).toEqual({ tableId: 1, bill: { kind: 'shared', sessionId: 11 } });
      expect(resumeTarget({ type: 'table_return', t: null, s: 70 }, tables, parked, [])).toEqual({ tableId: null, bill: { kind: 'parked', sessionId: 70 } });
      const settled = op({ type: 'table_return', sessionIds: [404], tagCodes: ['桌 D01'] });
      expect(resumeTarget({ type: 'table_return', t: null, s: 404 }, tables, parked, [settled])).toEqual({ tableId: 3, bill: null });
      expect(resumeTarget({ type: 'table_return', t: null, s: 405 }, tables, parked, [settled])).toBeNull();
    });
    await step('收银台跳过来的：?bill=开台号选那张单（并进别桌的选主台，挂账的选那张单），?pick=桌台号选那张桌；已经结掉的为 null', () => {
      const go = (q: string, list: readonly Tile[] = tables) => jumpTarget(new URLSearchParams(q), list, parked);
      expect(go('bill=10')).toEqual({ tableId: 1, bill: null });
      expect(go('bill=11')).toEqual({ tableId: 1, bill: { kind: 'shared', sessionId: 11 } });
      expect(go('bill=70')).toEqual({ tableId: null, bill: { kind: 'parked', sessionId: 70 } });
      expect(go('bill=404')).toBeNull();
      expect(go('pick=3')).toEqual({ tableId: 3, bill: null });
      expect(go('pick=99')).toBeNull();
      const merged = [table(1, 'A01', { session: brief(10) }), table(2, 'A02', { session: brief(20, { mergedInto: 10 }) })];
      expect(go('bill=20', merged)).toEqual({ tableId: 1, bill: null });
    });
  });
});

test('单道菜的标记（T-M10–T-M12、T-M20，照旧版 DishFlags.tsx）', async ({ step }) => {
  await step('还没做的：等叫、加急、打包；等叫着的变起菜', () => {
    expect(markOptions(dish(1), []).map((o) => [o.label, o.patch])).toEqual([
      ['等叫', { hold: true }],
      ['加急', { urgent: true }],
      ['打包', { takeaway: true }],
    ]);
    const held = markOptions(dish(1, { hold: true, urgent: true, takeaway: true }), []);
    expect(held.map((o) => [o.label, o.patch, o.done])).toEqual([
      ['起菜', { hold: false }, '菜1 已起菜'],
      ['取消加急', { urgent: false }, '菜1 取消加急'],
      ['不打包', { takeaway: false }, '菜1 不打包'],
    ]);
  });
  await step('在做的不能等叫；出了餐的只能打包', () => {
    expect(markOptions(dish(1, { status: 'cooking' }), []).map((o) => o.label)).toEqual(['加急', '打包']);
    expect(markOptions(dish(1, { status: 'done' }), []).map((o) => o.label)).toEqual(['打包']);
    expect(markOptions(undefined, [])).toEqual([]);
  });
  await step('还没做的两道以上：整单等叫；都等叫着的是整单起菜', () => {
    const list = [dish(1), dish(2, { hold: true }), dish(3, { status: 'cooking' })];
    expect(markOptions(undefined, list)).toEqual([{ label: '整单等叫', sub: '这张单还没开始做的 2 道', ids: [1, 2], patch: { hold: true }, done: '整单等叫' }]);
    expect(markOptions(undefined, [dish(1, { hold: true }), dish(2, { hold: true })])[0]).toMatchObject({ label: '整单起菜', ids: [1, 2], patch: { hold: false } });
    expect(markOptions(undefined, [dish(1), dish(3, { status: 'done' })])).toEqual([]);
  });
  await step('套餐里单独出的还有没开始做的：多一项「套餐里的一道」，带上能标的子项单（包房套餐拆分等叫，2026-12-12 RS4）', () => {
    const part = (id: number, status: 'queued' | 'cooking' | 'done', hold = false) => ({ id, itemId: id, name: `子${id}`, quantity: 1, status, hold });
    const set = dish(1, { status: 'cooking', parts: [part(11, 'queued', true), part(12, 'cooking'), part(13, 'queued')] });
    expect(markOptions(set, []).at(-1)).toMatchObject({ label: '套餐里的一道：等叫 / 起菜', ids: [11, 13], parts: true });
    expect(markOptions(dish(1, { parts: [part(12, 'done')] }), []).some((o) => o.parts)).toBe(false);
    expect(markOptions(dish(1, { parts: null }), []).some((o) => o.parts)).toBe(false);
  });
});

describe('结账：服务费、房费、低消说明（T-M18）；合并结账（T-M15）；券（T-M16）', () => {
  const charge = (p: Partial<TableCharge>): TableCharge => ({
    tableName: '',
    subtotal: 0,
    minSpend: 0,
    serviceFeeBp: 0,
    serviceFee: 0,
    shortfall: 0,
    previousCharges: 0,
    roomFee: 0,
    roomTypeName: null,
    minSpendFrom: 'none',
    serviceFeeFrom: 'store',
    ...p,
  });
  const sess = (tableName: string, amount: number, c: Partial<TableCharge>, mergedInto: number | null = null) =>
    ({ tableName, amount, charge: charge({ tableName, subtotal: amount, ...c }), mergedInto }) as TableCheckoutPreview['sessions'][number];

  it('每桌一行：菜钱、服务费按没赠送没退的菜算、只收房费的房型、低消 / 中消还差多少', () => {
    expect(
      chargeLines({
        sessions: [
          sess('B01', 3800, { minSpend: 10000, shortfall: 6200, serviceFeeBp: 1000, serviceFee: 380, roomTypeName: '豪华包', minSpendFrom: 'room_type' }),
          sess('B02', 12000, { minSpend: 8000, minSpendFrom: 'mid', roomTypeName: '小包' }, 1),
          sess('C1', 3800, { roomFee: 5000, roomTypeName: '茶室' }),
          sess('C2', 3800, {}),
        ],
      }),
    ).toEqual([
      'B01：菜 ¥38.00 · 服务费 10%（按没赠送、没退的菜算）¥3.80 · 豪华包 · 低消 ¥100.00，还差 ¥62.00',
      'B02（并台）：菜 ¥120.00 · 小包 · 中消 ¥80.00，已达到',
      'C1：菜 ¥38.00 · 房费（茶室，只收房费） ¥50.00',
      'C2：菜 ¥38.00',
    ]);
  });

  const self = table(1, 'C1', { session: brief(10) });
  const tables = [
    self,
    table(2, 'C2', { session: brief(20) }),
    table(3, 'C3', { session: brief(30, { mergedInto: 20 }) }),
    table(4, 'C4'),
    table(5, 'T1', { area: '散桌', session: brief(50) }),
    table(6, 'B1', { session: brief(60, { kind: 'buffet' }) }),
    table(7, 'P1', { session: brief(70, { kind: 'tag' }) }),
    ...Array.from({ length: 9 }, (_, i) => table(10 + i, `X${i}`, { session: brief(100 + i) })),
  ];
  test('合并桌号、结账校验与用券顺序', async ({ step }) => {
    await step('合并结账敲的桌号：空格、逗号、顿号、加号隔开；附台照选；自己那桌、重复的不算', () => {
      expect(pickTables('c2 C3', tables, self)).toEqual({ ids: [20, 30], problem: null });
      expect(pickTables('C2，C2、C1+X0', tables, self)).toEqual({ ids: [20, 100], problem: null });
    });
    await step('不对的写第一处：没有这张桌、没在用餐、不在桌台结账的（自助桌、平板开的台）、只敲了自己、超过 10 桌', () => {
      expect(pickTables('', tables, self).problem).toBe('敲要一起结的桌号');
      expect(pickTables('C2 Z9', tables, self).problem).toBe('没有「Z9」这张桌');
      expect(pickTables('C4', tables, self).problem).toBe('C4 没有在用餐');
      // 散桌和水吧区现在都在桌台结账：能一起结（2026-12-31 试营业前排查 dining-1）
      expect(pickTables('T1', tables, self)).toEqual({ ids: [50], problem: null });
      expect(pickTables('B1', tables, self).problem).toBe('B1 是自助桌，不用结账');
      expect(pickTables('P1', tables, self).problem).toBe('P1 是平板开的台，菜记在客人手牌上、离店时在前台一起结');
      expect(pickTables('C1', tables, self).problem).toBe('敲另外几桌（不用敲 C1）');
      expect(pickTables('C2 X0 X1 X2 X3 X4 X5 X6 X7', tables, self)).toEqual({ ids: [20, 100, 101, 102, 103, 104, 105, 106, 107], problem: null });
      expect(pickTables('C2 X0 X1 X2 X3 X4 X5 X6 X7 X8', tables, self).problem).toBe('一次最多结 10 桌');
    });
    await step('券：能用的在前（写抵多少、谁的、到哪天），不能用的写原因；选项的值是券码', () => {
      const c = (p: Partial<CheckoutCouponOption>): CheckoutCouponOption => ({
        couponId: 1,
        code: 'AAAABBBBCCCC',
        templateName: '代金券',
        summary: '',
        memberId: null,
        memberName: null,
        validTo: '2026-12-31',
        usable: true,
        amount: 2000,
        reason: null,
        gift: null,
        ...p,
      });
      expect(couponChoices([c({ code: 'X', usable: false, reason: '没到使用门槛' }), c({ memberName: '李四' }), c({ code: 'Y', usable: false })])).toEqual([
        { label: '代金券', sub: '抵 ¥20.00 · 会员 李四 · 到 2026-12-31', value: 'AAAABBBBCCCC' },
        { label: '代金券', sub: '不能用：没到使用门槛', value: 'X' },
        { label: '代金券', sub: '不能用：这张券现在不能用', value: 'Y' },
      ]);
    });
  });
});

describe('分区写空闲、待清台、维修各几桌（T-M24，照旧版分区卡片）', () => {
  it('没在用餐的按桌台状态数', () => {
    const z = zoneStats([
      table(1, 'A', { session: brief(1, { guests: 3, pendingDishes: 2, amount: 3800 }) }),
      table(2, 'B'),
      table(3, 'C', { state: 'dirty' }),
      table(4, 'D', { state: 'maintenance' }),
    ]);
    expect(z).toEqual({ busy: 1, guests: 3, pending: 2, amount: 3800, free: 1, dirty: 1, fix: 1 });
  });
});

test('F5 会员那一问：会员码、手机号 / 会员号、称呼（T-M27，照旧版查找框的 memberCodeOf）', async ({ step }) => {
  await step('扫进来的会员码：16 位 8 开头、19 位 9 开头，空格横线不算', () => {
    expect(memberTermOf('8000123456789012')).toEqual({ kind: 'code', code: '8000123456789012' });
    expect(memberTermOf(' 9000000123 456-789-012 ')).toEqual({ kind: 'code', code: '9000000123456789012' });
  });
  await step('不是会员码的：手机号、后四位、会员号去查会员；位数不对、开头不对的不当会员码', () => {
    expect(memberTermOf('13800138000')).toEqual({ kind: 'search', q: '13800138000' });
    expect(memberTermOf('0012')).toEqual({ kind: 'search', q: '0012' });
    expect(memberTermOf('M10023')).toEqual({ kind: 'search', q: 'M10023' });
    // 16 位但 7 开头、17 位 8 开头：不是会员码，也不是手机号、会员号，当称呼
    expect(memberTermOf('7000123456789012')).toEqual({ kind: 'label', label: '7000123456789012' });
    expect(memberTermOf('80001234567890123')).toEqual({ kind: 'label', label: '8000123456789012' });
  });
  await step('别的当称呼（最多 16 个字）；空着为不改', () => {
    expect(memberTermOf('王先生')).toEqual({ kind: 'label', label: '王先生' });
    expect(memberTermOf('一二三四五六七八九十一二三四五六七')).toEqual({ kind: 'label', label: '一二三四五六七八九十一二三四五六' });
    expect(memberTermOf('   ')).toBeNull();
  });
});
