// 按勾选定 F12 走哪条（店主 2026-12-12 CX78–CX82，docs/CASHIER_REVAMP.md 第 12.7 节）：页面先按左栏的勾选与团员信息（主手牌、已离场）定，
// 服务端的离场核对（leaveRouteOf）再定一次；结账区与小票按离场显示的条件；勾了主手牌、还有在店团员没勾的提示。秒级，不连数据库。
import { readFileSync } from 'node:fs';
import { expect } from 'vitest';
import { test } from './steps';
import { capByTeamGap, leaveRouteOf, type TeamLeavePlan, type TeamSplit } from '../src/shared/group-reception';
import { payMethodsOf, type Mate } from '../src/client/features/frontline/cashierDeskModel';
import { ticksOf } from '../src/client/features/frontline/cashierDeskTeam';
import { AWAY_PAY_OFF } from '../src/client/features/frontline/cashierDeskAway';
import { awayPaymentsOf, leaveDueNote, leavePaymentsOf, leavePayRows, leaveStayBlock, leaveViewOf } from '../src/client/features/frontline/cashierDeskTeamLeave';
import { checkoutBlock } from '../src/client/features/frontline/cashierDeskActions';
import { swapMasterHint } from '../src/client/features/frontline/cashierDeskGoLabel';

const mate = (visitId: number, tagCode: string, extra: Partial<Mate> = {}): Mate => ({ visitId, tagCode, label: '散客', amountCents: 0, lineCount: 0, ...extra });
// 一个团：1 号主手牌，2、3、4 团员
const team = [mate(1, 'B01', { master: true }), mate(2, 'B02'), mate(3, 'B03'), mate(4, 'B04')];

test('ticksOf：按勾选定带哪几张、走哪条', async ({ step }) => {
  await step('只勾了团员、团里还有别人在店：团员离场（焦点在哪不管）', () => {
    expect(ticksOf(team, [2])).toEqual({ payIds: [2], leave: true, unticked: [] });
    expect(ticksOf(team, [2, 3])).toEqual({ payIds: [2, 3], leave: true, unticked: [] });
  });
  await step('勾了主手牌：照常结账；还有在店的团员没勾的列出来', () => {
    expect(ticksOf(team, [1, 2, 3, 4])).toEqual({ payIds: [1, 2, 3, 4], leave: false, unticked: [] });
    const r = ticksOf(team, [1, 3]);
    expect(r.leave).toBe(false);
    expect(r.unticked.map((m) => m.tagCode)).toEqual(['B02', 'B04']);
  });
  await step('已离场的不能手勾：勾了主手牌自动带上，只勾团员时不带', () => {
    const left = [team[0]!, mate(2, 'B02离', { teamLeft: true }), team[2]!, team[3]!];
    expect(ticksOf(left, [1, 3, 4]).payIds).toEqual([1, 2, 3, 4]);
    // 只勾了团员：离场的那张手勾了也不带，照样是团员离场
    expect(ticksOf(left, [2, 3])).toEqual({ payIds: [3], leave: true, unticked: [] });
    // 一张都没勾在店的：不带离场的
    expect(ticksOf(left, [2]).payIds).toEqual([]);
  });
  await step('主手牌已先走：团里还在店的都勾上就是最后一起结，离场的都带上；只勾一部分是团员离场', () => {
    const gone = [mate(1, 'B01离', { master: true, teamLeft: true }), team[1]!, team[2]!];
    expect(ticksOf(gone, [2, 3])).toEqual({ payIds: [1, 2, 3], leave: false, unticked: [] });
    expect(ticksOf(gone, [2])).toEqual({ payIds: [2], leave: true, unticked: [] });
  });
  await step('勾了加进来的别组手牌：照常结账（跨团不办离场）', () => {
    const merged = [...team, mate(9, 'C09', { merged: true })];
    expect(ticksOf(merged, [2, 9])).toMatchObject({ payIds: [2, 9], leave: false });
    expect(ticksOf(merged, [2])).toMatchObject({ payIds: [2], leave: true });
  });
  await step('不是团队（组里没有主手牌）：照勾选原样，不走离场', () => {
    const plain = [mate(1, 'A01'), mate(2, 'A02', { teamLeft: true })];
    expect(ticksOf(plain, [1])).toEqual({ payIds: [1], leave: false, unticked: [] });
    expect(ticksOf(plain, [1, 2]).payIds).toEqual([1, 2]);
  });
});

