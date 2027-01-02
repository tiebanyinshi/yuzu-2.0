// 房态功能优化（店主 2026-12-11《房态功能优化需求开发文档》10 条 + 追加 3 条，docs/CRM_ROOM_FLOW.md 第 32–37 节）里不连数据库的计算：
// 页签的先后（需求 8，店主 2026-12-12 改：要的是页签能排，不是卡片按房型 / 房态排）、提醒时间（需求 2）、VIP 先后（需求 6）、待清按床位均分给查房员（需求 7，店主 2026-12-14 改）、记录筛选（需求 9）、按导入的房间价格算房费（追加第 3 条）、规则的默认值。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { arrangeRooms, tabSortOrders } from '../src/shared/room-center';
import { groupTabs, moveItem, tabOrderIds } from '../src/client/features/frontline/roomDeskMerge';
import {
  awaitIsLate,
  awaitOrder,
  catalogPriceText,
  catalogRoomFee,
  bedsOf,
  inspectorLoadText,
  parseRemindAt as parseRemindAtIn,
  planInspectAssign,
  MAX_RECORD_DAYS,
  recentRecordRange,
  recordRangeProblem,
  recordMatches,
  reminderPhase,
  roomFeeText,
  segmentRoomRecords,
  vipText,
  type CatalogRoomPrice,
  type RoomRecordRow,
} from '../src/shared/room-center-1211';
import { DEFAULT_ROOM_CENTER_RULES, normalizeRoomCenterRules } from '../src/shared/room-center-rules';

describe('需求 2 提醒时间', () => {
  // 2026-12-11 22:10（门店时区，北京时间）；用例进程是 UTC（tests/app-only-env.ts），钟点要按传进去的门店时区算
  const TZ = 'Asia/Shanghai';
  const bj = (iso: string) => new Date(`${iso}+08:00`).getTime();
  const now = bj('2026-12-11T22:10');
  const parseRemindAt = (raw: string, nowMs: number) => parseRemindAtIn(raw, nowMs, TZ);
  test('指定时刻、相对分钟和到点状态', async ({ step }) => {
    await step('钟点：今天还没到就是今天，过了是明天；几种写法都认', () => {
      for (const raw of ['23:30', '2330', '23点30', '23：30']) expect(parseRemindAt(raw, now)).toEqual({ at: bj('2026-12-11T23:30') });
      expect(parseRemindAt('7:30', now)).toEqual({ at: bj('2026-12-12T07:30') });
      expect(parseRemindAt('7点', now)).toEqual({ at: bj('2026-12-12T07:00') });
    });
    await step('钟点按门店时区，不按进程时区：北京时间凌晨 1 点（UTC 还是前一天）写 7:30 是当天早上', () => {
      const early = bj('2026-12-12T01:00');
      expect(parseRemindAt('7:30', early)).toEqual({ at: bj('2026-12-12T07:30') });
      expect(parseRemindAt('0:30', early)).toEqual({ at: bj('2026-12-13T00:30') });
      // 别的时区照传进去的算
      expect(parseRemindAtIn('7:30', Date.parse('2026-12-12T00:00:00Z'), 'Etc/GMT+5')).toEqual({ at: Date.parse('2026-12-12T12:30:00Z') });
    });
    await step('几分钟以后；看不懂、超出范围的说原因', () => {
      expect(parseRemindAt('+30', now)).toEqual({ at: now + 30 * 60_000 });
      expect(parseRemindAt('45分钟后', now)).toEqual({ at: now + 45 * 60_000 });
      expect(parseRemindAt('+0', now)).toHaveProperty('error');
      expect(parseRemindAt('+601', now)).toHaveProperty('error');
      expect(parseRemindAt('25:00', now)).toHaveProperty('error');
      expect(parseRemindAt('明早', now)).toHaveProperty('error');
      expect(parseRemindAt('  ', now)).toHaveProperty('error');
    });
    await step('到点了（或已推送）是待处理；10 分钟内是快到了；结束的不再标', () => {
      const at = new Date(now + 5 * 60_000).toISOString();
      expect(reminderPhase({ status: 'scheduled', remindAt: at }, now)).toBe('soon');
      expect(reminderPhase({ status: 'scheduled', remindAt: new Date(now + 60 * 60_000).toISOString() }, now)).toBe('later');
      expect(reminderPhase({ status: 'scheduled', remindAt: new Date(now - 1).toISOString() }, now)).toBe('due');
      expect(reminderPhase({ status: 'notified', remindAt: at }, now)).toBe('due');
      expect(reminderPhase({ status: 'done', remindAt: at }, now)).toBe('closed');
      expect(reminderPhase({ status: 'cancelled', remindAt: at }, now)).toBe('closed');
    });
  });
});

