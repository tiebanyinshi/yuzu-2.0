// 前端线第三波 · 桌台新版（docs/FRONTLINE_TABLES.md）的纯逻辑：桌的状态、分区的结账方式、主牌、找桌、菜的出品状态、退菜分级、预计恢复时间。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { buildTableDetailView } from '../src/client/features/frontline/tableDeskDetail';
import {
  asTagCode,
  lineState,
  mainTagLabel,
  mainTagOf,
  mainTagProblem,
  matchesTileFilter,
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

test('桌的状态（需求方第 5 条 A：待催一个数）', async ({ step }) => {
  await step('空闲、待清台、维修中按桌台状态', () => {
    expect(tileState(tile({ name: 'A01' }), NOW, 15)).toBe('free');
    expect(tileState(tile({ name: 'A01', state: 'dirty' }), NOW, 15)).toBe('dirty');
    expect(tileState(tile({ name: 'A01', state: 'maintenance' }), NOW, 15)).toBe('fix');
  });
  await step('开着的：没点菜待点菜；最早一道没出餐的等够分钟数待催；否则用餐中', () => {
    expect(tileState(tile({ name: 'A01', session: session() }), NOW, 15)).toBe('open');
    expect(tileState(tile({ name: 'A01', session: session({ lineCount: 2, oldestWaitingAt: minsAgo(10) }) }), NOW, 15)).toBe('eat');
    expect(tileState(tile({ name: 'A01', session: session({ lineCount: 2, oldestWaitingAt: minsAgo(15) }) }), NOW, 15)).toBe('late');
  });
  await step('看板状态筛选：all 放行全部，busy 只匹配在用三态，单态精确匹配', () => {
    expect(matchesTileFilter('free', 'all')).toBe(true);
    expect(matchesTileFilter('open', 'busy')).toBe(true);
    expect(matchesTileFilter('eat', 'busy')).toBe(true);
    expect(matchesTileFilter('late', 'busy')).toBe(true);
    expect(matchesTileFilter('free', 'busy')).toBe(false);
    expect(matchesTileFilter('dirty', 'busy')).toBe(false);
    expect(matchesTileFilter('fix', 'fix')).toBe(true);
    expect(matchesTileFilter('dirty', 'fix')).toBe(false);
  });
});

test('分区的结账方式（需求方第 1 条 A）与分区', async ({ step }) => {
  await step('散桌、景观包厢挂手牌，其余桌台结账', () => {
    expect(payModeOf('散桌')).toBe('tag');
    expect(payModeOf('景观包厢')).toBe('tag');
    expect(payModeOf('休闲水吧区')).toBe('bill');
    expect(payModeOf('')).toBe('bill');
  });
  await step('柚子的四个分区在前（没桌的不列），别的区域跟在后面', () => {
    const z = zonesOf([tile({ name: 'X1', area: '露台' }), tile({ name: 'A01', area: '散桌' }), tile({ name: 'C01', area: '休闲水吧区' }), tile({ name: 'N1', area: '' })]);
    expect(z.map((x) => x.label)).toEqual(['散桌', '休闲水吧区', '露台', '未分区']);
  });
});

test('主牌（写在称呼里）与找桌', async ({ step }) => {
  await step('称呼「主牌 A8061」认得出，别的称呼不算', () => {
    expect(mainTagOf(mainTagLabel('A8061'))).toBe('A8061');
    expect(mainTagOf('王先生')).toBeNull();
    expect(mainTagOf(null)).toBeNull();
  });
  await step('按主牌找桌（拼台的单也认）', () => {
    const tables = [
      tile({ name: 'A01', session: session({ guestLabel: '主牌 A8061' }) }),
      tile({ name: 'A02', session: session(), shared: [{ id: 3, sessionNo: 'KT3', guests: 2, guestLabel: '主牌 A8099', amount: 0 }] }),
    ];
    expect(tableOfTag(tables, 'A8061')?.name).toBe('A01');
    expect(tableOfTag(tables, 'A8099')?.name).toBe('A02');
    expect(tableOfTag(tables, 'A8000')).toBeNull();
  });
  await step('桌号不分大小写、全角也认；牌号按牌号的格式', () => {
    const tables = [tile({ name: 'A03' })];
    expect(matchTable('a03', tables)?.name).toBe('A03');
    expect(matchTable('Ａ０３', tables)?.name).toBe('A03');
    expect(matchTable('A04', tables)).toBeNull();
    expect(asTagCode('a8061')).toBe('A8061');
  });
  await step('当主牌要有在店的客人', () => {
    expect(mainTagProblem({ state: 'in_use', tag: { code: 'A8061' } })).toBeNull();
    expect(mainTagProblem({ state: 'free', tag: { code: 'A8072' } })).toContain('没有在店的客人，不能当主牌');
    expect(mainTagProblem({ state: 'inactive', tag: { code: 'A8072' } })).toContain('已停用');
  });
});

test('菜的出品状态', async ({ step }) => {
  await step('等叫、待做 / 在做 N 分钟（超过待催分钟标红）、已出餐待上、已上 x/y', () => {
    expect(lineState(line(), pending({ hold: true }), false, NOW, 15)).toEqual({ text: '等叫', tone: 'hold' });
    expect(lineState(line(), pending({ createdAt: minsAgo(5) }), false, NOW, 15)).toEqual({ text: '待做 5 分钟', tone: 'wait' });
    expect(lineState(line(), pending({ status: 'cooking', createdAt: minsAgo(26) }), false, NOW, 15)).toEqual({ text: '在做 26 分钟', tone: 'late' });
    expect(lineState(line(), pending({ status: 'done', quantity: 2 }), false, NOW, 15).text).toBe('已出餐，待上');
    expect(lineState(line(), pending({ status: 'done', quantity: 3, servedQty: 1 }), false, NOW, 15).text).toBe('已上 1/3');
    expect(lineState(line({ kitchen: { status: 'served', note: '', orderNo: 'CD1' } }), undefined, false, NOW, 15).text).toBe('已上');
  });
  await step('水吧的写排队中、制作中、待取餐、已取；退了的写已退，赠送的写赠送', () => {
    expect(lineState(line(), pending({ createdAt: minsAgo(2) }), true, NOW, 15).text).toBe('排队中 2 分钟');
    expect(lineState(line(), pending({ status: 'cooking', createdAt: minsAgo(3) }), true, NOW, 15).text).toBe('制作中 3 分钟');
    expect(lineState(line(), pending({ status: 'done' }), true, NOW, 15).text).toBe('待取餐');
    expect(lineState(line({ kitchen: { status: 'served', note: '', orderNo: 'CD1' } }), undefined, true, NOW, 15).text).toBe('已取');
    expect(lineState(line({ status: 'voided', voidReason: '上错菜' }), undefined, false, NOW, 15).text).toBe('已退');
    expect(lineState(line({ status: 'voided', voidReason: '赠送：生日' }), undefined, false, NOW, 15).text).toBe('赠送');
  });
  await step('还没出品：等叫、待做、在做', () => {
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
  // 门店时区（北京时间）；用例进程是 UTC（tests/app-only-env.ts），今天、明天、钟点要按传进去的门店时区算
  const TZ = 'Asia/Shanghai';
  const bj = (iso: string) => new Date(`${iso}+08:00`).getTime();
  test('快捷时间和手填时刻按门店日期计算', async ({ step }) => {
    await step('快捷项过了的不给', () => {
      expect(untilChoices(bj('2026-12-01T19:00'), TZ).map((c) => c.label)).toEqual(['明天 10:00', '明天 18:00']);
      expect(untilChoices(bj('2026-12-01T19:00'), TZ)[0]!.at.getTime()).toBe(bj('2026-12-02T10:00'));
      // 北京时间凌晨 1 点（UTC 还是前一天）：「今天 18:00」是当天的 18 点
      expect(untilChoices(bj('2026-12-02T01:00'), TZ)[0]!.at.getTime()).toBe(bj('2026-12-02T18:00'));
    });
    await step('敲的：时刻、今天 / 明天、几小时；看不懂的为 null', () => {
      const base = bj('2026-12-01T12:00');
      expect(parseUntil('2 小时', base, TZ)?.getTime()).toBe(base + 2 * 3_600_000);
      expect(parseUntil('明天 9:00', base, TZ)?.getTime()).toBe(bj('2026-12-02T09:00'));
      expect(parseUntil('18:30', base, TZ)?.getTime()).toBe(bj('2026-12-01T18:30'));
      // 没写哪天、已经过了的时刻算明天
      expect(parseUntil('9:00', base, TZ)?.getTime()).toBe(bj('2026-12-02T09:00'));
      expect(parseUntil('后天中午', base, TZ)).toBeNull();
      expect(parseUntil('9', base, TZ)).toBeNull();
    });
  });
});

describe('原因、预计恢复时间这几问的回车（审稿：空着回车不默认选第 1 项、人手敲 18:30 不被「1」选走）', () => {
  const opts = [{ value: 'a' }, { value: 'b' }, { value: 'c' }];
  test('快捷时间和手填时刻按门店日期计算', async ({ step }) => {
    await step('原因必填：空着回车提示、不提交；↑↓ 动过的选高亮那一项；敲了字就用敲的', () => {
      expect(strictEnter('reason', '', -1, opts)).toEqual({ kind: 'hint', text: '写原因：按数字键选，或敲至少 2 个字' });
      expect(strictEnter('reason', '  ', -1, opts).kind).toBe('hint');
      expect(strictEnter('reason', '', 1, opts)).toEqual({ kind: 'pick', value: 'b' });
      expect(strictEnter('reason', '客人换座', -1, opts)).toEqual({ kind: 'text' });
    });
    await step('预计恢复时间：框里只有一个 1–n 才算快捷项，别的照敲的时间；空着回车提示', () => {
      expect(strictEnter('until', '1', -1, opts)).toEqual({ kind: 'pick', value: 'a' });
      expect(strictEnter('until', '３', -1, opts)).toEqual({ kind: 'pick', value: 'c' });
      expect(strictEnter('until', '18:30', -1, opts)).toEqual({ kind: 'text' });
      expect(strictEnter('until', '2 小时', -1, opts)).toEqual({ kind: 'text' });
      expect(strictEnter('until', '5', -1, opts)).toEqual({ kind: 'text' });
      expect(strictEnter('until', '', -1, opts)).toEqual({ kind: 'hint', text: '预计恢复时间要填：按 1–3 再回车选，或敲时间（例如 18:30、2 小时）' });
      expect(strictEnter('until', '', 2, opts)).toEqual({ kind: 'pick', value: 'c' });
    });
    await step('选填（桌台备注）：空着回车跳过', () => {
      expect(strictEnter('optional', '', -1, opts, '')).toEqual({ kind: 'pick', value: '' });
    });
    await step('原因至少 2 个字，光是数字不算', () => {
      expect(reasonProblem('坏')).not.toBeNull();
      expect(reasonProblem('12')).not.toBeNull();
      expect(reasonProblem('桌椅坏了')).toBeNull();
    });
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
  test('按主牌和同行组定位桌台', async ({ step }) => {
    await step('同组的牌找到主牌那桌', () => {
      expect(tableOfGroupTag(tables, board, 'A8062')).toEqual({ table: tables[0], main: 'A8061' });
    });
    await step('没有同行组、同组没人当主牌、空牌的为 null', () => {
      expect(tableOfGroupTag(tables, board, 'A8070')).toBeNull();
      expect(tableOfGroupTag(tables, board, 'A8071')).toBeNull();
      expect(tableOfGroupTag(tables, board, 'A8072')).toBeNull();
      expect(tableOfGroupTag(tables, board, 'A9999')).toBeNull();
    });
  });
});

describe('桌台右栏详情组装（自助桌不显 ¥0.00/赠、手牌条与主次按钮分层）', () => {
  test('自助桌与挂主牌收费桌展示分层正确', async ({ step }) => {
    await step('自助桌：隐藏 ¥0.00 和自助「赠」标、移除无用的并台键，菜品仅列当前可用操作', () => {
      const sel = tile({ name: 'A2', area: '3楼自助餐厅', session: session({ kind: 'buffet', amount: 0, lineCount: 1 }) });
      const dish = line({
        name: '红烧肥肠面',
        amount: 3800,
        kitchen: { status: 'served', note: '', orderNo: 'CD1' },
        discount: {
          id: 1,
          listAmount: 3800,
          finalAmount: 0,
          rate: null,
          reason: '自助',
          byName: '店主',
          byEmpNo: null,
          approvedByName: null,
          at: minsAgo(20),
          rule: 'buffet',
        },
      });
      const v = buildTableDetailView({
        sel,
        selState: 'eat',
        detail: null,
        parkedSel: null,
        isShared: false,
        billRough: false,
        mainName: null,
        subs: [],
        lines: [{ line: dish, p: undefined, sessionId: 9, tableName: 'A2', onTag: false, water: false, addons: [], waiting: [] }],
        cur: { line: dish, p: undefined, sessionId: 9, tableName: 'A2', onTag: false, water: false, addons: [], waiting: [] },
        now: NOW,
        warn: 15,
        inBuffetArea: true,
        can: () => true,
        canOrder: true,
        canGroup: true,
        tablesOff: false,
      });
      expect(v.amount).toBeNull();
      expect(v.modeBadge).toBe('自助免收');
      expect(v.lines[0]?.gift).toBe(false);
      expect(v.lines[0]?.sub).not.toContain('自助');
      expect(v.primaryActs.map((a) => a.key)).toEqual(['Enter', 'F9']);
      expect(v.acts.map((a) => a.key)).not.toContain('F7');
      // 已上菜不再展示起菜/催菜/划菜，只保留退菜
      expect(v.curLineActions.map((a) => a.key)).toEqual(['Delete']);
    });

    await step('挂主牌收费桌：主牌高亮展示、待出餐菜品提供催菜与退菜、整桌保留结账主按钮与并台', () => {
      const sel = tile({ name: 'B01', area: '景观包厢', session: session({ kind: 'regular', guestLabel: '主牌 A8061', amount: 8800, lineCount: 1 }) });
      const dish = line({ name: '小炒黑猪肉', amount: 8800 });
      const p = pending({ status: 'cooking' });
      const row = { line: dish, p, sessionId: 9, tableName: 'B01', onTag: false, water: false, addons: [], waiting: [] };
      const v = buildTableDetailView({
        sel,
        selState: 'eat',
        detail: null,
        parkedSel: null,
        isShared: false,
        billRough: false,
        mainName: null,
        subs: [],
        lines: [row],
        cur: row,
        now: NOW,
        warn: 15,
        inBuffetArea: false,
        can: () => true,
        canOrder: true,
        canGroup: true,
        tablesOff: false,
      });
      expect(v.amount).toBe(8800);
      expect(v.guestBanner?.tagCode).toBe('A8061');
      expect(v.primaryActs.map((a) => a.key)).toEqual(['Enter', 'F8']);
      expect(v.acts.map((a) => a.key)).toContain('F7');
      expect(v.curLineActions.map((a) => a.key)).toEqual(['F3', 'Delete']);
    });
  });
});
