// 新版泡池（src/client/features/frontline/poolDeskModel.ts、poolDeskCard.ts，需求方 2026-12-01）：按技师类型分队、轮到谁、泡池项目、
// 价钱、排位规则那一句；认刷卡第三步怎么把工牌和手牌分开（lookup 先认工牌，onTag 按「工牌#」认出来）。秒级，不连数据库。
// 门店 2026-12-14 起项目在一级「项目面板」点选（取消首字母）：poolMenu 列能下的、menuGroups 按分类分好；店主 2026-12-15 起只列「助浴」。
// 认读卡器、去重、恢复框里的字是共用部件 deskCard.ts 的事（tests/frontline-deskcard.test.ts）。

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { test } from './steps';
import type { BoardSession, BoardTechnician, ClockroomRules } from '../src/shared/clockroom';
import { DEFAULT_CLOCKROOM_RULES } from '../src/shared/clockroom';
import type { TagCardFound } from '../src/shared/frontdesk-risk';
import type { PoolTechnician } from '../src/shared/pool';
import type { ServiceItem } from '../src/shared/types';

const { get } = vi.hoisted(() => ({ get: vi.fn<(url: string) => Promise<unknown>>() }));
vi.mock('../src/client/lib/api', async (orig) => ({ ...(await orig<typeof import('../src/client/lib/api')>()), api: { get: (url: string) => get(url) } }));

const { ApiError } = await import('../src/client/lib/api');
const { SWIPE_TEXT } = await import('../src/client/features/frontline/deskCard');
const { badgeCode, bindCardLookup, bindUidOf, isBadgeCode, POOL_SWIPE_TEXT, poolCardLookup, poolCardProblem, swipeMessageFor } = await import('../src/client/features/frontline/poolDeskCard');
const {
  afterDispatchText,
  afterFinishText,
  bathItemIds,
  looseTechs,
  menuGroupOf,
  menuGroups,
  needsTier,
  nextStop,
  poolItems,
  poolMenu,
  poolPrice,
  poolQueues,
  poolStops,
  queueTechs,
  rotationPick,
  sideOfKind,
  techNoOf,
} = await import('../src/client/features/frontline/poolDeskModel');

type T = Pick<BoardTechnician, 'id' | 'techNo' | 'kind' | 'active' | 'position' | 'state' | 'busy' | 'suspendedAt' | 'booking' | 'allItems' | 'skills' | 'skillItems' | 'grade'>;
const tech = (over: Partial<T>): T => ({
  id: 1,
  techNo: 'C1',
  kind: '搓背·男汤',
  active: true,
  position: 1,
  state: 'on',
  busy: null,
  suspendedAt: null,
  booking: null,
  allItems: over.allItems ?? over.skillItems === undefined,
  skills: [],
  skillItems: [],
  grade: 'professional',
  ...over,
});
const item = (over: Partial<ServiceItem>): ServiceItem =>
  ({
    id: 1,
    name: '搓背',
    category: '泡池',
    price: 8800,
    prices: [{ tier: 'standard', price: 8800 }],
    durationMinutes: 40,
    gender: null,
    active: true,
    technicianRequired: true,
    catalogCategory: null,
    catalogCode: null,
    ...over,
  }) as ServiceItem;
const rules = (over: Partial<ClockroomRules> = {}): ClockroomRules => ({ ...DEFAULT_CLOCKROOM_RULES, ...over });

test('泡池 · 按技师类型分队（需求方 1 A）', async ({ step }) => {
  await step('类型名带「男汤」「女汤」的是泡池的队，别的不是', () => {
    expect(sideOfKind('搓背·男汤')).toBe('male');
    expect(sideOfKind(' 搓背·女汤 ')).toBe('female');
    expect(sideOfKind('足浴')).toBeNull();
  });
  await step('清单与技师身上的类型合起来，男汤在前；停用技师的类型不算', () => {
    const q = poolQueues(['足浴', '搓背·女汤'], [tech({ kind: '搓背·男汤' }), tech({ kind: 'E2E·男汤', active: false })]);
    expect(q).toEqual([
      { kind: '搓背·男汤', side: 'male' },
      { kind: '搓背·女汤', side: 'female' },
    ]);
  });
  await step('这一队按排位在前，不在排位里的按工号排后面；别的类型、停用的不列', () => {
    const list = queueTechs(
      [
        tech({ id: 1, techNo: 'C10', position: null }),
        tech({ id: 2, techNo: 'C3', position: 2 }),
        tech({ id: 3, techNo: 'C2', position: 1 }),
        tech({ id: 4, techNo: 'C4', position: null }),
        tech({ id: 5, techNo: 'C5', kind: '足浴' }),
        tech({ id: 6, techNo: 'C6', active: false }),
      ],
      '搓背·男汤',
    );
    expect(list.map((t) => t.techNo)).toEqual(['C2', 'C3', 'C4', 'C10']);
  });
});

