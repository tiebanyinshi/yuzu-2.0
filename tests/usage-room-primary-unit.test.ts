// 店主 2026-12-20（docs/CRM_ROOM_FLOW.md 第 75 节）：棋牌房、轰趴房这类开房计时房只挂一位主手牌，房里别的客人登记了不挂房费，主手牌能换。
// 这里是秒级、不连数据库的那几条：哪种房能登记客人、卡片上怎么写、房费挂谁、点单零售挂账问谁、房间页刷手牌认哪一间。
// 服务端（加人不收、换主手牌后结束挂新主手牌、登记的客人结账自动移出、主手牌结账要先换）见 tests/usage-room-primary.test.ts。

import { expect } from 'vitest';
import { test } from './steps';
import { usageClosedText, usageGuestText, usageHostsGuests, usageOthers, usagePrimary, type UsageDetail, type UsageGuestView } from '../src/shared/usages';
import type { RoomCard } from '../src/shared/room-center';
import { chargeableRoom, roomChargeTargets, tagOpenAt } from '../src/client/features/frontline/roomDeskModel';

const person = (visitId: number, tagCode: string, payer: boolean, leftAt: string | null = null): UsageGuestView => ({ visitId, tagCode, payer, joinedAt: '2026-12-20T10:00:00.000Z', leftAt });
type U = Pick<UsageDetail, 'visitId' | 'tagCode' | 'guests' | 'people' | 'perPerson' | 'payerVisitId' | 'payerTagCode'>;
const usage = (o: Partial<U> = {}): U => ({ visitId: 1, tagCode: 'A001', guests: 4, people: null, perPerson: false, ...o });
const room = (u: U | null, o: { guests?: { visitId: number; tagCode: string }[]; stay?: { visitId: number; tagCode: string } } = {}) =>
  ({ usage: u, wormhole: null, guests: o.guests ?? [], hotel: o.stay ? { stay: o.stay } : null }) as unknown as Pick<RoomCard, 'usage' | 'guests' | 'hotel' | 'wormhole'>;

test('哪种房能在房里登记客人（usageHostsGuests）', async ({ step }) => {
  await step('开单即占用的棋牌房、轰趴房、派对房、娱乐室能；电竞房（一台一张手牌）不能', () => {
    for (const t of ['棋牌房', '轰趴房', '宠物轰趴房', '派对房', '娱乐室']) expect(usageHostsGuests(t, []), t).toBe(true);
    for (const t of ['电竞房', '大厅电竞']) expect(usageHostsGuests(t, []), t).toBe(false);
  });
  await step('台位、按人按小时的房型（规则里的休闲娱乐台位）不走这一条', () => {
    expect(usageHostsGuests('桌球', ['桌球'])).toBe(false);
    expect(usageHostsGuests('棋牌房', ['桌球'])).toBe(true);
    expect(usageHostsGuests('棋牌房', ['棋牌房'])).toBe(false);
  });
});

test('房费挂谁、卡片上怎么写（usagePrimary、usageOthers、usageGuestText）', async ({ step }) => {
  await step('没加过人：主手牌就是开单的那位，卡片照旧写「手牌 · 人数」', () => {
    const u = usage();
    expect(usagePrimary(u)).toEqual({ visitId: 1, tagCode: 'A001' });
    expect(usageOthers(u)).toEqual([]);
    expect(usageGuestText(u)).toBe('手牌 A001 · 4 人');
  });
  await step('升级前的服务端没有主手牌那两项：取开单的那位', () => {
    expect(usagePrimary({ visitId: 7, tagCode: 'B007' })).toEqual({ visitId: 7, tagCode: 'B007' });
  });
  await step('加了两位、主手牌换成第二位：主手牌写新的那位，另登记的不算主手牌、不算已经移出的', () => {
    const u = usage({
      payerVisitId: 2,
      payerTagCode: 'A002',
      people: [person(1, 'A001', false), person(2, 'A002', true), person(3, 'A003', false), person(4, 'A004', false, '2026-12-20T11:00:00.000Z')],
    });
    expect(usagePrimary(u)).toEqual({ visitId: 2, tagCode: 'A002' });
    expect(usageOthers(u).map((p) => p.tagCode)).toEqual(['A001', 'A003']);
    expect(usageGuestText(u)).toBe('主手牌 A002 · 另登记 2 位 · 4 人');
  });
  await step('只剩主手牌一位（别的都移出了）：不写另登记', () => {
    const u = usage({ people: [person(1, 'A001', true), person(3, 'A003', false, '2026-12-20T11:00:00.000Z')] });
    expect(usageGuestText(u)).toBe('主手牌 A001 · 4 人');
  });
  await step('按人按小时的（电竞房、拼豆房）不走主手牌：没有另登记，卡片照旧', () => {
    const u = usage({ perPerson: true, people: [person(1, 'A001', true), person(3, 'A003', false)] });
    expect(usageOthers(u)).toEqual([]);
    expect(usageGuestText(u)).toBe('手牌 A001 · 4 人');
  });
});

