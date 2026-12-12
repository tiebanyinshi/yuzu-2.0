// 房态功能优化（店主 2026-12-11《房态功能优化需求开发文档》10 条 + 追加 3 条，docs/CRM_ROOM_FLOW.md 第 32–37 节）里不连数据库的计算：
// 页签的先后（需求 8，店主 2026-12-12 改：要的是页签能排，不是卡片按房型 / 房态排）、提醒时间（需求 2）、VIP 先后（需求 6）、待清均分（需求 7）、记录筛选（需求 9）、按导入的房间价格算房费（追加第 3 条）、规则的默认值。
import { describe, expect, it } from 'vitest';
import { arrangeRooms, tabSortOrders } from '../src/shared/room-center';
import { groupTabs, moveItem, tabOrderIds } from '../src/client/features/frontline/roomDeskMerge';
import {
  awaitIsLate,
  awaitOrder,
  catalogPriceText,
  catalogRoomFee,
  parseRemindAt,
  planCleanAssign,
  recordMatches,
  reminderPhase,
  roomFeeText,
  vipText,
  type CatalogRoomPrice,
} from '../src/shared/room-center-1211';
import { DEFAULT_ROOM_CENTER_RULES, normalizeRoomCenterRules } from '../src/shared/room-center-rules';

describe('需求 2 提醒时间', () => {
  // 2026-12-11 22:10（本机时区）
  const now = new Date(2026, 11, 11, 22, 10).getTime();
  it('钟点：今天还没到就是今天，过了是明天；几种写法都认', () => {
    for (const raw of ['23:30', '2330', '23点30', '23：30']) expect(parseRemindAt(raw, now)).toEqual({ at: new Date(2026, 11, 11, 23, 30).getTime() });
    expect(parseRemindAt('7:30', now)).toEqual({ at: new Date(2026, 11, 12, 7, 30).getTime() });
    expect(parseRemindAt('7点', now)).toEqual({ at: new Date(2026, 11, 12, 7, 0).getTime() });
  });
  it('几分钟以后；看不懂、超出范围的说原因', () => {
    expect(parseRemindAt('+30', now)).toEqual({ at: now + 30 * 60_000 });
    expect(parseRemindAt('45分钟后', now)).toEqual({ at: now + 45 * 60_000 });
    expect(parseRemindAt('+0', now)).toHaveProperty('error');
    expect(parseRemindAt('+601', now)).toHaveProperty('error');
    expect(parseRemindAt('25:00', now)).toHaveProperty('error');
    expect(parseRemindAt('明早', now)).toHaveProperty('error');
    expect(parseRemindAt('  ', now)).toHaveProperty('error');
  });
  it('到点了（或已推送）是待处理；10 分钟内是快到了；结束的不再标', () => {
    const at = new Date(now + 5 * 60_000).toISOString();
    expect(reminderPhase({ status: 'scheduled', remindAt: at }, now)).toBe('soon');
    expect(reminderPhase({ status: 'scheduled', remindAt: new Date(now + 60 * 60_000).toISOString() }, now)).toBe('later');
    expect(reminderPhase({ status: 'scheduled', remindAt: new Date(now - 1).toISOString() }, now)).toBe('due');
    expect(reminderPhase({ status: 'notified', remindAt: at }, now)).toBe('due');
    expect(reminderPhase({ status: 'done', remindAt: at }, now)).toBe('closed');
    expect(reminderPhase({ status: 'cancelled', remindAt: at }, now)).toBe('closed');
  });
});

