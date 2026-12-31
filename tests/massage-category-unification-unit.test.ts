// 按摩及助浴项目分类统一收口（MC1–MC5，店主 2026-12-31，docs/MASSAGE_CATEGORY_UNIFICATION.md）纯规则单元测试（不连数据库）：
//   · 唯一分类默认推断（venueScope / guestDisplayName / giftEligible / productCategoryCode）
//   · MC1：技师纯单品能力 + 显式 allItems 开关 + 导入分类列解析
//   · MC2/MC4：排房单一闸门三层判定 + 三档 venueScope 隔离 + 取消隐式不限与大堂特判 + 跨房型二次确认拦截浴区
//   · MC3：按 category_id 关联提成 / 券 / 对客按摩双 APK，改名零断链
//   · MC5：前台点单 Tab 与快捷键（1–9）统一挂唯一项目分类；价目表导入跳过旧支持房型并给提示
import { describe, expect, it } from 'vitest';
import { categoryHotkeyMap, itemCategoryTabs } from '../src/shared/catalog';
import { lineCommission, minuteBoardOf, tangqiMinutePreset, type PerMinuteRules } from '../src/shared/clockroom';
import { couponCategoryMatches, couponTermsText } from '../src/shared/coupons';
import { displayGroupNameFor, groupObjMatchesMode, groupRefsForMode, guestDisplayGroupLabel, normalizeGuestMassageConfig } from '../src/shared/guest-massage';
import { inferGroupDefaults, type ItemRoomGroupOption } from '../src/shared/item-room-groups';
import { isBathVenueItem, itemFitsRoom, itemNotFitText, roomFitLevel, type ItemFit, type RoomSlot } from '../src/shared/room-waits';
import { parseTechnicianTable } from '../src/shared/technician-import';
import { canServe, servesItem, skillsFromPicked, skillsLimited, skillsText, type TechSkillGroup } from '../src/shared/technicians';
import { poolMenu } from '../src/client/features/frontline/poolDeskModel';
import { overrideRoomFitText, overrideRoomPicks } from '../src/client/features/frontline/roomArrangeModel';
import { roomItemsFor } from '../src/client/features/frontline/roomDeskModel';
import type { RoomCard } from '../src/shared/room-center';
import type { ServiceItem } from '../src/shared/types';

