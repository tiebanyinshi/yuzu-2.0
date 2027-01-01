// 康美养生、钟房页选技师时的价格档（试营业前排查，2026-12-31；kroom-3 与同类位置）。不连数据库，把页面上真用的那一套操作（useRoomOps、dispatchBooking）跑起来：
//   · 换技师：金额不变，只列、只轮做得了这张钟单那一档的；以前没带档，「轮钟」默认轮到别的档，提交必拒 TECHNICIAN_TIER；
//   · 换项目换成双价项目：接着做的按他的等级计价，另派的照客人原来那一档；以前一律按专业价提交，资深技师的必拒；
//   · 钟房按预约派钟：双价项目按派给的这位的等级取价；
//   · 价格不跟技师等级走（tierByGrade 关）、只有一个价的照旧。
// 排候排的技师（kroom-7）：选中的房里有候排客人先排这间的，以前排出来的是别的房间的客人。
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchBooking } from '../src/client/features/frontline/ClockDeskPending';
import { bookedTierOf, cantServe, changeTierOf, dualTierOf } from '../src/client/features/frontline/roomDeskModel';
import { useRoomOps, type RoomOpsCtx } from '../src/client/features/frontline/roomDeskOps';
import type { BoardTechnician } from '../src/shared/clockroom';
import type { RoomCard, RoomGuestView, RoomSessionView } from '../src/shared/room-center';
import type { TechnicianRules } from '../src/shared/technicians';
import type { ServiceItem } from '../src/shared/types';
import { arrangeItem, arrangeRoom, idleTech } from './arrange-fixtures';

const byGrade = { enabled: true, tierByGrade: true } as unknown as TechnicianRules;
const noGrade = { enabled: true, tierByGrade: false } as unknown as TechnicianRules;
const dual = (id: number, name: string, professional = 23800, premium = 27800, more: Partial<ServiceItem> = {}) =>
  arrangeItem(id, name, {
    catalogCategory: { code: 'massage.foot', name: '足浴', group: '按摩及助浴价格', sort: 1 },
    prices: [
      { tier: 'professional', price: professional },
      { tier: 'premium', price: premium },
    ] as ServiceItem['prices'],
    ...more,
  });
const FOOT = dual(1, '合成足浴');
const FACE = dual(2, '合成护理', 33800, 39800);
/** 不是价目表双价、但分三档的老项目 */
const TIERED = arrangeItem(3, '合成按摩', {
  prices: [
    { tier: 'standard', price: 10000 },
    { tier: 'professional', price: 13800 },
    { tier: 'premium', price: 16800 },
  ] as ServiceItem['prices'],
});
const PLAIN = arrangeItem(4, '合成头疗');

/** 81 资深排第一，82 专业排第二，83 资深、84 专业在后面 */
const techs = (): BoardTechnician[] => [idleTech(81, { grade: 'premium' }), idleTech(82), idleTech(83, { grade: 'premium' }), idleTech(84)];

const session = (item: ServiceItem, tech: number, tier: RoomSessionView['tier']): RoomSessionView => ({
  id: 700 + tech,
  sessionNo: `ZD-${tech}`,
  visitId: 10,
  technicianId: tech,
  techNo: String(tech),
  techName: `技师${tech}`,
  itemId: item.id,
  itemName: item.name,
  callType: 'rotation',
  clocks: 1,
  minutes: 90,
  status: 'waiting',
  startedAt: null,
  plannedEnd: null,
  endedAt: null,
  amount: 23800,
  unitPrice: 23800,
  tier,
  needsTagCheck: false,
});
const roomWith = (s: RoomSessionView): RoomCard =>
  arrangeRoom('F301', 2, {
    status: 'in_use',
    guests: [{ registrationId: 5, visitId: 10, tagCode: 'A001', guest: '合成客人', sessions: [s], pending: null, queued: [] } as unknown as RoomGuestView],
  });