// 试营业前排查（2026-12-31，kclock-1）：助浴技师的类型是「其他」这样不带「男汤」「女汤」的，一上钟就从页面上消失，准备中的到不了岗、在做的下不了钟
test('泡池 · 没分汤的助浴技师（类型名不带男汤 / 女汤）也列得出来', async ({ step }) => {
  type L = T & Pick<BoardTechnician, 'gender'>;
  const loose = (over: Partial<L>): L => ({ ...tech({ kind: '其他', allItems: false, ...over }), gender: over.gender ?? 'male' }) as L;
  const bath = { id: 1, name: '非遗搓澡', category: '助浴' };
  const foot = { id: 9, name: '足疗', category: '足部疗愈' };
  const clock = (id: number, over: Partial<BoardSession> = {}): BoardSession => ({ id, itemId: 1, zone: 'male', space: null, status: 'serving', ...over }) as BoardSession;
  const ids = bathItemIds([item({ id: 1, category: '助浴' }), item({ id: 2, category: '助浴', active: false }), item({ id: 9, category: '足部疗愈' })]);
  await step('哪些项目算泡池做的：助浴的都算，停用的也算（停用以前派出去的钟照样要下）', () => expect([...ids]).toEqual([1, 2]));
  await step('会做助浴的没在做时按技师自己的性别分到两边；不会做助浴的、有男汤 / 女汤类型的、停用的不列', () => {
    const list = [
      loose({ id: 1, techNo: '823', skillItems: [bath] }),
      loose({ id: 2, techNo: '822', gender: 'female', skillItems: [bath] }),
      loose({ id: 3, techNo: '817', kind: '足浴', skillItems: [foot] }),
      loose({ id: 4, techNo: 'C1', kind: '搓背·男汤', skillItems: [bath] }),
      loose({ id: 5, techNo: '825', active: false, skillItems: [bath] }),
    ];
    expect(looseTechs(list, [], ids, 'male').map((t) => t.techNo)).toEqual(['823']);
    expect(looseTechs(list, [], ids, 'female').map((t) => t.techNo)).toEqual(['822']);
  });
  await step('正在泡池做的一定列，跟着客人那一边（不看技师性别、不看勾没勾助浴）；在房间里做的不算泡池的钟', () => {
    const list = [
      loose({ id: 1, techNo: '823', skillItems: [bath] }),
      loose({ id: 2, techNo: '822', gender: 'female', skillItems: [bath], busy: { sessionId: 7, status: 'serving' } }),
      loose({ id: 3, techNo: '817', kind: '足浴', gender: 'female', skillItems: [foot], busy: { sessionId: 8, status: 'waiting' } }),
      loose({ id: 4, techNo: '818', kind: '足浴', skillItems: [foot], busy: { sessionId: 9, status: 'serving' } }),
    ];
    const sessions = [clock(7), clock(8, { status: 'waiting' }), clock(9, { itemId: 9, space: { id: 3, code: 'F301', displayName: '' } })];
    // 在做的排前面，再是空闲的
    expect(looseTechs(list, sessions, ids, 'male').map((t) => t.techNo)).toEqual(['817', '822', '823']);
    expect(looseTechs(list, sessions, ids, 'female')).toEqual([]);
  });
  await step('全能的技师只有在泡池做着、或类型名写着助浴 / 搓澡这样的才列（不然全店技师都挤进来）', () => {
    const list = [
      loose({ id: 1, techNo: '801', kind: 'SPA', allItems: true }),
      loose({ id: 2, techNo: '826', kind: '助浴', allItems: true }),
      loose({ id: 3, techNo: '802', kind: 'SPA', allItems: true, busy: { sessionId: 7, status: 'serving' } }),
    ];
    expect(looseTechs(list, [clock(7)], ids, 'male').map((t) => t.techNo)).toEqual(['802', '826']);
  });
});

