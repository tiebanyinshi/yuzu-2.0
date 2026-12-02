// 前端线第三波 · 桌台新版（docs/FRONTLINE_TABLES.md）的纯逻辑：桌的状态、分区的结账方式、主牌、找桌、菜的出品状态、退菜分级、预计恢复时间。
import { describe, expect, it } from 'vitest';
import {
  asTagCode,
  lineState,
  mainTagLabel,
  mainTagOf,
  mainTagProblem,
  matchTable,
  notOut,
  parseUntil,
  payModeOf,
  reasonProblem,
  strictEnter,
  tableOfGroupTag,
  tableOfTag,
  tileState,
  untilChoices,
  voidTier,
  zonesOf,
  type Line,
  type Tile,
} from '../src/client/features/frontline/tableDeskModel';
import type { PendingDish } from '../src/shared/dining';

const NOW = new Date('2026-12-01T12:00:00+08:00').getTime();
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

function tile(p: Partial<Tile> & { name: string }): Tile {
  return { id: 1, area: '散桌', seats: 4, sortOrder: 0, active: true, state: 'available', maintenanceReason: null, maintenanceUntil: null, stateSince: null, session: null, ...p };
}
function session(p: Partial<NonNullable<Tile['session']>> = {}): NonNullable<Tile['session']> {
  return {
    id: 9,
    sessionNo: 'KT1',
    tableId: 1,
    guests: 2,
    guestLabel: '',
    memberId: null,
    memberName: null,
    openedAt: minsAgo(30),
    openedByName: '演示·傅',
    amount: 0,
    lineCount: 0,
    pendingDishes: 0,
    mergedInto: null,
    oldestWaitingAt: null,
    ...p,
  };
}
function line(p: Partial<Line> = {}): Line {
  return {
    id: 1,
    source: 'dining',
    itemId: 1,
    tier: null,
    name: '小炒黑猪肉',
    unitPrice: 8800,
    quantity: 1,
    amount: 8800,
    status: 'active',
    postKey: 'k',
    businessDate: '2026-12-01',
    postedById: 1,
    postedByName: '演示·傅',
    postedAt: minsAgo(20),
    voidReason: null,
    voidedByName: null,
    voidedAt: null,
    backfill: null,
    technician: null,
    kitchen: { status: 'queued', note: '', orderNo: 'CD1' },
    sessionId: null,
    ...p,
  };
}
function pending(p: Partial<PendingDish> = {}): PendingDish {
  return { id: 5, billLineId: 1, itemId: 1, name: '小炒黑猪肉', quantity: 1, note: '', status: 'queued', rushCount: 0, createdAt: minsAgo(20), amount: 8800, postedBy: 1, postedAt: minsAgo(20), ...p };
}

describe('桌的状态（需求方第 5 条 A：待催一个数）', () => {
  it('空闲、待清台、维修中按桌台状态', () => {
    expect(tileState(tile({ name: 'A01' }), NOW, 15)).toBe('free');
    expect(tileState(tile({ name: 'A01', state: 'dirty' }), NOW, 15)).toBe('dirty');
    expect(tileState(tile({ name: 'A01', state: 'maintenance' }), NOW, 15)).toBe('fix');
  });
  it('开着的：没点菜待点菜；最早一道没出餐的等够分钟数待催；否则用餐中', () => {
    expect(tileState(tile({ name: 'A01', session: session() }), NOW, 15)).toBe('open');
    expect(tileState(tile({ name: 'A01', session: session({ lineCount: 2, oldestWaitingAt: minsAgo(10) }) }), NOW, 15)).toBe('eat');
    expect(tileState(tile({ name: 'A01', session: session({ lineCount: 2, oldestWaitingAt: minsAgo(15) }) }), NOW, 15)).toBe('late');
  });
});

describe('分区的结账方式（需求方第 1 条 A）与分区', () => {
  it('散桌、景观包厢挂手牌，其余桌台结账', () => {
    expect(payModeOf('散桌')).toBe('tag');
    expect(payModeOf('景观包厢')).toBe('tag');
    expect(payModeOf('休闲水吧区')).toBe('bill');
    expect(payModeOf('')).toBe('bill');
  });
  it('柚子的四个分区在前（没桌的不列），别的区域跟在后面', () => {
    const z = zonesOf([tile({ name: 'X1', area: '露台' }), tile({ name: 'A01', area: '散桌' }), tile({ name: 'C01', area: '休闲水吧区' }), tile({ name: 'N1', area: '' })]);
    expect(z.map((x) => x.label)).toEqual(['散桌', '休闲水吧区', '露台', '未分区']);
  });
});