interface Asked {
  title: string;
  prompt: string;
  options?: { label: string; sub?: string; value: string }[];
}
/** 跑起页面上的那一套操作：问的话按顺序答，提交的请求收下来 */
function ops(o: { rules?: TechnicianRules; techs?: BoardTechnician[]; loadTechs?: () => Promise<BoardTechnician[]>; items?: ServiceItem[]; rooms?: RoomCard[]; answers: string[] }) {
  const asked: Asked[] = [];
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const refused: string[] = [];
  const answers = [...o.answers];
  const ctx = {
    kit: {
      askFor: (a: Asked) => {
        asked.push(a);
        return Promise.resolve(answers.shift() ?? null);
      },
    },
    say: () => undefined,
    no: (title: string) => void refused.push(title),
    fail: (title: string) => void refused.push(title),
    holds: { tech: { text: () => undefined, named: () => [], waitOk: () => Promise.resolve(true), run: async (_p: unknown, fn: () => Promise<unknown>) => void (await fn()) } },
    board: { limits: { swapTechMinutes: 15, revokeMinutes: 15, freeAfterClockOffMinutes: 0 }, tagCheck: true },
    rooms: o.rooms ?? [],
    techs: o.techs ?? techs(),
    clock: { rules: { skipNeedsReason: true, defaultMinutes: 60 }, techRules: o.rules ?? byGrade },
    itemsFor: () => o.items ?? [FOOT, FACE, TIERED, PLAIN],
    bill: {
      submit: (build: (key: string) => { url: string; body: Record<string, unknown> }) => {
        const r = build('key');
        sent.push({ url: r.url, body: r.body });
        return Promise.resolve(true);
      },
    },
    can: () => true,
    now: Date.parse('2026-12-31T12:00:00Z'),
    refresh: () => undefined,
    refetchClock: () => undefined,
    loadAssignClock: async () => ({ technicians: o.loadTechs ? await o.loadTechs() : (o.techs ?? techs()), techRules: o.rules ?? byGrade, rules: { skipNeedsReason: true } }),
  } as unknown as RoomOpsCtx;
  let api: ReturnType<typeof useRoomOps> | undefined;
  const Probe = () => {
    api = useRoomOps(ctx);
    return null;
  };
  renderToStaticMarkup(h(Probe));
  return { api: api!, asked, sent, refused };
}
const labels = (a: Asked | undefined) => (a?.options ?? []).map((x) => x.label.replace(/ .*/, ''));

afterEach(() => vi.unstubAllGlobals());

describe('换技师：只在做得了这张钟单那一档的技师里轮、里选', () => {
  it('专业价的钟：排第一的是资深技师，「轮钟」轮到下一位专业技师，列表里没有资深技师', async () => {
    const p = ops({ answers: ['rotation', ''] });
    await p.api.swapTech(roomWith(session(FOOT, 84, 'professional')));
    expect(p.asked[0]!.options![0]).toMatchObject({ label: '轮钟', sub: expect.stringContaining('82 号') as unknown as string });
    expect(labels(p.asked[0]).filter((x) => /^\d/.test(x))).toEqual(['82']);
    expect(p.sent).toEqual([{ url: '/api/room-center/rooms/301/swap-tech', body: expect.objectContaining({ technicianId: 82, callType: 'rotation' }) as unknown as Record<string, unknown> }]);
  });

  it('资深价的钟反过来：轮到资深技师；敲专业技师的工号写明做不了，不提交', async () => {
    const p = ops({ answers: ['#82'] });
    await p.api.swapTech(roomWith(session(FOOT, 83, 'premium')));
    expect(p.asked[0]!.options![0]!.sub).toContain('81 号');
    expect(p.refused).toEqual(['82 号是专业技师，做不了这一档']);
    expect(p.sent).toEqual([]);
  });

  it('不是双价、但分档的项目一样（服务端按这一条明细的档核对，不只核对双价项目）', async () => {
    const p = ops({ answers: ['rotation', ''] });
    await p.api.swapTech(roomWith(session(TIERED, 84, 'professional')));
    expect(p.sent[0]!.body.technicianId).toBe(82);
  });

  it('价格不跟技师等级走、只有一个价的：照旧按排位轮', async () => {
    const free = ops({ rules: noGrade, answers: ['rotation', ''] });
    await free.api.swapTech(roomWith(session(FOOT, 84, 'professional')));
    expect(free.sent[0]!.body.technicianId).toBe(81);
    const plain = ops({ answers: ['rotation', ''] });
    await plain.api.swapTech(roomWith(session(PLAIN, 84, 'standard')));
    expect(plain.sent[0]!.body.technicianId).toBe(81);
  });
});