test('泡池 · 男汤 / 女汤两个按钮不靠技师类型（合并前补的）：Tab 轮着走的一串', async ({ step }) => {
  await step('两边各一队：男汤 ↔ 女汤', () => {
    const stops = poolStops([
      { kind: '搓背·男汤', side: 'male' },
      { kind: '搓背·女汤', side: 'female' },
    ]);
    expect(stops).toEqual([
      { side: 'male', kind: '搓背·男汤' },
      { side: 'female', kind: '搓背·女汤' },
    ]);
    expect(nextStop(stops, stops[0]!, 1)).toEqual(stops[1]);
    expect(nextStop(stops, stops[1]!, 1)).toEqual(stops[0]);
    expect(nextStop(stops, stops[0]!, -1)).toEqual(stops[1]);
  });
  await step('没建泡池的类型：两站就是两边本身，Tab 照样能换边', () => {
    const stops = poolStops([]);
    expect(stops).toEqual([
      { side: 'male', kind: null },
      { side: 'female', kind: null },
    ]);
    expect(nextStop(stops, { side: 'male', kind: null }, 1)).toEqual({ side: 'female', kind: null });
  });
  await step('一边几队、另一边没有：先走完这一边的几队，再到另一边本身', () => {
    const stops = poolStops([
      { kind: 'A·男汤', side: 'male' },
      { kind: 'B·男汤', side: 'male' },
    ]);
    expect(stops.map((x) => x.kind ?? x.side)).toEqual(['A·男汤', 'B·男汤', 'female']);
    expect(nextStop(stops, { side: 'male', kind: 'B·男汤' }, 1)).toEqual({ side: 'female', kind: null });
    // 对不上的（刚换边还没取到队）当第一站
    expect(nextStop(stops, { side: 'male', kind: 'X' }, 1)).toEqual({ side: 'male', kind: 'B·男汤' });
  });
});

test('泡池 · 轮到谁（需求方 2 A：不刷工牌直接回车）', async ({ step }) => {
  await step('排位里第一位空闲的；在钟上、暂离、停牌、有约、不会做的跳过', () => {
    const list = [
      tech({ id: 1, position: 1, busy: { sessionId: 9, status: 'serving' } }),
      tech({ id: 2, position: 2, suspendedAt: '2026-12-01T00:00:00Z' }),
      tech({ id: 3, position: 3, booking: { startsAt: '2026-12-01T10:00:00Z', locked: true } }),
      tech({ id: 4, position: 4, allItems: false, skillItems: [{ id: 99, name: '足浴', category: '足浴' }] }),
      tech({ id: 5, position: 6 }),
      tech({ id: 6, position: 5 }),
      tech({ id: 7, position: null, state: 'rest' }),
    ];
    expect(rotationPick(list, item({}), false)?.id).toBe(6);
    // 还没选项目时只看空闲（会不会做选了项目再说）
    expect(rotationPick(list, null, false)?.id).toBe(4);
  });
  await step('都没空：null（等候暂未开放）', () => expect(rotationPick([tech({ busy: { sessionId: 1, status: 'serving' } })], item({}), false)).toBeNull());
});