describe('需求 6 VIP 队列', () => {
  const g = (id: string, vip: boolean, vipLevel: number, min: number) => ({ id, vip, vipLevel, since: new Date(Date.UTC(2026, 11, 11, 10, min)).toISOString() });
  const list = [g('普通早', false, 0, 0), g('VIP 低级晚', true, 1, 9), g('VIP 高级晚', true, 3, 8), g('VIP 低级早', true, 1, 2), g('普通晚', false, 5, 5)];
  test('会员优先级、队列顺序与提醒', async ({ step }) => {
    await step('VIP 在前；同是 VIP 等级高的先、再按登记先后；普通的只看先后（等级不算）', () => {
      expect(awaitOrder(list, { enabled: true, byGrade: true }).map((x) => x.id)).toEqual(['VIP 高级晚', 'VIP 低级早', 'VIP 低级晚', '普通早', '普通晚']);
    });
    await step('不按等级：VIP 里只看先后；关掉 VIP 队列：全按先后', () => {
      expect(awaitOrder(list, { enabled: true, byGrade: false }).map((x) => x.id)).toEqual(['VIP 低级早', 'VIP 高级晚', 'VIP 低级晚', '普通早', '普通晚']);
      expect(awaitOrder(list, { enabled: false, byGrade: true }).map((x) => x.id)).toEqual(['普通早', 'VIP 低级早', '普通晚', 'VIP 高级晚', 'VIP 低级晚']);
    });
    await step('标识与候排提醒：VIP 按自己的提醒分钟，0 时按平常的', () => {
      expect(vipText({ vip: true, vipLevel: 0 })).toBe('VIP');
      expect(vipText({ vip: true, vipLevel: 3 })).toBe('VIP · L3');
      expect(vipText({ vip: false, vipLevel: 3 })).toBe('');
      const since = new Date(0).toISOString();
      const b = { awaitTechAlertMinutes: 20, vipQueue: { enabled: true, alertMinutes: 10 } };
      expect(awaitIsLate({ vip: true, since }, 10 * 60_000, b)).toBe(true);
      expect(awaitIsLate({ vip: false, since }, 10 * 60_000, b)).toBe(false);
      expect(awaitIsLate({ vip: true, since }, 10 * 60_000, { ...b, vipQueue: { enabled: true, alertMinutes: 0 } })).toBe(false);
      expect(awaitIsLate({ vip: false, since }, 99 * 60_000, { awaitTechAlertMinutes: 0 })).toBe(false);
    });
  });
});