test('结束、撤单以后的提示写房费挂着的那张（usageClosedText）', async ({ step }) => {
  const yuan = (cents: number) => `¥${(cents / 100).toFixed(2)}`;
  const fee = { amount: 38800, chargedMinutes: 120, openFee: 0 };
  const said = (f: UsageDetail['fee'], o: Partial<U> = {}) => usageClosedText({ ...usage(o), usageNo: 'SY1', fee: f }, yuan);
  await step('主手牌换过：写现在的主手牌，开单那位可能已经走了', () => {
    const swapped = { payerVisitId: 2, payerTagCode: 'A002' };
    expect(said(fee, swapped)).toBe('SY1 · 手牌 A002；房费 ¥388.00 已挂到手牌 A002');
    expect(said({ ...fee, openFee: 1000 }, swapped)).toBe('SY1 · 手牌 A002；房费 ¥388.00、开台费 ¥10.00 已挂到手牌 A002');
  });
  await step('没换过的照旧写开单那位；撤单没有房费就不写', () => {
    expect(said(fee)).toBe('SY1 · 手牌 A001；房费 ¥388.00 已挂到手牌 A001');
    expect(said(null)).toBe('SY1 · 手牌 A001');
  });
});

test('点单、零售、开瓶费问挂谁（roomChargeTargets）', async ({ step }) => {
  const sub = () => '做项目';
  await step('主手牌排第一（写明房费挂这张），再是房里登记着的客人，再是做项目的客人；同一位只列一次', () => {
    const u = usage({ payerVisitId: 2, payerTagCode: 'A002', people: [person(1, 'A001', false), person(2, 'A002', true)] });
    const list = roomChargeTargets(
      room(u, {
        guests: [
          { visitId: 1, tagCode: 'A001' },
          { visitId: 9, tagCode: 'A009' },
        ],
      }),
      sub,
    );
    expect(list).toEqual([
      { visitId: 2, tagCode: 'A002', sub: '主手牌（房费挂这张）' },
      { visitId: 1, tagCode: 'A001', sub: '登记在房里' },
      { visitId: 9, tagCode: 'A009', sub: '做项目' },
    ]);
  });
  await step('按人按小时的写「付费人」；没开使用单的房只列做项目的客人、在住的客房', () => {
    expect(roomChargeTargets(room(usage({ perPerson: true })), sub)[0]?.sub).toBe('付费人');
    expect(roomChargeTargets(room(null, { stay: { visitId: 5, tagCode: 'C005' }, guests: [{ visitId: 6, tagCode: 'C006' }] }), sub).map((x) => [x.tagCode, x.sub])).toEqual([
      ['C005', '在住客房'],
      ['C006', '做项目'],
    ]);
  });
});

test('房间页刷手牌认哪一间（tagOpenAt）：认主手牌', async ({ step }) => {
  await step('换了主手牌以后刷新主手牌认到这一间，刷原来开单的那张不再认作开着这一间', () => {
    const r = room(usage({ payerVisitId: 2, payerTagCode: 'A002', people: [person(1, 'A001', false), person(2, 'A002', true)] }));
    expect(tagOpenAt([r], 'A002')).toBe(r);
    expect(tagOpenAt([r], 'A001')).toBeNull();
  });
  await step('没加过人：照旧认开单的那张', () => {
    const r = room(usage());
    expect(tagOpenAt([r], 'A001')).toBe(r);
  });
});

// 试营业前排查 2026-12-31（leisure-2）：轰趴房勾了「能挂开瓶费」，页面上的「开瓶费」「零售 / 杂项」只看做康美项目的客人，开着使用单也一直是灰的
test('零售、开瓶费能不能点（chargeableRoom）：房里得有客人，使用单上的也算', async ({ step }) => {
  const at = (status: RoomCard['status'], u: U | null, guests: { visitId: number; tagCode: string }[] = []) =>
    ({ ...room(u, { guests }), status }) as unknown as Pick<RoomCard, 'status' | 'usage' | 'guests'>;
  await step('开着使用单的轰趴房、有人做项目的技师房能点', () => {
    expect(chargeableRoom(at('in_use', usage()))).toBe(true);
    expect(chargeableRoom(at('in_use', null, [{ visitId: 3, tagCode: 'A003' }]))).toBe(true);
  });
  await step('空着的、在用但看不到客人的（只看房态的账户）不能点', () => {
    expect(chargeableRoom(at('free', null))).toBe(false);
    expect(chargeableRoom(at('in_use', null))).toBe(false);
  });
});