describe('主牌（写在称呼里）与找桌', () => {
  it('称呼「主牌 A8061」认得出，别的称呼不算', () => {
    expect(mainTagOf(mainTagLabel('A8061'))).toBe('A8061');
    expect(mainTagOf('王先生')).toBeNull();
    expect(mainTagOf(null)).toBeNull();
  });
  it('按主牌找桌（拼台的单也认）', () => {
    const tables = [
      tile({ name: 'A01', session: session({ guestLabel: '主牌 A8061' }) }),
      tile({ name: 'A02', session: session(), shared: [{ id: 3, sessionNo: 'KT3', guests: 2, guestLabel: '主牌 A8099', amount: 0 }] }),
    ];
    expect(tableOfTag(tables, 'A8061')?.name).toBe('A01');
    expect(tableOfTag(tables, 'A8099')?.name).toBe('A02');
    expect(tableOfTag(tables, 'A8000')).toBeNull();
  });
  it('桌号不分大小写、全角也认；牌号按牌号的格式', () => {
    const tables = [tile({ name: 'A03' })];
    expect(matchTable('a03', tables)?.name).toBe('A03');
    expect(matchTable('Ａ０３', tables)?.name).toBe('A03');
    expect(matchTable('A04', tables)).toBeNull();
    expect(asTagCode('a8061')).toBe('A8061');
  });
  it('当主牌要有在店的客人', () => {
    expect(mainTagProblem({ state: 'in_use', tag: { code: 'A8061' } })).toBeNull();
    expect(mainTagProblem({ state: 'free', tag: { code: 'A8072' } })).toContain('没有在店的客人，不能当主牌');
    expect(mainTagProblem({ state: 'inactive', tag: { code: 'A8072' } })).toContain('已停用');
  });
});

describe('菜的出品状态', () => {
  it('等叫、待做 / 在做 N 分钟（超过待催分钟标红）、已出餐待上、已上 x/y', () => {
    expect(lineState(line(), pending({ hold: true }), false, NOW, 15)).toEqual({ text: '等叫', tone: 'hold' });
    expect(lineState(line(), pending({ createdAt: minsAgo(5) }), false, NOW, 15)).toEqual({ text: '待做 5 分钟', tone: 'wait' });
    expect(lineState(line(), pending({ status: 'cooking', createdAt: minsAgo(26) }), false, NOW, 15)).toEqual({ text: '在做 26 分钟', tone: 'late' });
    expect(lineState(line(), pending({ status: 'done', quantity: 2 }), false, NOW, 15).text).toBe('已出餐，待上');
    expect(lineState(line(), pending({ status: 'done', quantity: 3, servedQty: 1 }), false, NOW, 15).text).toBe('已上 1/3');
    expect(lineState(line({ kitchen: { status: 'served', note: '', orderNo: 'CD1' } }), undefined, false, NOW, 15).text).toBe('已上');
  });
  it('水吧的写排队中、制作中、待取餐、已取；退了的写已退，赠送的写赠送', () => {
    expect(lineState(line(), pending({ createdAt: minsAgo(2) }), true, NOW, 15).text).toBe('排队中 2 分钟');
    expect(lineState(line(), pending({ status: 'cooking', createdAt: minsAgo(3) }), true, NOW, 15).text).toBe('制作中 3 分钟');
    expect(lineState(line(), pending({ status: 'done' }), true, NOW, 15).text).toBe('待取餐');
    expect(lineState(line({ kitchen: { status: 'served', note: '', orderNo: 'CD1' } }), undefined, true, NOW, 15).text).toBe('已取');
    expect(lineState(line({ status: 'voided', voidReason: '上错菜' }), undefined, false, NOW, 15).text).toBe('已退');
    expect(lineState(line({ status: 'voided', voidReason: '赠送：生日' }), undefined, false, NOW, 15).text).toBe('赠送');
  });
  it('还没出品：等叫、待做、在做', () => {
    expect(notOut(line(), pending())).toBe(true);
    expect(notOut(line(), pending({ status: 'cooking' }))).toBe(true);
    expect(notOut(line(), pending({ status: 'done' }))).toBe(false);
    expect(notOut(line({ kitchen: { status: 'served', note: '', orderNo: 'CD1' } }), undefined)).toBe(false);
  });
});

describe('退菜分级（照柚子：小额直接退、能更正的、自己点的、其余当场授权）', () => {
  const rules = { voidFreeCents: 5000 };
  it('分级', () => {
    expect(voidTier(rules, 5000, { correct: false, mine: false })).toBe('small');
    expect(voidTier(rules, 5001, { correct: true, mine: false })).toBe('correct');
    expect(voidTier(rules, 5001, { correct: false, mine: true })).toBe('mine');
    expect(voidTier(rules, 5001, { correct: false, mine: false })).toBe('grant');
    expect(voidTier({ voidFreeCents: 0 }, 100, { correct: false, mine: false })).toBe('grant');
  });
});