describe('需求 6 VIP 队列', () => {
  const g = (id: string, vip: boolean, vipLevel: number, min: number) => ({ id, vip, vipLevel, since: new Date(Date.UTC(2026, 11, 11, 10, min)).toISOString() });
  const list = [g('普通早', false, 0, 0), g('VIP 低级晚', true, 1, 9), g('VIP 高级晚', true, 3, 8), g('VIP 低级早', true, 1, 2), g('普通晚', false, 5, 5)];
  it('VIP 在前；同是 VIP 等级高的先、再按登记先后；普通的只看先后（等级不算）', () => {
    expect(awaitOrder(list, { enabled: true, byGrade: true }).map((x) => x.id)).toEqual(['VIP 高级晚', 'VIP 低级早', 'VIP 低级晚', '普通早', '普通晚']);
  });
  it('不按等级：VIP 里只看先后；关掉 VIP 队列：全按先后', () => {
    expect(awaitOrder(list, { enabled: true, byGrade: false }).map((x) => x.id)).toEqual(['VIP 低级早', 'VIP 高级晚', 'VIP 低级晚', '普通早', '普通晚']);
    expect(awaitOrder(list, { enabled: false, byGrade: true }).map((x) => x.id)).toEqual(['普通早', 'VIP 低级早', '普通晚', 'VIP 高级晚', 'VIP 低级晚']);
  });
  it('标识与候排提醒：VIP 按自己的提醒分钟，0 时按平常的', () => {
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

describe('需求 7 待清房均分', () => {
  it('待清最久的先分，每一间给手上最少的；一样多按名单先后；没人可分为空', () => {
    const rooms = [
      { spaceId: 3, dirtySince: '2026-12-11T10:05:00Z' },
      { spaceId: 1, dirtySince: '2026-12-11T10:00:00Z' },
      { spaceId: 2, dirtySince: '2026-12-11T10:01:00Z' },
      { spaceId: 4, dirtySince: '2026-12-11T10:09:00Z' },
    ];
    expect(
      planCleanAssign(rooms, [
        { id: 7, open: 1 },
        { id: 8, open: 0 },
      ]),
    ).toEqual([
      { spaceId: 1, staffId: 8 },
      { spaceId: 2, staffId: 7 },
      { spaceId: 3, staffId: 8 },
      { spaceId: 4, staffId: 7 },
    ]);
    expect(planCleanAssign(rooms, [])).toEqual([]);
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
  it('这一页的房型按新先后填进它们原来占的位置，别的房型（另一页的、停用的）位置不动；没变的不改', () => {
    // SPA 排到最前，再按摩（中式、泰式挨着），再足浴；派对房还在第 4 个位置
    // 改到的只有 SPA（50 → 10）、按摩中式（10 → 20）、足浴（20 → 50）；按摩泰式、派对房的排序没变
    expect(Object.fromEntries(tabSortOrders(all, [5, 1, 3, 2])!)).toEqual({ 5: 10, 1: 20, 2: 50 });
    const next = tabSortOrders(all, [5, 1, 3, 2])!;
    const sorted = all.map((c) => ({ id: c.id, sortOrder: next.get(c.id) ?? c.sortOrder })).sort((a, b) => a.sortOrder - b.sortOrder);
    expect(sorted.map((c) => c.id)).toEqual([5, 1, 3, 4, 2]);
    expect(tabSortOrders(all, [1, 2, 3, 5])!.size).toBe(0);
  });
  it('排序乱的（一样的数、空着的 0）按「排序、编号」读，整份重新编号 10、20、30', () => {
    const messy = [
      { id: 7, sortOrder: 0 },
      { id: 3, sortOrder: 0 },
      { id: 9, sortOrder: 5 },
    ];
    expect(Object.fromEntries(tabSortOrders(messy, [9, 3, 7])!)).toEqual({ 9: 10, 3: 20, 7: 30 });
    expect(Object.fromEntries(tabSortOrders(messy, [3, 7, 9])!)).toEqual({ 3: 10, 7: 20, 9: 30 });
  });
  it('重复的、店里没有的房型不认', () => {
    expect(tabSortOrders(all, [1, 1, 2])).toBeNull();
    expect(tabSortOrders(all, [1, 99])).toBeNull();
  });
  it('页签挪动与交给服务端的房型：大类里的几个房型照原来的先后挨着，一个房型的页签是它自己', () => {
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

describe('追加第 2、3 条：按导入的房间价格结房费', () => {
  // 足浴房：399 元含 2 小时，超时 199 元 / 小时，封顶 999
  const foot: CatalogRoomPrice = { entryId: 1, name: '足浴房', priceCents: 39900, durationMinutes: 120, extraPriceCents: 19900, extraMinutes: 60, capCents: 99900 };
  const min = (m: number) => m * 60_000;
  it('规定时间以内收起步价；超时过了宽限按超时价一段一段加；封顶', () => {
    expect(catalogRoomFee(foot, min(30), 10)).toMatchObject({ amount: 39900, usedMinutes: 30, overMinutes: 0, extraUnits: 0, capped: false });
    expect(catalogRoomFee(foot, min(130), 10)).toMatchObject({ amount: 39900, overMinutes: 0 });
    expect(catalogRoomFee(foot, min(131), 10)).toMatchObject({ amount: 59800, overMinutes: 1, extraUnits: 1 });
    expect(catalogRoomFee(foot, min(191), 10)).toMatchObject({ amount: 79700, overMinutes: 61, extraUnits: 2 });
    expect(catalogRoomFee(foot, min(600), 10)).toMatchObject({ amount: 99900, capped: true });
    // 不足 1 分钟按 1 分钟；宽限 0
    expect(catalogRoomFee(foot, 1, 0)).toMatchObject({ amount: 39900, usedMinutes: 1 });
    expect(catalogRoomFee(foot, min(121), 0)).toMatchObject({ amount: 59800, overMinutes: 1 });
  });
  it('没写超时价的按起步价一段一段加；一口价只收一次', () => {
    const noExtra: CatalogRoomPrice = { ...foot, extraPriceCents: null, extraMinutes: null, capCents: null };
    expect(catalogRoomFee(noExtra, min(230), 0)).toMatchObject({ amount: 39900 * 2, extraUnits: 1 });
    expect(catalogRoomFee(noExtra, min(250), 0)).toMatchObject({ amount: 39900 * 3, extraUnits: 2 });
    const flat: CatalogRoomPrice = { ...foot, durationMinutes: null, extraPriceCents: null, extraMinutes: null, capCents: null };
    expect(catalogRoomFee(flat, min(999), 0)).toMatchObject({ amount: 39900, includedMinutes: null, overMinutes: 0 });
  });
  it('价与房费怎么写给前台看', () => {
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

describe('规则的默认值（待确认 RF42、RF43、RF45）与归一', () => {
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