const split = (visitId: number, tagCode: string, extra: Partial<TeamSplit> = {}): TeamSplit =>
  ({
    visitId,
    tagCode,
    groupId: 7,
    bookingNo: 'TD1',
    dealPrice: null,
    teamName: '一起走',
    payMode: 'partial_self',
    master: false,
    masterTagCode: 'B01',
    leftAt: null,
    lines: [],
    masterAmount: 49900,
    selfAmount: 6800,
    prepaid: 0,
    teamDue: null,
    teamPrepaid: null,
    needPrepay: 6800,
    prepayKind: 'current_bill_prepay',
    blockers: [],
    members: [
      { visitId: 1, tagCode: 'B01', guestLabel: '', master: true, left: false },
      { visitId: 2, tagCode: 'B02', guestLabel: '', master: false, left: false },
      { visitId: 3, tagCode: 'B03', guestLabel: '', master: false, left: false },
    ],
    ...extra,
  }) as TeamSplit;
const plan = (splits: TeamSplit[], extra: Partial<TeamLeavePlan> = {}): TeamLeavePlan => ({
  splits,
  pays: splits.map((s) => s.needPrepay),
  needPrepay: splits.reduce((n, s) => n + s.needPrepay, 0),
  masterAmount: splits.reduce((n, s) => n + s.masterAmount, 0),
  selfAmount: splits.reduce((n, s) => n + s.selfAmount, 0),
  blockers: [],
  ...extra,
});