describe('换项目换成双价项目：按哪一档计价', () => {
  it('资深技师接着做：按资深价提交，问原因那一句写明档位与价钱', async () => {
    const p = ops({ answers: ['合成护理', ''] });
    await p.api.changeItem(roomWith(session(FOOT, 83, 'premium')));
    expect(p.asked[1]!.prompt).toContain('83 号接着做，按资深价 ¥398');
    expect(p.sent[0]!.body).toMatchObject({ itemId: FACE.id, tier: 'premium', expectedTotal: 39800 });
    expect(p.sent[0]!.body).not.toHaveProperty('technicianId');
  });

  it('原技师做不了、另派：照客人原来那一档，只在这一档的技师里轮', async () => {
    const list = techs().map((t) => (t.id === 84 ? { ...t, allItems: false } : t));
    const p = ops({ techs: list, answers: ['合成护理', ''] });
    await p.api.changeItem(roomWith(session(FOOT, 84, 'professional')));
    expect(p.sent[0]!.body).toMatchObject({ tier: 'professional', expectedTotal: 33800, technicianId: 82, callType: 'rotation' });
    const vip = ops({ techs: techs().map((t) => (t.id === 83 ? { ...t, allItems: false } : t)), answers: ['合成护理', ''] });
    await vip.api.changeItem(roomWith(session(FOOT, 83, 'premium')));
    expect(vip.sent[0]!.body).toMatchObject({ tier: 'premium', expectedTotal: 39800, technicianId: 81, callType: 'rotation' });
  });

  it('原来那一档新项目没有的按专业价；价格不跟技师等级走的照旧；不是双价的不定档', () => {
    expect(changeTierOf(FACE, null, 'standard', byGrade)).toBe('professional');
    expect(changeTierOf(FACE, null, null, byGrade)).toBe('professional');
    expect(changeTierOf(FACE, idleTech(81, { grade: 'premium' }), 'professional', byGrade)).toBe('premium');
    expect(changeTierOf(FACE, null, 'premium', noGrade)).toBeNull();
    expect(changeTierOf(TIERED, null, 'premium', byGrade)).toBeNull();
    // 没定档的分档老项目：各等级都能做、按自己的等级计价（与以前一样）
    expect(cantServe(idleTech(81, { grade: 'premium' }), TIERED, byGrade, null)).toBeNull();
  });
});

describe('排候排的技师（F9 / 操作里的按钮）', () => {
  const waiting = (reg: number, tag: string, item: ServiceItem, since: string, more: Partial<RoomGuestView> = {}) =>
    ({
      registrationId: reg,
      visitId: reg,
      tagCode: tag,
      guest: tag,
      sessions: [],
      queued: [],
      since,
      vip: false,
      priorityProtected: false,
      pending: { itemId: item.id, itemName: item.name, tier: 'professional', quantity: 1 },
      ...more,
    }) as unknown as RoomGuestView;
  const room = (code: string, guests: RoomGuestView[]) => arrangeRoom(code, 2, { status: 'in_use', guests });
  // H302 的客人是 VIP、等得最久：全店的先后排在最前
  const other = room('H302', [waiting(1, 'A8062', FOOT, '2026-12-31T08:00:00Z', { vip: true })]);
  const mine = room('F301', [waiting(2, 'A6006', FOOT, '2026-12-31T10:00:00Z'), waiting(3, 'A6007', FOOT, '2026-12-31T09:00:00Z')]);

  it('外机刚签到：直接排、选房 F9 和全店 F9 都先查一次，筛选、轮钟、手敲工号用同一份新名单', async () => {
    for (const via of ['直接排', '选房', '全店']) {
      const loadTechs = vi.fn(() => Promise.resolve(techs()));
      const p = ops({ techs: [], loadTechs, rooms: [mine], answers: [via === '选房' ? '#82' : 'rotation'] });
      if (via === '直接排') await p.api.assign(mine, mine.guests[1]!);
      else await p.api.assignNext(via === '选房' ? mine : null);
      expect(loadTechs).toHaveBeenCalledTimes(1);
      expect(p.asked[0]!.options![0]!.sub).toContain('82 号');
      expect(p.sent[0]!.body).toMatchObject({ registrationId: 3, technicianId: 82, callType: via === '选房' ? 'designated' : 'rotation', expectedTotal: 23800 });
    }
  });

  it('名单刷新失败时不能拿缓存派钟，也不说没人可排', async () => {
    const p = ops({ loadTechs: () => Promise.reject(new Error('网络中断')), rooms: [mine], answers: ['rotation'] });
    await p.api.assignNext(mine);
    expect(p.refused).toEqual(['技师名单刷新失败']);
    expect(p.asked).toEqual([]);
    expect(p.sent).toEqual([]);
  });

  it('选中的房里有候排客人：先排这间的（等得久的在前），标题写明哪一间；不跳去别的房间', async () => {
    const p = ops({ rooms: [other, mine], answers: ['rotation'] });
    await p.api.assignNext(mine);
    expect(p.asked[0]!.title).toContain('F301');
    expect(p.asked[0]!.title).toContain('手牌 A6007');
    expect(p.sent).toEqual([
      { url: '/api/room-center/rooms/301/assign', body: expect.objectContaining({ registrationId: 3, technicianId: 82, tier: 'professional' }) as unknown as Record<string, unknown> },
    ]);
  });

  it('这间的现在没有空闲、会做的：也停在这间，能点在钟上的（点钟等钟）', async () => {
    const busy = techs().map((t) => ({ ...t, busy: { status: 'serving' } as unknown as BoardTechnician['busy'] }));
    const p = ops({ techs: busy, rooms: [other, mine], answers: ['#84'] });
    await p.api.assignNext(mine);
    expect(p.asked[0]!.options![0]!.sub).toBe('现在没有空闲、会做的');
    expect(p.sent[0]!.body).toMatchObject({ registrationId: 3, technicianId: 84, callType: 'designated' });
  });

  it('没选中、或选中的房里没有候排：照旧按全店的先后（VIP 优先）', async () => {
    for (const sel of [null, room('F302', [])]) {
      const p = ops({ rooms: [mine, other], answers: ['rotation'] });
      await p.api.assignNext(sel);
      expect(p.asked[0]!.title).toContain('手牌 A8062');
      expect(p.sent[0]!.url).toBe('/api/room-center/rooms/302/assign');
    }
  });
});