describe('泡池 · 项目与价钱（店主 2026-12-15：项目面板只留助浴）', () => {
  const bath = { code: 'ZY', name: '助浴', group: '技师', sort: 8 };
  const list = [
    item({ id: 4, name: '足疗', category: '足浴' }),
    item({ id: 1, name: '搓澡', category: '助浴' }),
    item({ id: 2, name: '土耳其泡泡浴', category: ' 助浴 ' }),
    item({ id: 3, name: 'SPA泡浴', category: '助浴', gender: 'female' }),
    item({ id: 5, name: '旧搓澡', category: '助浴', active: false }),
    item({ id: 6, name: '身体护理', category: '护理', catalogCategory: bath }),
    item({ id: 7, name: '助浴门票', category: '助浴', technicianRequired: false }),
    item({ id: 8, name: '女宾推拿', category: '推拿', gender: 'female' }),
    item({ id: 9, name: '泡池搓背', category: '泡池' }),
    item({ id: 10, name: '价目表归 SPA', category: '助浴', catalogCategory: { code: 'S', name: 'SPA', group: '技师', sort: 2 } }),
  ];
  test('助浴项目过滤和价格档位', async ({ step }) => {
    await step('只列「助浴」：项目分类或价目表分类叫助浴的（价目表的分类优先，同面板分段）；原来排最前的「泡池」分类、足疗、推拿都不列', () =>
      expect(poolMenu(list).map((i) => i.id)).toEqual([1, 2, 3, 6]),
    );
    await step('每一边：性别不限或同性别的助浴项目，照价目表原来的先后', () => {
      expect(poolItems(list, 'male').map((i) => i.id)).toEqual([1, 2, 6]);
      expect(poolItems(list, 'female').map((i) => i.id)).toEqual([1, 2, 3, 6]);
      expect(poolItems(list, 'male').every((i) => poolMenu(list).includes(i))).toBe(true);
    });
    await step('不需要技师的、停用的不列，哪怕是助浴（服务端派钟会拒绝 TECHNICIAN_NOT_NEEDED）', () => expect(poolMenu(list).some((i) => i.id === 7 || i.id === 5)).toBe(false));
    await step('项目面板只有「助浴」一段（一段时不出分类页签）；归哪一类：价目表的分类优先、没有的用项目自己的分类、都空的归「其他」', () => {
      expect(menuGroups(poolMenu(list)).map((g) => [g.name, g.items.map((i) => i.id)])).toEqual([['助浴', [1, 2, 3, 6]]]);
      expect(menuGroups(list.filter((i) => i.id === 4 || i.id === 1 || i.id === 8)).map((g) => g.name)).toEqual(['足浴', '助浴', '推拿']);
      expect(menuGroupOf(item({ category: ' ', catalogCategory: null }))).toBe('其他');
      expect(menuGroupOf(item({ category: '洗浴', catalogCategory: { code: 'P', name: ' 助浴 ', group: '技师', sort: 1 } }))).toBe('助浴');
      expect(menuGroups([])).toEqual([]);
    });
    await step('一项一个价不问档；几档价、价格不跟等级的要问；跟等级的按技师等级取价，提交时不带档', () => {
      const one = item({});
      const two = item({
        prices: [
          { tier: 'standard', price: 8800 },
          { tier: 'professional', price: 9800 },
        ],
      });
      expect(needsTier(one, false)).toBe(false);
      expect(needsTier(two, false)).toBe(true);
      expect(needsTier(two, true)).toBe(false);
      expect(poolPrice(one, null, true, null)).toEqual({ tier: 'standard', unit: 8800, sendTier: 'standard' });
      expect(poolPrice(two, { grade: 'professional' }, true, null)).toEqual({ tier: 'professional', unit: 9800, sendTier: undefined });
      expect(poolPrice(two, { grade: 'professional' }, false, 'standard')).toEqual({ tier: 'standard', unit: 8800, sendTier: 'standard' });
    });
  });
});