describe('维修的预计恢复时间（需求方第 7 条 A：必填、给快捷项）', () => {
  it('快捷项过了的不给', () => {
    expect(untilChoices(new Date(2026, 11, 1, 19, 0).getTime()).map((c) => c.label)).toEqual(['明天 10:00', '明天 18:00']);
  });
  it('敲的：时刻、今天 / 明天、几小时；看不懂的为 null', () => {
    const base = new Date(2026, 11, 1, 12, 0).getTime();
    expect(parseUntil('2 小时', base)?.getTime()).toBe(base + 2 * 3_600_000);
    expect(parseUntil('明天 9:00', base)?.getDate()).toBe(2);
    expect(parseUntil('18:30', base)?.toTimeString().slice(0, 5)).toBe('18:30');
    // 没写哪天、已经过了的时刻算明天
    expect(parseUntil('9:00', base)?.getDate()).toBe(2);
    expect(parseUntil('后天中午', base)).toBeNull();
    expect(parseUntil('9', base)).toBeNull();
  });
});

describe('原因、预计恢复时间这几问的回车（审稿：空着回车不默认选第 1 项、人手敲 18:30 不被「1」选走）', () => {
  const opts = [{ value: 'a' }, { value: 'b' }, { value: 'c' }];
  it('原因必填：空着回车提示、不提交；↑↓ 动过的选高亮那一项；敲了字就用敲的', () => {
    expect(strictEnter('reason', '', -1, opts)).toEqual({ kind: 'hint', text: '写原因：按数字键选，或敲至少 2 个字' });
    expect(strictEnter('reason', '  ', -1, opts).kind).toBe('hint');
    expect(strictEnter('reason', '', 1, opts)).toEqual({ kind: 'pick', value: 'b' });
    expect(strictEnter('reason', '客人换座', -1, opts)).toEqual({ kind: 'text' });
  });
  it('预计恢复时间：框里只有一个 1–n 才算快捷项，别的照敲的时间；空着回车提示', () => {
    expect(strictEnter('until', '1', -1, opts)).toEqual({ kind: 'pick', value: 'a' });
    expect(strictEnter('until', '３', -1, opts)).toEqual({ kind: 'pick', value: 'c' });
    expect(strictEnter('until', '18:30', -1, opts)).toEqual({ kind: 'text' });
    expect(strictEnter('until', '2 小时', -1, opts)).toEqual({ kind: 'text' });
    expect(strictEnter('until', '5', -1, opts)).toEqual({ kind: 'text' });
    expect(strictEnter('until', '', -1, opts)).toEqual({ kind: 'hint', text: '预计恢复时间要填：按 1–3 再回车选，或敲时间（例如 18:30、2 小时）' });
    expect(strictEnter('until', '', 2, opts)).toEqual({ kind: 'pick', value: 'c' });
  });
  it('选填（桌台备注）：空着回车跳过', () => {
    expect(strictEnter('optional', '', -1, opts, '')).toEqual({ kind: 'pick', value: '' });
  });
  it('原因至少 2 个字，光是数字不算', () => {
    expect(reasonProblem('坏')).not.toBeNull();
    expect(reasonProblem('12')).not.toBeNull();
    expect(reasonProblem('桌椅坏了')).toBeNull();
  });
});

describe('同组的牌认桌（前台看板的同行组）', () => {
  const tables = [tile({ name: 'A01', session: session({ guestLabel: '主牌 A8061' }) }), tile({ name: 'A02', id: 2 })];
  const board = {
    tags: [
      { code: 'A8061', visit: { groupId: 7 } },
      { code: 'A8062', visit: { groupId: 7 } },
      { code: 'A8070', visit: { groupId: null } },
      { code: 'A8071', visit: { groupId: 8 } },
      { code: 'A8072', visit: null },
    ],
  };
  it('同组的牌找到主牌那桌', () => {
    expect(tableOfGroupTag(tables, board, 'A8062')).toEqual({ table: tables[0], main: 'A8061' });
  });
  it('没有同行组、同组没人当主牌、空牌的为 null', () => {
    expect(tableOfGroupTag(tables, board, 'A8070')).toBeNull();
    expect(tableOfGroupTag(tables, board, 'A8071')).toBeNull();
    expect(tableOfGroupTag(tables, board, 'A8072')).toBeNull();
    expect(tableOfGroupTag(tables, board, 'A9999')).toBeNull();
  });
});