test('leaveRouteOf 与结账区显示', async ({ step }) => {
  await step('服务端的核对：只勾了团员是离场；带了主手牌、已离场的、勾的是最后几位照常结账', () => {
    expect(leaveRouteOf(plan([split(2, 'B02')]))).toBe('leave');
    expect(leaveRouteOf(plan([split(2, 'B02'), split(3, 'B03')]))).toBe('leave');
    expect(leaveRouteOf(plan([split(1, 'B01', { master: true }), split(2, 'B02')]))).toBe('pay');
    expect(leaveRouteOf(plan([split(2, 'B02', { leftAt: '2026-12-12T10:00:00Z' })]))).toBe('pay');
    const lastTwo = { members: [{ visitId: 1, tagCode: 'B01', guestLabel: '', master: true, left: true }, ...split(2, 'B02').members.slice(1)] };
    expect(leaveRouteOf(plan([split(2, 'B02', lastTwo), split(3, 'B03', lastTwo)]))).toBe('pay');
    expect(leaveRouteOf(null)).toBe('pay');
  });
  await step('leaveViewOf：服务端也说离场才按离场显示；取着时是 loading，不先闪单独结清的数', () => {
    const p = plan([split(2, 'B02')]);
    expect(leaveViewOf(p, false)).toBe(p);
    expect(leaveViewOf(undefined, true)).toBe('loading');
    expect(leaveViewOf(undefined, false)).toBeNull();
    expect(leaveViewOf(null, false)).toBeNull();
    expect(leaveViewOf(plan([split(1, 'B01', { master: true })]), false)).toBeNull();
    // Codex 审查 #490：取失败了（没拿到服务端答复）也不退回普通结账——退回去会按整张单收、把挂主的也收了
    expect(leaveViewOf(undefined, false, true)).toBe('loading');
    expect(leaveViewOf(null, false, true)).toBeNull();
    expect(leaveViewOf(p, false, true)).toBe(p);
  });
  await step('CX92 团员结账和「买单不离场」混在一次：开收款之前就拦，不等收了钱', () => {
    const p = plan([split(2, 'B02')]);
    expect(leaveStayBlock(p, 1)).toContain('分开办');
    expect(leaveStayBlock(p, 0)).toBeNull();
    expect(leaveStayBlock(null, 2)).toBeNull();
  });
  await step('结账区一行：本人应付合计、转给主手牌', () => {
    const p = plan([split(2, 'B02'), split(3, 'B03', { prepaid: 1000, needPrepay: 5800 })]);
    expect(leaveDueNote(p)).toBe('本人应付 ¥136.00（已预付 ¥10.00） · 转给主手牌 B01 ¥998.00');
  });
  await step('CX89 团员结账照普通买单收：应收只算本人这次要付的，不带折扣、券、抹零、服务费', () => {
    const p = plan([split(2, 'B02'), split(3, 'B03', { prepaid: 1000, needPrepay: 5800 })]);
    expect(leavePayRows(p)).toEqual({ total: 12600, cards: [6800, 5800], coupons: null, memberDiscount: null, countCard: null, roundOff: null, serviceFee: null, extra: 0, waived: 0 });
    // CX95 抹了零的：每张收的是抹零以后的（会员卡按张先后扣，照这几个数分）
    expect(leavePayRows({ ...p, roundOffs: [0, 60], roundOff: 60, collect: 12540 })).toMatchObject({ total: 12540, cards: [6800, 5740] });
    expect(leavePayRows(null)).toEqual({});
  });
  await step('CX89 收的几笔：扫码、现金、POS 机、微信、支付宝照收；多扫的、挪别的牌扫的先不收', () => {
    expect(
      leavePaymentsOf(
        [
          { method: 'cash', amount: 3000, ref: '' },
          { method: 'wechat', amount: 2000, ref: '4200001', payTxId: 7 },
          { method: 'bank_card', amount: 1600, ref: 'POS 123456' },
        ],
        0,
      ),
    ).toEqual([
      { method: 'cash', amount: 3000, ref: '' },
      { method: 'wechat', amount: 2000, ref: '4200001', payTxId: 7 },
      { method: 'bank_card', amount: 1600, ref: 'POS 123456' },
    ]);
    expect(leavePaymentsOf([], 0)).toEqual([]);
    expect(leavePaymentsOf([{ method: 'alipay', amount: 100, ref: 'x', payTxId: 3, reuseGrantId: '00000000-0000-4000-8000-000000000000' }], 0)).toMatch(/重新扫码/);
    expect(leavePaymentsOf([{ method: 'wechat', amount: 100, ref: 'x', payTxId: 3 }], 500)).toMatch(/多扫了 ¥5.00/);
  });
  await step('CX100 港元：团员结账照收，客人实给的与看到的汇率原样带给服务端；外出收预付照旧不收', () => {
    const rows = [
      { method: 'cash' as const, amount: 100, ref: '', hkd: { tendered: 120, ratePpm: 900_000 } },
      { method: 'cash' as const, amount: 50, ref: '' },
    ];
    expect(leavePaymentsOf(rows, 0)).toEqual(rows);
    expect(awayPaymentsOf(rows, 0)).toMatch(/港元这一版还不能收外出预付/);
  });
  await step('CX100 挂账：带协议单位、签单人，和现金合着收时先后不变；押着的那笔不再收；外出收预付照旧不收', () => {
    const account = { method: 'on_account' as const, accountId: 7, signer: '张会计', amount: 5000 };
    const cash = { method: 'cash' as const, amount: 3800, ref: '' };
    expect(leavePaymentsOf([account, cash], 0)).toEqual([account, cash]);
    expect(leavePaymentsOf([{ ...account, depositNo: 'YJ1' }], 0)).toMatch(/押着的预付不用再登记/);
    expect(leavePaymentsOf([account], 500)).toMatch(/多扫了 ¥5.00/);
    expect(awayPaymentsOf([account], 0)).toMatch(/挂账这一版还不能收外出预付：请收扫码、现金、会员卡、POS 机/);
  });
  await step('CX103 会员卡：带哪位、扣多少本金赠金，和别的方式合着收时先后不变；押着的那笔不再收；外出收预付也收（AW19）', () => {
    const card = { method: 'wallet' as const, memberId: 5, amount: 5000, expectedSplit: { principal: 4000, bonus: 1000 } };
    const cash = { method: 'cash' as const, amount: 3800, ref: '' };
    expect(leavePaymentsOf([cash, card], 0)).toEqual([cash, card]);
    expect(leavePaymentsOf([{ ...card, depositNo: 'YJ1' }], 0)).toMatch(/押着的预付不用再登记/);
    expect(leavePaymentsOf([card], 500)).toMatch(/多扫了 ¥5.00/);
    expect(awayPaymentsOf([cash, card], 0)).toEqual([cash, card]);
    expect(awayPaymentsOf([{ ...card, depositNo: 'YJ1' }], 0)).toMatch(/押着的预付不用再登记/);
    expect(awayPaymentsOf([card], 500)).toMatch(/多扫了 ¥5.00：外出收预付/);
  });
  await step('CX100 收款方式：团员结账和照常结账一样，几种都能选；外出收预付不收港元、挂账（会员卡 AW19 起能收）', () => {
    const offOf = (off?: Parameters<typeof payMethodsOf>[3]) => {
      const ms = payMethodsOf('on', true, { allowed: false, fault: null }, off);
      return Object.fromEntries(ms.list.map((m) => [m.id, ms.offOf(m)]));
    };
    expect(Object.values(offOf()).every((why) => why === null)).toBe(true);
    expect(
      Object.entries(offOf(AWAY_PAY_OFF))
        .filter(([, why]) => why !== null)
        .map(([id]) => id),
    ).toEqual(['hkd', 'account']);
  });
  await step('capByTeamGap：主手牌已先走时几张合起来不超过全团还差的', () => {
    expect(capByTeamGap([8800, 8800], 10000)).toEqual([8800, 1200]);
    expect(capByTeamGap([8800, 8800], 0)).toEqual([0, 0]);
    expect(capByTeamGap([8800, -5], 99999)).toEqual([8800, 0]);
  });
});