describe('唯一项目分类默认属性推断（MC2/MC3）', () => {
  it('正确识别房厅 / 泡池助浴 / 浴区护理三档场所属性、对客展示名与商品库编码', () => {
    expect(inferGroupDefaults('SPA')).toEqual({ venueScope: 'room', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-02' });
    expect(inferGroupDefaults('中医')).toEqual({ venueScope: 'room', guestDisplayName: '中式理疗', giftEligible: true, productCategoryCode: 'AM-03' });
    expect(inferGroupDefaults('包房足浴')).toEqual({ venueScope: 'room', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-06' });
    expect(inferGroupDefaults('助浴')).toEqual({ venueScope: 'pool_bath', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-08' });
    expect(inferGroupDefaults('泡池助浴')).toEqual({ venueScope: 'pool_bath', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-08' });
    expect(inferGroupDefaults('护理')).toEqual({ venueScope: 'bath_care', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-09' });
    expect(inferGroupDefaults('浴区护理')).toEqual({ venueScope: 'bath_care', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-09' });
    expect(inferGroupDefaults('自定义特色理疗')).toEqual({ venueScope: 'room', guestDisplayName: null, giftEligible: true, productCategoryCode: 'AM-99' });
  });
});

describe('MC1：技师纯单品能力与显式全能开关', () => {
  const groups: TechSkillGroup[] = [
    {
      category: 'SPA',
      items: [
        { id: 101, name: '瑞典舒压', tiers: ['professional', 'premium'] },
        { id: 102, name: '芳疗精油', tiers: ['professional', 'premium'] },
      ],
    },
  ];

  it('未开 allItems 且单品为空 = 0 项可做；整类全勾也纯存 skillItemIds，新增项目不自动开通', () => {
    const empty = { allItems: false, skillItems: [], grade: 'professional' as const, active: true };
    const newItem = { id: 103, category: 'SPA', prices: [{ tier: 'professional' as const }] };
    expect(skillsLimited(empty)).toBe(true);
    expect(skillsText(empty)).toBe('未配置（0 项）');
    expect(servesItem(empty, newItem)).toBe(false);
    expect(canServe(empty, newItem, true)).toBe('暂未配置可做项目');

    const saved = skillsFromPicked(new Set([101, 102]), groups);
    expect(saved).toEqual({ skills: [], skillItemIds: [101, 102] });

    const pickedTech = {
      allItems: false,
      skillItems: [
        { id: 101, name: '瑞典舒压', category: 'SPA' },
        { id: 102, name: '芳疗精油', category: 'SPA' },
      ],
      grade: 'professional' as const,
      active: true,
    };
    expect(servesItem(pickedTech, { id: 101 })).toBe(true);
    expect(servesItem(pickedTech, newItem)).toBe(false);

    const allTech = { allItems: true, skillItems: [], grade: 'professional' as const, active: true };
    expect(skillsLimited(allTech)).toBe(false);
    expect(skillsText(allTech)).toBe('全部');
    expect(servesItem(allTech, newItem)).toBe(true);
    expect(canServe(allTech, newItem, true)).toBeNull();
  });

  it('技师 Excel 导入解析选填「可做项目分类」列', () => {
    const parsed = parseTechnicianTable([
      ['工号', '姓名', '性别', '技师等级', '可做项目分类'],
      ['88', '林小雅', '女', '专业', 'SPA、面护 / 头疗'],
      ['89', '周小北', '男', '资深', ''],
    ]);
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows[0]!.skillCategories).toEqual(['SPA', '面护', '头疗']);
    expect(parsed.rows[1]!.skillCategories ?? []).toEqual([]);
  });
});

describe('MC2 / MC4：排房单一闸门与三档 venueScope 隔离', () => {
  const spaItem: ItemFit & { name: string } = {
    name: '瑞典SPA',
    category: 'SPA',
    roomGroupId: 10,
    roomGroup: 'SPA',
    roomGroupVenueScope: 'room',
    technicianRequired: true,
    roomCategoryIds: [],
    roomSpaceIds: [],
  };
  const bathItem: ItemFit & { name: string } = {
    name: '经典搓背',
    category: '泡池助浴',
    roomGroupId: 20,
    roomGroup: '泡池助浴',
    roomGroupVenueScope: 'pool_bath',
    technicianRequired: true,
    roomCategoryIds: [1],
    roomSpaceIds: [100],
  };
  const careItem: ItemFit & { name: string } = {
    name: '浴区盐奶护理',
    category: '浴区护理',
    roomGroupId: 21,
    roomGroup: '浴区护理',
    roomGroupVenueScope: 'bath_care',
    technicianRequired: true,
    roomCategoryIds: [],
    roomSpaceIds: [],
  };

  const spaSlot: RoomSlot = {
    spaceId: 100,
    categoryId: 1,
    businessType: 'SPA',
    itemCategoryIds: [10],
    preferredCategoryIds: [10],
    itemCategories: ['SPA'],
    preferredCategories: ['SPA'],
  };
  const footSlot: RoomSlot = {
    spaceId: 101,
    categoryId: 2,
    businessType: '足浴',
    itemCategoryIds: [11],
    preferredCategoryIds: [],
    itemCategories: ['包房足浴'],
    preferredCategories: [],
  };
  const unconfiguredSlot: RoomSlot = {
    spaceId: 102,
    categoryId: 3,
    businessType: '轰趴房',
    itemCategoryIds: [],
    preferredCategoryIds: [],
    itemCategories: [],
    preferredCategories: [],
  };

  it('三层判定：浴区永不进房 > 单品白名单 > 门店矩阵（未配置默认不能做，无隐式不限）', () => {
    expect(isBathVenueItem(bathItem)).toBe(true);
    expect(isBathVenueItem(careItem)).toBe(true);
    expect(isBathVenueItem(spaItem)).toBe(false);

    // 即使 bathItem 误配了 roomCategoryIds/roomSpaceIds，第一层场所属性依然拦截
    expect(itemFitsRoom(bathItem, spaSlot)).toBe(false);
    expect(itemFitsRoom(careItem, spaSlot)).toBe(false);
    expect(itemNotFitText(bathItem, 'S100')).toContain('泡池助浴');

    // 房厅项目按 category_id 命中矩阵（即便分类改名导致字符串不一致，按 ID 仍命中）
    const renamedSpa = { ...spaItem, category: '新SPA名', roomGroup: '新SPA名' };
    expect(itemFitsRoom(renamedSpa, spaSlot)).toBe(true);
    expect(roomFitLevel(renamedSpa, spaSlot)).toBe('preferred');
    expect(itemFitsRoom(renamedSpa, footSlot)).toBe(false);
    expect(itemFitsRoom(renamedSpa, unconfiguredSlot)).toBe(false);

    // 人工单品白名单优先于矩阵
    const overrideSpa = { ...spaItem, roomCategoryIds: [2] };
    expect(itemFitsRoom(overrideSpa, footSlot)).toBe(true);
  });

  it('泡池工作台按 venueScope === pool_bath 放行（改名为泡池助浴照常可用），房态列表与跨房型二次确认排除浴区', () => {
    const mkItem = (id: number, name: string, scope: 'room' | 'pool_bath' | 'bath_care', group: string): ServiceItem =>
      ({
        id,
        name,
        category: group,
        roomGroupId: id,
        roomGroup: group,
        roomGroupVenueScope: scope,
        active: true,
        technicianRequired: true,
        price: 19800,
        prices: [{ tier: 'professional', price: 19800 }],
        roomCategoryIds: [],
        roomSpaceIds: [],
      }) as unknown as ServiceItem;

    const s = mkItem(1, '瑞典SPA', 'room', 'SPA');
    const b = mkItem(2, '经典搓背', 'pool_bath', '泡池助浴');
    const c = mkItem(3, '牛奶搓澡护理', 'bath_care', '浴区护理');

    expect(poolMenu([s, b, c]).map((i) => i.id)).toEqual([2]);
    expect(roomItemsFor([s, b, c], null).map((i) => i.id)).toEqual([1]);

    const rooms: RoomCard[] = [
      {
        key: 's100',
        spaceId: 100,
        code: 'S100',
        name: 'SPA一号',
        kind: 'service',
        department: 'kangmei',
        businessType: 'SPA',
        categoryKey: 'c1',
        status: 'free',
        itemCategoryIds: [1],
        preferredCategoryIds: [1],
        itemCategories: ['SPA'],
        preferredCategories: ['SPA'],
        guests: [],
        merged: [],
        floor: 'L3',
      } as unknown as RoomCard,
      {
        key: 'f101',
        spaceId: 101,
        code: 'F101',
        name: '足浴一号',
        kind: 'service',
        department: 'kangmei',
        businessType: '足浴',
        categoryKey: 'c2',
        status: 'free',
        itemCategoryIds: [99],
        preferredCategoryIds: [],
        itemCategories: ['包房足浴'],
        preferredCategories: [],
        guests: [],
        merged: [],
        floor: 'L3',
      } as unknown as RoomCard,
    ];

    // 浴区项目连 overrideRoomPicks 都返回空数组（严禁跨房型强行进房）
    expect(overrideRoomPicks({ rooms, now: Date.now(), capacityCheck: false, defaultMinutes: 60 }, b, [])).toEqual([]);
    expect(overrideRoomPicks({ rooms, now: Date.now(), capacityCheck: false, defaultMinutes: 60 }, c, [])).toEqual([]);
    // 房厅项目跨房型提示直接读本店矩阵允许房型
    const picks = overrideRoomPicks({ rooms, now: Date.now(), capacityCheck: false, defaultMinutes: 60 }, s, []);
    expect(picks.map((p) => p.room.code)).toEqual(['F101']);
    const msg = overrideRoomFitText(s, rooms[1]!, rooms);
    expect(msg).toContain('SPA');
    expect(msg).not.toContain('价目表支持房型');
  });
});

describe('MC3 / MC5：下游按 category_id 关联与快捷键统一', () => {
  it('按分钟提成优先匹配 categoryIds，改分类名后仍命中原板块', () => {
    const groups: ItemRoomGroupOption[] = [
      { id: 10, name: 'SPA', sortOrder: 1, venueScope: 'room', guestDisplayName: null, giftEligible: true, hotkey: '1', productCategoryCode: 'AM-02' },
      { id: 11, name: '包房足浴', sortOrder: 2, venueScope: 'room', guestDisplayName: null, giftEligible: true, hotkey: '2', productCategoryCode: 'AM-06' },
    ];
    const preset: PerMinuteRules = tangqiMinutePreset([{ id: 501, name: '足浴60分', category: '包房足浴', roomGroupId: 11, technicianRequired: true }], groups);
    expect(preset.categoryIds?.['11']).toBe('care');
    // 改名后：line.category 变为「尊享足浴」，只要 roomGroupId 仍为 11，提成照样命中 care 板块
    const board = minuteBoardOf(preset, { itemId: 501, roomGroupId: 11, category: '尊享足浴' });
    expect(board?.key).toBe('care');
    const c = lineCommission(
      { base: { kind: 'fixed', perClock: { professional: 5000 } }, designatedBonus: 0, items: {}, perMinute: preset, calcVersion: 2 },
      { itemId: 501, roomGroupId: 11, category: '尊享足浴', tier: 'professional', quantity: 1, amount: 50000, callType: 'rotation', minutes: 60 },
    );
    expect(c.base).toBe(60 * 140);
  });

  it('券适用分类优先按 scopeCategoryIds 匹配，改名零断链；termsText 读取最新分类名', () => {
    const tpl = { scopeCategories: ['旧足浴包房'], scopeCategoryIds: [11] };
    expect(couponCategoryMatches(tpl.scopeCategories, { category: '包房足浴', roomGroupId: 11 }, tpl.scopeCategoryIds)).toBe(true);
    expect(couponCategoryMatches(tpl.scopeCategories, { category: 'SPA', roomGroupId: 10 }, tpl.scopeCategoryIds)).toBe(false);
    // 无 roomGroupId 的旧明细仍兼容按名称匹配
    expect(couponCategoryMatches(tpl.scopeCategories, { category: '旧足浴包房', roomGroupId: null }, tpl.scopeCategoryIds)).toBe(true);
    const txt = couponTermsText(
      {
        kind: 'cash',
        faceValue: 3000,
        ratePercent: null,
        maxOff: null,
        threshold: 10000,
        scope: 'categories',
        scopeCategories: ['旧足浴包房'],
        scopeCategoryIds: [11],
        scopeItems: [],
        exchangeItemId: null,
        exchangeTicketTypeId: null,
        buyItemId: null,
      },
      { groupNames: { 11: '包房足浴' } },
    );
    expect(txt).toContain('包房足浴');
    expect(txt).not.toContain('旧足浴包房');
  });

  it('对客按摩双 APK 按 ID 匹配、排除浴区分类并读取 guestDisplayName', () => {
    const cfg = normalizeGuestMassageConfig({ roomGroupIds: [10, 12], loungeGroupIds: [13], roomGroups: ['旧SPA', '中医'], loungeGroups: ['大堂按摩'] });
    const refs = [
      { id: 10, name: '尊享SPA', venueScope: 'room' as const, guestDisplayName: null },
      { id: 12, name: '中医', venueScope: 'room' as const, guestDisplayName: '中式理疗' },
      { id: 13, name: '大堂足浴', venueScope: 'room' as const, guestDisplayName: null },
      { id: 20, name: '泡池助浴', venueScope: 'pool_bath' as const, guestDisplayName: null },
    ];
    expect(groupObjMatchesMode(refs[0]!, 'room', cfg)).toBe(true);
    expect(groupObjMatchesMode(refs[3]!, 'room', cfg)).toBe(false);
    expect(groupRefsForMode(refs, 'room', cfg).map((g) => g.id)).toEqual([10, 12]);
    expect(guestDisplayGroupLabel(refs[1]!, 'room')).toBe('中式理疗');
    expect(displayGroupNameFor({ groupName: '中医', guestDisplayName: '中式理疗', name: '古法推拿' }, 'room', cfg)).toBe('中式理疗');
  });

  it('前台点单 Tab 与快捷键（1–9）直接读唯一项目分类快捷键', () => {
    const items = [
      { id: 1, name: '瑞典SPA', category: 'SPA', roomGroupId: 10, roomGroup: 'SPA', roomGroupHotkey: '2', catalogSort: 3001 },
      { id: 2, name: '伊索足浴', category: '包房足浴', roomGroupId: 11, roomGroup: '包房足浴', roomGroupHotkey: '5', catalogSort: 3002 },
    ];
    const tabs = itemCategoryTabs(items);
    expect(tabs.map((t) => t.label)).toEqual(['SPA', '包房足浴']);
    const keys = categoryHotkeyMap(tabs, { SPA: '9' });
    expect(keys.get(tabs[0]!.key)).toBe('2');
    expect(keys.get(tabs[1]!.key)).toBe('5');
  });
});