describe('选技师的选项写男女（客人常指定男技师、女技师）', () => {
  const list = () => techs().map((t) => ({ ...t, gender: t.id === 82 ? 'female' : 'male' }) as BoardTechnician);
  it('康美养生：换技师、排技师的列表与「轮到谁」工号名字旁边写男 / 女', async () => {
    const p = ops({ techs: list(), answers: [] });
    await p.api.swapTech(roomWith(session(FOOT, 83, 'professional')));
    expect(p.asked[0]!.options!.map((x) => x.label)).toEqual(['轮钟', '82 号 技师82 · 女', '84 号 技师84 · 男']);
    expect(p.asked[0]!.options![0]!.sub).toBe('轮到 82 号 技师82 · 女');
  });
});

describe('选技师：接下来有预约的、列不下的', () => {
  // 用例里的「现在」就是这台机器的钟（没连门店系统时 serverNowMs 就是它），预约的时刻从现在往后推
  const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
  const booked = (id: number, minutes: number, hold = 30): BoardTechnician => idleTech(id, { booking: { startsAt: inMinutes(minutes), locked: minutes <= hold, lockFrom: inMinutes(minutes - hold) } });

  it('轮钟跳过这一钟会撞上预约的（服务端派给他会拒绝、算「该派给谁」也不算他）；离预约还早的照轮', async () => {
    // 项目 60 分钟：82 号 80 分钟后有预约、提前 30 分钟锁定，撞；84 号 3 小时后有预约，不撞
    const p = ops({ techs: [booked(82, 80), booked(84, 180), idleTech(86)], answers: ['rotation', ''] });
    await p.api.swapTech(roomWith(session(PLAIN, 90, null)));
    expect(p.asked[0]!.options![0]!.sub).toContain('轮到 84 号');
    expect(p.asked[0]!.options!.slice(1).map((x) => x.sub)).toEqual([expect.stringMatching(/^空闲 · \d\d:\d\d 有预约$/), expect.stringMatching(/^空闲 · /), '空闲']);
    expect(p.sent[0]!.body.technicianId).toBe(84);
    // 都撞：照实说没有，不拿撞预约的去提交
    const none = ops({ techs: [booked(82, 10)], answers: ['rotation'] });
    await none.api.swapTech(roomWith(session(PLAIN, 90, null)));
    expect(none.asked[0]!.options!.map((x) => x.sub)).toEqual(['现在没有空闲、会做的', expect.stringMatching(/有预约，已锁给预约的客人$/)]);
    expect(none.sent).toEqual([]);
  });

  it('列得下照工号；列不下先列空着的，写明还有几位没列、敲 #工号 照样选得到', async () => {
    const busy = (id: number) => idleTech(id, { busy: { sessionId: id, status: 'serving' } });
    const eight = ops({ techs: [busy(1), ...[2, 3, 4, 5, 6, 7, 8].map((n) => idleTech(n))], answers: [] });
    await eight.api.swapTech(roomWith(session(PLAIN, 90, null)));
    expect(labels(eight.asked[0]).slice(1)).toEqual(['01', '02', '03', '04', '05', '06', '07', '08']);
    expect(eight.asked[0]!.prompt).not.toContain('没列');
    const many = [1, 2, 3, 4, 5, 6, 7, 8].map(busy).concat(
      [9, 10, 11].map((n) => idleTech(n)),
      idleTech(12, { state: 'rest' }),
    );
    const p = ops({ techs: many, answers: ['#08', ''] });
    await p.api.swapTech(roomWith(session(PLAIN, 90, null)));
    expect(labels(p.asked[0]).slice(1)).toEqual(['09', '10', '11', '12', '01', '02', '03', '04']);
    expect(p.asked[0]!.prompt).toContain('还有 4 位没列，敲 #工号 一样能选');
    expect(p.sent[0]!.body).toMatchObject({ technicianId: 8, callType: 'designated' });
  });
});

