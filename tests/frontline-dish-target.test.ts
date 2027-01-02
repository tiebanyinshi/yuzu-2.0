// 吧台、点单页敲一个号找「点给谁」（dishOrderKit.ts 的 whichTarget，两页共用）：点不了的当场说，说的是这个岗位照着就能做的（试营业前排查，2026-12-31）。
import { expect } from 'vitest';
import { test } from './steps';
import { closedText, onThisTag, tableBillOf, whichTarget } from '../src/client/features/frontline/dishOrderKit';
import { closedProblem } from '../src/client/features/frontline/orderDeskSeat';
import type { DiningGuest, TablesBoard } from '../src/shared/dining';
import { ALL_PERMISSIONS } from '../src/shared/permissions';
import { positionDefaults, type BuiltinPositionKey } from '../src/shared/positions';

const none = { status: 'rejected' as const, reason: null };
const table = (name: string) => ({ id: 1, name, session: null }) as unknown as TablesBoard['tables'][number];

/** 这个岗位（默认权限）在吧台 / 点单页敲这个号：选中了谁、页面说了什么 */
const enter = async (position: BuiltinPositionKey, o: Partial<Parameters<typeof whichTarget>[0]> & { code: string }) => {
  const said: string[] = [];
  const session = { staff: { role: 'cashier', position }, permissions: positionDefaults(position, ALL_PERMISSIONS) };
  const kit = { session, askFor: async () => null } as unknown as Parameters<typeof whichTarget>[0]['kit'];
  const t = await whichTarget({ kit, toast: (x) => void said.push([x.title, x.body].filter(Boolean).join('｜')), byTag: none, byRoom: none, table: undefined, again: '点', ...o });
  return { t, said };
};

test('敲的桌还没开台：提示写这个岗位做得到的', async ({ step }) => {
  await step('看得到桌台页、能开台的岗位照旧叫他去开', async () => {
    for (const p of ['dining.staff', 'front.staff'] as const)
      expect(await enter(p, { code: 'A03', table: table('A03'), again: '点菜' })).toEqual({ t: null, said: ['桌 A03 还没开台｜先到桌台页开台，再回来点菜'] });
  });
  await step('娱乐部没有「桌台」页签、康美部没有开台的权限：不叫他们去桌台页', async () => {
    for (const p of ['ent.staff', 'ent.lead', 'kangmei.staff'] as const)
      expect(await enter(p, { code: 'A03', table: table('A03') })).toEqual({ t: null, said: ['桌 A03 还没开台｜请前厅部或餐饮部开台，再回来点；客人有手牌就改敲手牌'] });
  });
});

test('按房号找到客人、那间房没开放点单：选人这一刻就说，说怎么点得成', async ({ step }) => {
  const guest = (p: Partial<DiningGuest> = {}) => ({
    status: 'fulfilled' as const,
    value: {
      visitId: 7,
      tagCode: 'A8061',
      zone: 'male',
      guest: '散客',
      checkedInAt: '2026-12-31T04:00:00.000Z',
      pending: [],
      roomNo: null,
      via: 'room',
      deliverRoom: 'R201',
      ...p,
    } satisfies DiningGuest,
  });
  const rest = [
    { outlet: 'restaurant', byTag: false },
    { outlet: 'water', byTag: true },
    { outlet: 'fruit', byTag: true },
  ] satisfies DiningGuest['roomClosed'];
  await step('休息床一处都没开：水吧、果吧改敲手牌，餐厅的菜要选桌台；人照样选中（看点菜单、催菜用得着）', async () => {
    const r = await enter('dining.staff', { code: 'R201', byRoom: guest({ roomClosed: rest }) });
    expect(r.said).toEqual(['房 R201 没有开放餐饮、水吧、果吧点单｜水吧、果吧改敲手牌 A8061 就能下；餐饮的菜要选桌台点，酒水改敲手牌 A8061 就能下']);
    expect(r.t).toMatchObject({ kind: 'guest', g: { visitId: 7 } });
  });
  await step('吧台只说水吧、果吧；敲的号没当手牌对上、服务端当房号找到的（byTag）一样', async () => {
    const sells = ['water', 'fruit'] as const;
    expect((await enter('ent.staff', { code: 'R201', byTag: guest({ roomClosed: rest }), sells })).said).toEqual(['房 R201 没有开放水吧、果吧点单｜水吧、果吧改敲手牌 A8061 就能下']);
    expect((await enter('ent.staff', { code: 'R201', byRoom: guest({ roomClosed: rest.slice(0, 1) }), sells })).said).toEqual([]);
  });
  await step('点单页一直写着、下单键上写的也是这一句：只说单里有的那几处；下得了的不写（原来照样能按，下了才被拒）', () => {
    const g = guest({ roomClosed: rest }).value;
    const line = (outlet: 'restaurant' | 'water' | 'fruit') => ({ dish: { outlet } });
    expect(closedText(g)).toEqual({ title: '房 R201 没有开放餐饮、水吧、果吧点单', how: '水吧、果吧改敲手牌 A8061 就能下；餐饮的菜要选桌台点，酒水改敲手牌 A8061 就能下', all: true });
    expect(closedProblem({ kind: 'guest', g }, [line('water')])).toBe('房 R201 没有开放水吧点单：水吧改敲手牌 A8061 就能下');
    expect(closedProblem({ kind: 'guest', g }, [line('water'), line('restaurant')])).toBe('房 R201 没有开放餐饮、水吧点单：水吧改敲手牌 A8061 就能下；餐饮的菜要选桌台点，酒水改敲手牌 A8061 就能下');
    // 单里餐厅的只有酒水（2027-01-02 起谁点都不用选桌）：改敲手牌就行，不叫他选桌
    expect(closedProblem({ kind: 'guest', g }, [{ dish: { outlet: 'restaurant', group: '酒水' } }])).toBe('房 R201 没有开放餐饮点单：餐饮改敲手牌 A8061 就能下');
    const water = guest({ roomClosed: rest.slice(0, 1) }).value;
    expect(closedProblem({ kind: 'guest', g: water }, [line('water'), { dish: null }])).toBeNull();
    expect(closedText(water)!.all).toBe(false);
    expect([closedProblem({ kind: 'guest', g }, []), closedProblem({ kind: 'table' }, [line('water')]), closedProblem(null, []), closedText(guest().value)]).toEqual([null, null, null, null]);
  });
  await step('照提示滴他的手牌：房间没开放点单的换得过去，不是「本次已刷」；别的照旧', () => {
    const target = (p: Partial<DiningGuest>) => ({ kind: 'guest' as const, g: guest(p).value });
    expect(onThisTag(target({ roomClosed: rest }), 'A8061')).toBe(false);
    expect(onThisTag(target({}), 'A8061')).toBe(true); // 房间开着：照旧送到房间，滴同一张不改
    expect(onThisTag(target({ roomClosed: rest.slice(0, 1) }), 'A8061', ['water', 'fruit'])).toBe(true); // 吧台：只有餐饮没开，一样
    expect(onThisTag(target({ via: 'tag', deliverRoom: undefined }), 'A8061')).toBe(true);
    expect([onThisTag(target({}), 'A8062'), onThisTag({ kind: 'table' }, 'A8061'), onThisTag(null, 'A8061')]).toEqual([false, false, false]);
  });
  await step('都开着、按手牌找到的：不说', async () => {
    for (const p of [{}, { via: 'tag', deliverRoom: undefined }] satisfies Partial<DiningGuest>[]) expect((await enter('dining.staff', { code: 'R201', byRoom: guest(p) })).said).toEqual([]);
  });
});