test('泡池 · 排位照钟房规则（需求方 3 C：页面不改设置）', async ({ step }) => {
  await step('派完怎么动', () => {
    expect(afterDispatchText('rotation', rules())).toBe('轮钟，排到末尾');
    // 12.08 起默认「与轮钟相同」（TK9）；原来的「下钟后排到队尾」照旧能选
    expect(afterDispatchText('designated', rules())).toBe('点钟，与轮钟一样排到末尾');
    expect(afterDispatchText('designated', rules({ afterRotation: 'finish' }))).toBe('点钟，与轮钟一样下钟后排到末尾');
    expect(afterDispatchText('designated', rules({ afterDesignated: 'finish' }))).toBe('点钟，下钟后排到末尾');
    expect(afterDispatchText('designated', rules({ afterDesignated: 'keep' }))).toBe('点钟，排位不动');
  });
  await step('下钟怎么动', () => {
    expect(afterFinishText('designated', rules())).toBe('排位照旧（派钟时已经排到末尾）');
    expect(afterFinishText('designated', rules({ afterRotation: 'finish' }))).toBe('点钟下钟，排到末尾');
    expect(afterFinishText('designated', rules({ afterDesignated: 'finish' }))).toBe('点钟下钟，排到末尾');
    expect(afterFinishText('designated', rules({ afterDesignated: 'keep' }))).toBe('排位按钟房规则不动');
    expect(afterFinishText('rotation', rules({ afterRotation: 'finish' }))).toBe('排到末尾');
  });
  await step('工号：#c1、C1 都认，长的、带别的字的不认', () => {
    expect(techNoOf('#c1')).toBe('C1');
    expect(techNoOf('C12')).toBe('C12');
    expect(techNoOf('搓背')).toBeNull();
    expect(techNoOf('ABCDEFG')).toBeNull();
  });
});

describe('泡池 · 认刷卡：第三步先认工牌，不把工牌当手牌去查', () => {
  const tagFound = (over: Partial<TagCardFound> = {}): TagCardFound =>
    ({
      found: true,
      cardUid: 'E2ECC0001',
      tag: { id: 1, code: 'A8061', zone: 'male', kind: 'normal', vipLevel: null, locked: false, lockReason: null, active: true },
      state: 'in_use',
      visit: { id: 9, visitNo: 'V1' },
      ...over,
    }) as TagCardFound;
  const badge: PoolTechnician = { id: 7, techNo: 'C3', name: '演示技师', nickname: '' };
  // 不能写成箭头直接返回：beforeEach 返回的函数会被当成收尾钩子再调一次
  beforeEach(() => {
    get.mockReset();
  });

  it('手上有单：工牌芯片号查到技师 → 交回「工牌#工号」，记下这位技师；不去查手牌', async () => {
    get.mockImplementation(async (url: string) => (url.startsWith('/api/pool/technician') ? badge : tagFound()));
    const badges = new Map<string, PoolTechnician>();
    const r = await poolCardLookup({ mode: () => 'tech', canFrontdesk: true, badges })('E2ECC0101');
    expect(r.found && r.tag.code).toBe(badgeCode(badge));
    expect(r.found && isBadgeCode(r.tag.code)).toBe(true);
    expect(badges.get('工牌#C3')).toEqual(badge);
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]![0]).toBe('/api/pool/technician?uid=E2ECC0101');
  });
  it('手上有单：不是工牌（404）→ 再按手牌芯片号查（刷到手牌，页面提示「这是手牌，不是工牌」）', async () => {
    get.mockImplementation(async (url: string) => {
      if (url.startsWith('/api/pool/technician')) throw new ApiError(404, 'NOT_FOUND', '这张卡还没绑技师');
      return tagFound();
    });
    const r = await poolCardLookup({ mode: () => 'tech', canFrontdesk: true, badges: new Map() })('E2ECC0001');
    expect(r.found && r.tag.code).toBe('A8061');
    expect(get.mock.calls.map((c) => String(c[0]).split('?')[0])).toEqual(['/api/pool/technician', '/api/frontdesk/tags/by-card']);
  });
  it('第一步（没有单）：只按手牌查，不查工牌', async () => {
    get.mockResolvedValue({ found: false, cardUid: 'X' });
    await poolCardLookup({ mode: () => 'guest', canFrontdesk: true, badges: new Map() })('E2ECC0101');
    expect(get.mock.calls.map((c) => String(c[0]).split('?')[0])).toEqual(['/api/frontdesk/tags/by-card']);
  });
  it('没有前台查手牌权限的：用泡池认客人的接口（只认在店的）', async () => {
    get.mockResolvedValue({ visitId: 5, tagCode: 'A8062', zone: 'female', ticketName: null });
    const r = await poolCardLookup({ mode: () => 'guest', canFrontdesk: false, badges: new Map() })('E2ECC0002');
    expect(r.found && r.tag.code).toBe('A8062');
    expect(r.found && r.visit?.id).toBe(5);
    expect(get.mock.calls[0]![0]).toBe('/api/pool/guest?uid=E2ECC0002');
  });
  it('没有前台查手牌权限的：像牌号的芯片号（12345）也先按绑定查，查到就是这位客人；没对上（404）才交回「没绑」再按牌号认（Codex 审查 849d2e8）', async () => {
    get.mockResolvedValue({ visitId: 6, tagCode: 'A8063', zone: 'male', ticketName: null });
    const r = await poolCardLookup({ mode: () => 'guest', canFrontdesk: false, badges: new Map() })('12345');
    expect(r.found && r.tag.code).toBe('A8063');
    expect(get.mock.calls[0]![0]).toBe('/api/pool/guest?uid=12345');
    get.mockReset();
    get.mockRejectedValue(new ApiError(404, 'NOT_FOUND', '这张卡不是在店客人的手牌'));
    const miss = await poolCardLookup({ mode: () => 'guest', canFrontdesk: false, badges: new Map() })('12345');
    expect(miss.found).toBe(false);
    get.mockReset();
    get.mockRejectedValue(new ApiError(404, 'NOT_FOUND', '这张卡不是在店客人的手牌'));
    await expect(poolCardLookup({ mode: () => 'guest', canFrontdesk: false, badges: new Map() })('E2ECC0009')).rejects.toThrow('这张卡不是在店客人的手牌');
  });
  it('手牌没有在店的客人写原因；工牌、在店的不拦', () => {
    expect(poolCardProblem(tagFound())).toBeNull();
    expect(poolCardProblem(tagFound({ state: 'free', visit: null }))).toBe(POOL_SWIPE_TEXT.noGuest('A8061'));
    expect(poolCardProblem(tagFound({ state: 'inactive', visit: null }))).toContain('已停用');
    expect(poolCardProblem(tagFound({ state: 'free', visit: null, tag: { ...tagFound().tag, code: '工牌#C3' } }))).toBeNull();
  });
  it('手上有单时「没绑手牌」改说「没绑技师工牌」，第一步照旧', () => {
    const unbound = { tone: 'error' as const, text: SWIPE_TEXT.unbound };
    expect(swipeMessageFor(unbound, 'tech').text).toBe(POOL_SWIPE_TEXT.badgeUnbound);
    expect(swipeMessageFor(unbound, 'guest').text).toBe(SWIPE_TEXT.unbound);
    expect(POOL_SWIPE_TEXT.notBadge('A8061')).toContain('这是手牌 A8061，不是工牌');
    // 工牌在这一页绑（F6）：提示语不再指去旧版
    expect(POOL_SWIPE_TEXT.badgeUnbound).toContain('F6');
    expect(POOL_SWIPE_TEXT.badgeUnbound).not.toContain('旧版');
  });
});