describe('安排记录里改技师', () => {
  it('只列做得了这张钟单那一档的；敲做不了的工号当场说明，不提交', async () => {
    const record = {
      sessionId: 9,
      sessionNo: 'ZD-9',
      visitId: 10,
      tagCode: 'A001',
      itemId: FOOT.id,
      itemName: FOOT.name,
      tier: 'professional',
      technicianId: 84,
      techNo: '84',
      techName: '技师84',
      amount: 23800,
      clocks: 1,
      status: 'done',
      allowed: ['technician'],
      amendments: [],
    };
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ date: '2026-12-31', records: [record] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const p = ops({ answers: ['9', 'technician', '#81'] });
    await p.api.records();
    expect(labels(p.asked[2])).toEqual(['82']);
    expect(p.refused).toEqual(['81 号是资深技师，做不了这一档']);
    expect(p.sent).toEqual([]);
    const ok = ops({ answers: ['9', 'technician', '82', '合成：记错了'] });
    await ok.api.records();
    expect(ok.sent[0]!.body).toMatchObject({ kind: 'technician', technicianId: 82, expectedTotal: 23800 });
  });
});

describe('钟房按预约派钟（客人到店、前台还没点）', () => {
  const book = async (answers: string[], rules = byGrade) => {
    vi.stubGlobal('fetch', () => Promise.resolve(new Response(JSON.stringify({ tags: [{ code: 'A001', visit: { id: 10 } }] }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const sent: Record<string, unknown>[] = [];
    const toasts: string[] = [];
    await dispatchBooking({ tagCode: 'A001', itemId: FOOT.id, carry: { id: 9, no: 'YY-1', technicianId: 83, note: '合成预约' } }, {
      board: { technicians: techs(), techRules: rules, rules: { skipNeedsReason: true } },
      items: [FOOT],
      kit: { askFor: () => Promise.resolve(answers.shift() ?? null) },
      toast: (t: { title: string }) => void toasts.push(t.title),
      op: {
        submit: (build: (key: string) => { body: Record<string, unknown> }) => {
          sent.push(build('key').body);
          return Promise.resolve(true);
        },
      },
      holds: { text: () => undefined, named: () => [], waitOk: () => Promise.resolve(true), run: async (_p: unknown, fn: () => Promise<unknown>) => void (await fn()) },
      onDone: () => undefined,
    } as unknown as Parameters<typeof dispatchBooking>[1]);
    expect(toasts).toEqual([]);
    return sent[0];
  };
  it('康美养生套用技师预约：预约写了档的照预约，没写的按约的这位技师的等级（以前当成专业价，资深技师的套不上）', () => {
    const senior = idleTech(81, { grade: 'premium' });
    const tier = bookedTierOf(FOOT, null, senior, byGrade);
    expect(tier).toBe('premium');
    expect(cantServe(senior, FOOT, byGrade, dualTierOf(FOOT, tier))).toBeNull();
    expect(bookedTierOf(FOOT, null, idleTech(82), byGrade)).toBe('professional');
    expect(bookedTierOf(FOOT, 'professional', senior, byGrade)).toBe('professional');
    expect(bookedTierOf(FOOT, 'standard', senior, byGrade)).toBe('premium');
    // 价格不跟等级走、没约技师、不是双价的：照旧（登记时问，或按技师的等级）
    expect([bookedTierOf(FOOT, null, senior, noGrade), bookedTierOf(FOOT, null, null, byGrade), bookedTierOf(PLAIN, null, senior, byGrade), bookedTierOf(null, 'premium', senior, byGrade)]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('预约的是资深技师：按资深价提交；换成专业技师按专业价；价格不跟等级走的照旧按专业价', async () => {
    expect(await book(['booked'])).toMatchObject({ technicianId: 83, tier: 'premium', expectedTotal: 27800 });
    expect(await book(['#82'])).toMatchObject({ technicianId: 82, tier: 'professional', expectedTotal: 23800 });
    expect(await book(['booked'], noGrade)).toMatchObject({ technicianId: 83, tier: 'professional', expectedTotal: 23800 });
  });
});