describe('需求 7 待清房按床位均分给查房员（店主 2026-12-14）', () => {
  const at = (m: number) => `2026-12-14T10:${String(m).padStart(2, '0')}:00Z`;
  test('快捷时间和手填时刻按门店日期计算', async ({ step }) => {
    await step('床位多的先分，每间给今天床位最少的；床位一样给间数少的，再一样按名单先后', () => {
      const rooms = [
        { spaceId: 1, dirtySince: at(0), beds: 1 },
        { spaceId: 2, dirtySince: at(1), beds: 4 },
        { spaceId: 3, dirtySince: at(2), beds: 2 },
        { spaceId: 4, dirtySince: at(3), beds: 2 },
        { spaceId: 5, dirtySince: at(4), beds: 1 },
      ];
      const plan = planInspectAssign(rooms, [
        { id: 7, beds: 0, rooms: 0 },
        { id: 8, beds: 0, rooms: 0 },
      ]);
      // 4 → 7；2 → 8；2 → 8（8 只有 2 床）；1 → 7（两人都 4 床、7 间数少）；1 → 8（7 有 5 床）
      expect(plan).toEqual([
        { spaceId: 2, staffId: 7 },
        { spaceId: 3, staffId: 8 },
        { spaceId: 4, staffId: 8 },
        { spaceId: 1, staffId: 7 },
        { spaceId: 5, staffId: 8 },
      ]);
      const beds = (id: number) => plan.filter((p) => p.staffId === id).reduce((n, p) => n + rooms.find((r) => r.spaceId === p.spaceId)!.beds, 0);
      expect([beds(7), beds(8)]).toEqual([5, 5]);
    });

    await step('今天已经查完、手上还有的算进去：上午查得多的，下午少分', () => {
      const rooms = [1, 2, 3, 4].map((i) => ({ spaceId: i, dirtySince: at(i), beds: 2 }));
      const plan = planInspectAssign(rooms, [
        { id: 7, beds: 6, rooms: 3 },
        { id: 8, beds: 0, rooms: 0 },
        { id: 9, beds: 2, rooms: 1 },
      ]);
      const share = (id: number) => plan.filter((p) => p.staffId === id).length;
      // 8 先拿两间追到 4 床，9 拿一间到 4 床，最后一间给 8（与 9 都 4 床、8 间数少）：7 一间不分
      expect([share(7), share(8), share(9)]).toEqual([0, 3, 1]);
    });

    await step('只按间数会不公平：两间 4 床的和四间 1 床的分给两人，床位差不多', () => {
      const rooms = [
        { spaceId: 1, dirtySince: at(0), beds: 1 },
        { spaceId: 2, dirtySince: at(1), beds: 1 },
        { spaceId: 3, dirtySince: at(2), beds: 1 },
        { spaceId: 4, dirtySince: at(3), beds: 1 },
        { spaceId: 5, dirtySince: at(4), beds: 4 },
        { spaceId: 6, dirtySince: at(5), beds: 4 },
      ];
      const plan = planInspectAssign(rooms, [
        { id: 7, beds: 0, rooms: 0 },
        { id: 8, beds: 0, rooms: 0 },
      ]);
      const beds = (id: number) => plan.filter((p) => p.staffId === id).reduce((n, p) => n + rooms.find((r) => r.spaceId === p.spaceId)!.beds, 0);
      expect([beds(7), beds(8)]).toEqual([6, 6]);
      expect(planInspectAssign(rooms, [])).toEqual([]);
    });

    await step('床位：容量没填或 0 的算 1 张；工作量一句话', () => {
      expect([bedsOf(null), bedsOf(undefined), bedsOf(0), bedsOf(1), bedsOf(4)]).toEqual([1, 1, 1, 1, 4]);
      expect(inspectorLoadText({ doneRooms: 3, doneBeds: 5, openRooms: 0, openBeds: 0 })).toBe('今天查完 3 间（5 床） · 手上 0 间');
    });
  });
});