// 拼台（8.1.39）：原来只认桌上的主单——桌台页选拼台的那张点「加菜」变成「这一桌已经不在用餐中了」，手敲桌号只给主单，菜记到同桌别人的账上
test('拼台的桌：点给哪一张单要认得、要问清楚', async ({ step }) => {
  const shared = {
    ...table('A04'),
    area: '大厅',
    session: { id: 11, sessionNo: 'KT-0001', guests: 4, guestLabel: '', memberName: '李女士', kind: 'regular' },
    shared: [{ id: 12, sessionNo: 'KT-0002', guests: 2, guestLabel: '靠窗两位', amount: 0, kind: 'buffet' }],
  } as unknown as TablesBoard['tables'][number];
  await step('按开台编号找：主单、拼台的那张都找得到；刷手牌开的台不算（挂手牌点）；不在用餐的没有', () => {
    const tables = [table('A03'), shared, { ...table('B01'), session: { id: 21, kind: 'tag' } } as unknown as TablesBoard['tables'][number]];
    expect(tableBillOf(tables, 11)).toEqual({ bill: { sessionId: 11, name: 'A04', guests: 4, label: '李女士' }, area: '大厅', buffet: false });
    expect(tableBillOf(tables, 12)).toEqual({ bill: { sessionId: 12, name: 'A04', guests: 2, label: '靠窗两位' }, area: '大厅', buffet: true });
    expect([tableBillOf(tables, 21), tableBillOf(tables, 99)]).toEqual([null, null]);
  });
  await step('手敲桌号：两张单都列出来问点给谁，选哪张就点给哪张；没拼台的照旧直接用', async () => {
    const asked: { label: string; sub?: string }[][] = [];
    const kit = {
      session: null,
      askFor: async (q: { options: { label: string; sub?: string; value: string }[] }) => (asked.push(q.options.map(({ label, sub }) => ({ label, sub }))), '1'),
    } as unknown as Parameters<typeof whichTarget>[0]['kit'];
    const find = (t: TablesBoard['tables'][number]) => whichTarget({ kit, toast: () => undefined, code: 'A04', byTag: none, byRoom: none, table: t, again: '点菜' });
    expect(await find(shared)).toEqual({ kind: 'table', sessionId: 12, name: 'A04', guests: 2, label: '靠窗两位' });
    expect(asked).toEqual([
      [
        { label: '桌 A04 · 李女士', sub: '4 位 · 桌台结账 · 单 KT-0001' },
        { label: '桌 A04 · 靠窗两位', sub: '拼台 · 2 位 · 单 KT-0002' },
      ],
    ]);
    expect(await find({ ...shared, shared: [] })).toEqual({ kind: 'table', sessionId: 11, name: 'A04', guests: 4, label: '李女士' });
    expect(asked).toHaveLength(1);
  });
});