test('checkoutBlock：勾了主手牌、还有在店团员没勾', async ({ step }) => {
  const base = { p: undefined, picked: 2, needsTicket: false, backfillBlocked: false, canCheckout: true };
  // 第三条路：主手牌自己要先走的换主手牌，发卡台「团队」页签里那个按钮的原字（试营业前排查，2026-12-31）
  await step('写清哪几张、三个办法', () =>
    expect(checkoutBlock({ ...base, unticked: ['B02', 'B04'] })).toBe(
      '团里还在店的 B02、B04 没勾：勾上由主手牌一起付，或先让他们走（只付自己的）；主手牌要先走：先在发卡台「团队」给留下的那张点「设为主手牌」',
    ),
  );
  await step('结账区那一行写牌号；和发卡台「团队」页签的叫法对得上', () => {
    expect(swapMasterHint('A8100')).toBe('A8100 要先走：先在发卡台「团队」给留下的那张点「设为主手牌」');
    const page = readFileSync('src/client/features/frontline/GroupDeskPage.tsx', 'utf8');
    const tabs = readFileSync('src/client/features/frontline/FrontdeskTabs.tsx', 'utf8');
    expect(page).toContain('group-set-master-');
    expect(page).toMatch(/>\s*设为主手牌\s*</);
    expect(tabs).toContain("label: '团队'");
    expect(tabs).toContain('aria-label="发卡台页签"');
  });
  await step('都勾上了不拦；一张没勾照旧先说没勾', () => {
    expect(checkoutBlock({ ...base, unticked: [] })).toBeNull();
    expect(checkoutBlock({ ...base, picked: 0, unticked: ['B02'] })).toBe('左边一张手牌都没勾，这次不买单');
  });
});