describe('需求 8 页签的先后（店主 2026-12-12）', () => {
  it('卡片只剩房号从小到大 / 从大到小（按房型、按房态排去掉了）', () => {
    const list = [
      { code: 'S110', guests: [] },
      { code: 'S201', guests: [] },
      { code: 'S302', guests: [] },
    ];
    expect(arrangeRooms(list, { order: 'asc', overnightOnly: false }).map((x) => x.code)).toEqual(['S110', 'S201', 'S302']);
    expect(arrangeRooms(list, { order: 'desc', overnightOnly: false }).map((x) => x.code)).toEqual(['S302', 'S201', 'S110']);
  });

  // 一家店的房型：1 按摩中式、2 足浴、3 按摩泰式（与 1 同一个大类）、4 休闲娱乐的派对房（不在这一页）、5 SPA
  const all = [
    { id: 1, sortOrder: 10 },
    { id: 2, sortOrder: 20 },
    { id: 3, sortOrder: 30 },
    { id: 4, sortOrder: 40 },
    { id: 5, sortOrder: 50 },
  ];
  test('房型排序、无效项与移动保存', async ({ step }) => {
    await step('这一页的房型按新先后填进它们原来占的位置，别的房型（另一页的、停用的）位置不动；没变的不改', () => {
      // SPA 排到最前，再按摩（中式、泰式挨着），再足浴；派对房还在第 4 个位置
      // 改到的只有 SPA（50 → 10）、按摩中式（10 → 20）、足浴（20 → 50）；按摩泰式、派对房的排序没变
      expect(Object.fromEntries(tabSortOrders(all, [5, 1, 3, 2])!)).toEqual({ 5: 10, 1: 20, 2: 50 });
      const next = tabSortOrders(all, [5, 1, 3, 2])!;
      const sorted = all.map((c) => ({ id: c.id, sortOrder: next.get(c.id) ?? c.sortOrder })).sort((a, b) => a.sortOrder - b.sortOrder);
      expect(sorted.map((c) => c.id)).toEqual([5, 1, 3, 4, 2]);
      expect(tabSortOrders(all, [1, 2, 3, 5])!.size).toBe(0);
    });
    await step('排序乱的（一样的数、空着的 0）按「排序、编号」读，整份重新编号 10、20、30', () => {
      const messy = [
        { id: 7, sortOrder: 0 },
        { id: 3, sortOrder: 0 },
        { id: 9, sortOrder: 5 },
      ];
      expect(Object.fromEntries(tabSortOrders(messy, [9, 3, 7])!)).toEqual({ 9: 10, 3: 20, 7: 30 });
      expect(Object.fromEntries(tabSortOrders(messy, [3, 7, 9])!)).toEqual({ 3: 10, 7: 20, 9: 30 });
    });
    await step('重复的、店里没有的房型不认', () => {
      expect(tabSortOrders(all, [1, 1, 2])).toBeNull();
      expect(tabSortOrders(all, [1, 99])).toBeNull();
    });
    await step('页签挪动与交给服务端的房型：大类里的几个房型照原来的先后挨着，一个房型的页签是它自己', () => {
      const c = (id: number, name: string, group: string) => ({ key: `c${id}`, id, name, group, counts: { total: 1 } });
      const cats = [c(1, '按摩中式房', '按摩区'), c(2, '足浴房', '足浴区'), c(3, '按摩泰式房', '按摩区'), c(5, 'SPA 房', 'SPA 区')];
      const tabs = groupTabs(cats);
      // 只有一个房型的大类，页签就是那个房型
      expect(tabs.map((t) => t.name)).toEqual(['按摩区', '足浴房', 'SPA 房']);
      expect(tabOrderIds(tabs, cats)).toEqual([1, 3, 2, 5]);
      const moved = moveItem(tabs, 2, 0);
      expect(moved.map((t) => t.name)).toEqual(['SPA 房', '按摩区', '足浴房']);
      expect(tabOrderIds(moved, cats)).toEqual([5, 1, 3, 2]);
      expect(moveItem(tabs, 0, 1).map((t) => t.name)).toEqual(['足浴房', '按摩区', 'SPA 房']);
      // 越界的照原样
      expect(moveItem(tabs, 0, -1).map((t) => t.name)).toEqual(['按摩区', '足浴房', 'SPA 房']);
      expect(moveItem(tabs, 2, 3).map((t) => t.name)).toEqual(['按摩区', '足浴房', 'SPA 房']);
    });
  });
});