describe('泡池 · 绑工牌（F6，合并前补的）', () => {
  beforeEach(() => {
    get.mockReset();
  });
  it('等刷卡时 lookup 不查手牌、工牌：原样的芯片号交给页面填进框里，交回「没绑」', async () => {
    const got: string[] = [];
    const r = await bindCardLookup((uid) => got.push(uid))('e2ecc0101');
    expect(got).toEqual(['e2ecc0101']);
    expect(r).toEqual({ found: false, cardUid: 'e2ecc0101' });
    expect(get).not.toHaveBeenCalled();
  });
  it('那一句「没绑手牌」改成「刷到芯片号，回车绑上」，不是报错', () => {
    const m = swipeMessageFor({ tone: 'error', text: SWIPE_TEXT.unbound }, 'bind');
    expect(m).toEqual({ tone: 'ok', text: POOL_SWIPE_TEXT.bindRead });
    const other = { tone: 'error' as const, text: SWIPE_TEXT.unreadable };
    expect(swipeMessageFor(other, 'bind')).toBe(other);
  });
  it('芯片号去分隔符、转大写，4–32 位数字或字母才收（同服务端）', () => {
    expect(bindUidOf(' e2e-cc:0101 ')).toBe('E2ECC0101');
    expect(bindUidOf('04:A1:B2:C3')).toBe('04A1B2C3');
    expect(bindUidOf('abc')).toBeNull();
    expect(bindUidOf('#P72')).toBeNull();
    expect(bindUidOf('A'.repeat(33))).toBeNull();
  });
});