describe('需求 9 记录筛选', () => {
  const row = { room: 'S301 · 足浴房', tags: ['A012', 'B003'], operator: '张三（zhangsan）' };
  it('房号、手牌、操作人都是包含就算、不分大小写；空的不筛', () => {
    expect(recordMatches(row, { room: '', tag: '', operator: '' })).toBe(true);
    expect(recordMatches(row, { room: 's301', tag: 'b00', operator: 'ZHANG' })).toBe(true);
    expect(recordMatches(row, { room: 'S302', tag: '', operator: '' })).toBe(false);
    expect(recordMatches(row, { room: '', tag: 'C', operator: '' })).toBe(false);
    expect(recordMatches(row, { room: '', tag: '', operator: '李四' })).toBe(false);
  });
});

test('只看一间房的「今天 / 近 7 天 / 近 31 天」（店主 2026-12-13）', async ({ step }) => {
  await step('白天：今天就是营业日这一天；近 7 天、近 31 天含今天往前数', () => {
    expect(recentRecordRange('2026-12-13', '2026-12-13', 1)).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(recentRecordRange('2026-12-13', '2026-12-13', 7)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(recentRecordRange('2026-12-13', '2026-12-13', 31)).toEqual({ from: '2026-11-13', to: '2026-12-13' });
  });
  await step('零点到营业日切换之间（营业日还是昨天）：今天 = 昨天到今天两个自然日，后半夜做的也查得到', () => {
    expect(recentRecordRange('2026-12-13', '2026-12-14', 1)).toEqual({ from: '2026-12-13', to: '2026-12-14' });
    expect(recentRecordRange('2026-12-13', '2026-12-14', 7)).toEqual({ from: '2026-12-08', to: '2026-12-14' });
  });
  await step('跨月、跨年照算；天数超过一次能查的按上限算，小于 1 的按 1 天', () => {
    expect(recentRecordRange('2027-01-02', '2027-01-02', 7)).toEqual({ from: '2026-12-27', to: '2027-01-02' });
    expect(recentRecordRange('2026-12-13', '2026-12-13', 90)).toEqual(recentRecordRange('2026-12-13', '2026-12-13', MAX_RECORD_DAYS));
    expect(recentRecordRange('2026-12-13', '2026-12-13', 0)).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    // 一次最多查的天数含两头：近 31 天正好是 31 个自然日
    const far = recentRecordRange('2026-12-13', '2026-12-13', MAX_RECORD_DAYS);
    expect((Date.parse(far.to) - Date.parse(far.from)) / 86_400_000 + 1).toBe(MAX_RECORD_DAYS);
  });
});

describe('全店查询的起止日期：选超了才提示（店主 2026-12-14）', () => {
  it('含两头最多 31 天：正好 31 天不提示，32 天提示；开始晚于结束提示；没填的不提示', () => {
    expect(recordRangeProblem('2026-12-14', '2026-12-14')).toBeNull();
    expect(recordRangeProblem('2026-11-14', '2026-12-14')).toBeNull();
    expect(recordRangeProblem('2026-11-13', '2026-12-14')).toBe(`最多 ${MAX_RECORD_DAYS} 天`);
    expect(recordRangeProblem('2026-12-15', '2026-12-14')).toBe('不能早于开始');
    expect(recordRangeProblem('', '2026-12-14')).toBeNull();
    // 跨年照算
    expect(recordRangeProblem('2026-12-20', '2027-01-19')).toBeNull();
    expect(recordRangeProblem('2026-12-20', '2027-01-20')).toBe(`最多 ${MAX_RECORD_DAYS} 天`);
  });
});

describe('追加第 2、3 条：按导入的房间价格结房费', () => {
  // 足浴房：399 元含 2 小时，超时 199 元 / 小时，封顶 999
  const foot: CatalogRoomPrice = { entryId: 1, name: '足浴房', priceCents: 39900, durationMinutes: 120, extraPriceCents: 19900, extraMinutes: 60, capCents: 99900 };
  const min = (m: number) => m * 60_000;
  test('快捷时间和手填时刻按门店日期计算', async ({ step }) => {
    await step('规定时间以内收起步价；超时过了宽限按超时价一段一段加；封顶', () => {
      expect(catalogRoomFee(foot, min(30), 10)).toMatchObject({ amount: 39900, usedMinutes: 30, overMinutes: 0, extraUnits: 0, capped: false });
      expect(catalogRoomFee(foot, min(130), 10)).toMatchObject({ amount: 39900, overMinutes: 0 });
      expect(catalogRoomFee(foot, min(131), 10)).toMatchObject({ amount: 59800, overMinutes: 1, extraUnits: 1 });
      expect(catalogRoomFee(foot, min(191), 10)).toMatchObject({ amount: 79700, overMinutes: 61, extraUnits: 2 });
      expect(catalogRoomFee(foot, min(600), 10)).toMatchObject({ amount: 99900, capped: true });
      // 不足 1 分钟按 1 分钟；宽限 0
      expect(catalogRoomFee(foot, 1, 0)).toMatchObject({ amount: 39900, usedMinutes: 1 });
      expect(catalogRoomFee(foot, min(121), 0)).toMatchObject({ amount: 59800, overMinutes: 1 });
    });
    await step('没写超时价的按起步价一段一段加；一口价只收一次', () => {
      const noExtra: CatalogRoomPrice = { ...foot, extraPriceCents: null, extraMinutes: null, capCents: null };
      expect(catalogRoomFee(noExtra, min(230), 0)).toMatchObject({ amount: 39900 * 2, extraUnits: 1 });
      expect(catalogRoomFee(noExtra, min(250), 0)).toMatchObject({ amount: 39900 * 3, extraUnits: 2 });
      const flat: CatalogRoomPrice = { ...foot, durationMinutes: null, extraPriceCents: null, extraMinutes: null, capCents: null };
      expect(catalogRoomFee(flat, min(999), 0)).toMatchObject({ amount: 39900, includedMinutes: null, overMinutes: 0 });
    });
    await step('价与房费怎么写给前台看', () => {
      expect(catalogPriceText(foot)).toBe('¥399 / 2 小时起，超时 ¥199 / 1 小时，封顶 ¥999');
      expect(catalogPriceText({ ...foot, durationMinutes: null, extraPriceCents: null, extraMinutes: null, capCents: null })).toBe('¥399 一口价');
      const fee = { amount: 59800, minutes: 185, chargedMinutes: 185, tagCode: 'A012', mode: 'catalog' as const, priceText: catalogPriceText(foot), overMinutes: 55 };
      expect(roomFeeText(fee)).toBe('房费 ¥598（¥399 / 2 小时起，超时 ¥199 / 1 小时，封顶 ¥999；用了 185 分钟，已超过规定时间 55 分钟），记到手牌 A012');
      expect(roomFeeText({ ...fee, mode: 'rule', chargedMinutes: 60, amount: 6000 })).toBe('房费 ¥60（下钟后计 60 分钟），记到手牌 A012');
      // 同房先结账的收过这一段：只补差
      expect(roomFeeText({ ...fee, amount: 19900, overMinutes: 0, alreadyCharged: 59800 })).toBe(
        '房费 ¥199（¥399 / 2 小时起，超时 ¥199 / 1 小时，封顶 ¥999；用了 185 分钟；同房先结账的已收 ¥598，这次补差），记到手牌 A012',
      );
    });
  });
});

describe('规则的默认值（RF42、RF43、RF45）与归一', () => {
  it('旧规则里没有的三项补默认；乱填的纠正', () => {
    const r = normalizeRoomCenterRules({});
    expect(r.vipQueue).toEqual(DEFAULT_ROOM_CENTER_RULES.vipQueue);
    expect(r.vipQueue).toEqual({ enabled: true, byGrade: true, alertMinutes: 10 });
    expect(r.autoExcluded).toEqual([]);
    expect(r.roomPrice).toEqual({ enabled: true, graceMinutes: 10 });
    const bad = normalizeRoomCenterRules({ autoExcluded: [3, 3, -1, 2.5, 'x', 7], vipQueue: { enabled: 'yes' }, roomPrice: { enabled: false, graceMinutes: 5 } } as never);
    expect(bad.autoExcluded).toEqual([3, 7]);
    expect(bad.vipQueue.enabled).toBe(true);
    expect(bad.roomPrice).toEqual({ enabled: false, graceMinutes: 5 });
  });
});

describe('统一房态记录按轮次分段（segmentRoomRecords，2027-01-02）', () => {
  const row = (key: string, at: string, kind: RoomRecordRow['kind'], cycleRole: RoomRecordRow['cycleRole'], tags: string[] = []): RoomRecordRow => ({
    key,
    kind,
    at,
    action: key,
    room: 'F302',
    tags,
    operator: '演示',
    text: key,
    result: '成功',
    detail: [],
    cycleRole,
  });

  it('按开房 → 退房 → 清扫完成切出多轮次，最新轮次在上；支持轮内正序/倒序，轮次间维修单独成块', () => {
    const rows: RoomRecordRow[] = [
      row('r1-open', '2027-01-02T01:00:00Z', 'arrange', 'open', ['A001']),
      row('r1-join', '2027-01-02T01:05:00Z', 'arrange', 'join', ['A002']),
      row('r1-mid', '2027-01-02T01:30:00Z', 'order', 'mid', ['A001']),
      row('r1-close', '2027-01-02T02:00:00Z', 'arrange', 'close', ['A001', 'A002']),
      row('r1-clean', '2027-01-02T02:05:00Z', 'clean', 'clean'),
      row('r1-done', '2027-01-02T02:15:00Z', 'clean', 'clean_done'),
      row('maint-1', '2027-01-02T02:30:00Z', 'clean', 'standalone'),
      row('maint-2', '2027-01-02T02:45:00Z', 'clean', 'standalone'),
      row('r2-open', '2027-01-02T03:00:00Z', 'arrange', 'open', ['B003']),
      row('r2-revoke', '2027-01-02T03:05:00Z', 'arrange', 'revoke', ['B003']),
      row('r3-open', '2027-01-02T04:00:00Z', 'arrange', 'open', ['C004']),
      row('r3-close', '2027-01-02T05:00:00Z', 'arrange', 'close', ['C004']),
    ];

    const segs = segmentRoomRecords(rows, true);
    expect(segs.map((s) => (s.type === 'cycle' ? `cycle:${s.round}:${s.status}` : `solo:${s.rows.length}`))).toEqual(['cycle:3:dirty', 'cycle:2:revoked', 'solo:2', 'cycle:1:done']);
    const r1 = segs[3]!;
    expect(r1.type).toBe('cycle');
    if (r1.type === 'cycle') {
      expect(r1.tags).toEqual(['A001', 'A002']);
      expect(r1.cleanedAt).toBe('2027-01-02T02:15:00Z');
      expect(r1.rows.map((x) => x.key)).toEqual(['r1-open', 'r1-join', 'r1-mid', 'r1-close', 'r1-clean', 'r1-done']);
    }

    const rev = segmentRoomRecords(rows, false);
    const r1Rev = rev[3]!;
    if (r1Rev.type === 'cycle') {
      expect(r1Rev.rows.map((x) => x.key)).toEqual(['r1-done', 'r1-clean', 'r1-close', 'r1-mid', 'r1-join', 'r1-open']);
    }
    expect(segmentRoomRecords([])).toEqual([]);
  });
});
