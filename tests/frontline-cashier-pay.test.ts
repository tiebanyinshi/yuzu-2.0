// 新版收银台（/crm/new/cashier）收款方式与收款时 ⌥ 键的纯逻辑（src/client/features/frontline/cashierDeskModel.ts，需求方 2026-12-01「修」）：
// ① 扫码通道没开（还在查、没查到也算）时「扫码支付」不能选、默认换成能用的第一种、↑↓ 跳过它、选着的不能用了回到默认，另加微信、支付宝；
//    通道开着时和原来一样（7 种，默认扫码支付）；
// ② 收款时 ⌥1–⌥9 选第几种收款方式，不能用的、超出的、等扫码 / 等 POS / 正在结账 / 结果待确认 / 就地问一句时只提示；⌥0、⌥N 只提示；
//    收款明细（旧版 PaymentsSection）展开着时照明细按钮上写的加第几种；
// ③ 收款中通道状态变了（payChannelShift，审稿 2026-12-01）：实际用的从扫码支付换走了（默认选着的也算）要提示、第一次回车先确认。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { editedRow, type PayRow } from '../src/client/features/frontdesk/payments';
import { normalizeQuery } from '../src/shared/pinyin-initials';
import { deskStatus } from '../src/client/features/frontline/CashierDeskStatus';
import {
  billSubtotalOf,
  billTicketOf,
  CMDS,
  cmdHit,
  LOCKED_CMDS,
  morePayOptions,
  askAltKey,
  payAltKey,
  payChannelShift,
  payMethodsOf,
  payRowName,
  type PayStep,
} from '../src/client/features/frontline/cashierDeskModel';
import { askTakesText, deskFieldLabel, deskHint } from '../src/client/features/frontline/cashierDeskPayField';
import { accountAsk, askOnAccount, matchAccount } from '../src/client/features/frontline/cashierDeskOnAccount';
import { cashBackOf, depositOffsetsOf, depositReturnLines, ownCashBackLine, reviewChecksOf } from '../src/client/features/frontline/cashierDeskPreSettle';
import { confirmWaive, isWaiveWord, leaveForPerk, PERK_CMDS, payFixOf } from '../src/client/features/frontline/cashierDeskPerks';
import { seedPresets, seedPresetsFor, WAIVE_REASON_MAX, waiveRowReason } from '../src/client/features/frontline/cashierDeskPay';
import { keptCents, type HeldStore } from '../src/client/features/frontline/cashierDeskHeld';
import type { StagedCoupon } from '../src/client/features/frontline/cashierDeskModel';
import type { TagDeposit } from '../src/shared/tag-deposit';

const ids = (scan: Parameters<typeof payMethodsOf>[0]) => payMethodsOf(scan).list.map((m) => m.id);

test('收款方式（payMethodsOf）', async ({ step: checkStep }) => {
  await checkStep('通道开着：照原来的 7 种，默认扫码支付，没有不能用的', () => {
    const on = payMethodsOf('on');
    expect(ids('on')).toEqual(['scan', 'cash', 'wallet', 'hkd', 'pos1', 'pos2', 'account']);
    expect(on.scanOff).toBeNull();
    expect(on.resolve(null)).toBe(0);
    expect(on.list.every((m) => on.offOf(m) === null)).toBe(true);
    // ↑↓ 照原来一圈
    expect(on.step(0, 1)).toBe(1);
    expect(on.step(0, -1)).toBe(6);
    expect(on.step(6, 1)).toBe(0);
  });
  await checkStep('通道没开：扫码支付还在第 1 个但不能用、写明原因，默认人民币现金，后面加微信、支付宝', () => {
    const off = payMethodsOf('off');
    expect(ids('off')).toEqual(['scan', 'cash', 'wallet', 'hkd', 'pos1', 'pos2', 'account', 'wechat', 'alipay']);
    expect(off.offOf(off.list[0]!)).toBe('扫码通道没开：用收款机或扫码牌收，到账后选微信或支付宝登记');
    expect(off.resolve(null)).toBe(1);
    // 选着扫码支付（或者选着的时候通道关了）：回到默认
    expect(off.resolve(0)).toBe(1);
    expect(off.resolve(7)).toBe(7);
    // ↑↓ 跳过扫码支付
    expect(off.step(1, -1)).toBe(8);
    expect(off.step(8, 1)).toBe(1);
  });
  await checkStep('还在查、没查到通道状态：一样不能扫码收，原因各写一句', () => {
    for (const s of ['loading', 'error'] as const) {
      const m = payMethodsOf(s);
      expect(m.scanOff).toMatch(/微信或支付宝登记/);
      expect(m.resolve(null)).toBe(1);
      expect(m.offOf(m.list[0]!)).toBe(m.scanOff);
    }
    expect(payMethodsOf('loading').scanOff).toMatch(/^正在查/);
    expect(payMethodsOf('error').scanOff).toMatch(/^没查到/);
  });
  await checkStep('通道从没开变成开着：选着的微信（第 8 种）不在了，回到默认扫码支付', () => expect(payMethodsOf('on').resolve(7)).toBe(0));

  await checkStep('CX74：通道开着、服务端放开了手工登记（通道故障或后台关了开关）：9 种都列，默认还是扫码支付；故障时写明原因，后台关了开关的不写', () => {
    const fault = payMethodsOf('on', true, { allowed: true, fault: '刚才调用支付方失败（10 分钟内最近一次）' });
    expect(fault.list.map((m) => m.id)).toEqual(['scan', 'cash', 'wallet', 'hkd', 'pos1', 'pos2', 'account', 'wechat', 'alipay']);
    expect(fault.resolve(null)).toBe(0);
    expect(fault.resolve(7)).toBe(7);
    expect(fault.faultNote).toMatch(/^扫码通道刚才调用支付方失败.*选微信或支付宝登记（进日报）$/);
    const switchedOff = payMethodsOf('on', true, { allowed: true, fault: null });
    expect(switchedOff.list).toHaveLength(9);
    expect(switchedOff.faultNote).toBeNull();
    // 默认（服务端拦着）照原来的 7 种、没有提示；通道没开时不看这一项
    expect(payMethodsOf('on').faultNote).toBeNull();
    expect(payMethodsOf('off', true, { allowed: false, fault: '有 1 笔扫码收款超过 2 分钟没有结果' }).faultNote).toBeNull();
  });
});

test('收款时的 ⌥ 键（payAltKey）', async ({ step: checkStep }) => {
  const base = { payStep: null, busy: false, locked: false, asking: null };
  await checkStep('⌥1–⌥9 选第几种；不能用的、超出的只提示', () => {
    const off = payMethodsOf('off');
    expect(payAltKey('2', { ...base, methods: off })).toEqual({ pick: 1 });
    expect(payAltKey('9', { ...base, methods: off })).toEqual({ pick: 8 });
    const scan = payAltKey('1', { ...base, methods: off });
    expect(scan).toMatchObject({ text: '「扫码支付」现在不能用，没有换', body: off.scanOff });
    expect(payAltKey('1', { ...base, methods: payMethodsOf('on') })).toEqual({ pick: 0 });
    expect(payAltKey('8', { ...base, methods: payMethodsOf('on') })).toMatchObject({ text: '收款方式只有 7 种' });
  });
  await checkStep('⌥0 是「更多方式」（不打开全部功能）；⌥N 只提示，不去通知页', () => {
    const methods = payMethodsOf('on');
    expect(payAltKey('0', { ...base, methods })).toEqual({ more: true });
    expect(payAltKey('N', { ...base, methods })).toMatchObject({ text: '正在收款：⌥N 先不去系统通知' });
  });
  await checkStep('等扫码、等 POS、正在结账、结果待确认、就地问一句时不换方式', () => {
    const methods = payMethodsOf('on');
    const scanStep: PayStep = { kind: 'scan', label: '扫码支付', amount: 100 };
    const posStep: PayStep = { kind: 'pos', label: 'POS机', amount: 100 };
    expect(payAltKey('2', { ...base, methods, payStep: scanStep })).toMatchObject({ text: '正在等扫码，没有换方式' });
    expect(payAltKey('2', { ...base, methods, payStep: posStep })).toMatchObject({ text: '正在等 POS机 收款，没有换方式' });
    expect(payAltKey('2', { ...base, methods, busy: true })).toMatchObject({ text: '正在结账，稍等' });
    expect(payAltKey('2', { ...base, methods, locked: true })).toMatchObject({ text: '这一笔结账结果待确认' });
    expect(payAltKey('2', { ...base, methods, asking: '整单减免' })).toMatchObject({ text: '正在「整单减免」' });
  });
});

// 试营业前排查（2026-12-31）：F8 问「怎么收」时按 Alt+2（收款时那是现金），页面跳走、手里的单放下，问句还留着
test('没在收款、正问着一句时的 ⌥ 键（askAltKey）：不跳页', async ({ step: checkStep }) => {
  await checkStep('有选项的：说清直接按数字；没选项的：先答完；都写 Esc 不办', () => {
    expect(askAltKey({ title: '预付 · 手牌 A8159', options: [{}, {}] })).toEqual({
      title: '正在问「预付 · 手牌 A8159」，没有换页',
      body: '选第几项直接按数字，不用按 ⌥ / Alt；不办了按 Esc，再换页',
    });
    expect(askAltKey({ title: '预付多少' })?.body).toBe('先答完按回车；不办了按 Esc，再换页');
    expect(askAltKey({ title: '预付多少', options: [] })?.body).toBe('先答完按回车；不办了按 Esc，再换页');
  });
  await checkStep('没问着：照全局的规矩跳页（返回 null）', () => expect(askAltKey(null)).toBeNull());
});

test('收款时 ⌥ 数字只认底部那一排；收齐了核对时不换方式（SY2）', async ({ step: checkStep }) => {
  const base = { payStep: null, busy: false, locked: false, asking: null };
  await checkStep('⌥2 就是底部按钮上写的 ⌥2，中栏收款明细展开着也一样', () => {
    const methods = payMethodsOf('on');
    expect(payAltKey('2', { ...base, methods })).toEqual({ pick: 1 });
    expect(methods.list[1]!.label).toBe('人民币现金');
  });
  await checkStep('核对清单出来以后 ⌥ 数字、⌥0 都不动，只提示 Esc 回去改', () => {
    const methods = payMethodsOf('on');
    expect(payAltKey('2', { ...base, methods, reviewing: true })).toMatchObject({ text: '已经收齐，正在核对，没有换方式' });
    expect(payAltKey('0', { ...base, methods, reviewing: true })).toMatchObject({ text: '已经收齐，正在核对，没有换方式' });
    // 正在结账、等扫码时照旧先说那一句
    expect(payAltKey('0', { ...base, methods, busy: true })).toMatchObject({ text: '正在结账，稍等' });
    expect(payAltKey('0', { ...base, methods, payStep: { kind: 'scan', label: '扫码支付', amount: 1 } })).toMatchObject({ text: '正在等扫码，没有换方式' });
  });
});

test('结账区一笔怎么叫（payRowName，SY3）与更多方式（morePayOptions）', async ({ step: checkStep }) => {
  const row = { method: 'bank_card' as const, hkd: false };
  await checkStep('照收的时候按的按钮叫；记账类别不一样的写「记银行卡」；扫码到账的写「扫码 · 微信」', () => {
    expect(payRowName({ ...row, via: 'POS机' })).toEqual({ name: 'POS机', books: '记银行卡' });
    expect(payRowName({ ...row, via: '第三方支付' })).toEqual({ name: '第三方支付', books: '记银行卡' });
    expect(payRowName({ method: 'cash', hkd: false, via: '人民币现金' })).toEqual({ name: '人民币现金', books: null });
    expect(payRowName({ method: 'wechat', hkd: false, payTx: {} })).toEqual({ name: '扫码 · 微信', books: null });
    // 没按过底部按钮（自动带上的、中栏加的）照记账的叫法；港元、押金抵扣照 rowLabel
    expect(payRowName(row)).toEqual({ name: '银行卡', books: null });
    expect(payRowName({ method: 'cash', hkd: true, via: '港元' })).toEqual({ name: '港元', books: null });
    expect(payRowName({ method: 'wechat', hkd: false, deposit: 'D1' }).name).toBe('押金抵扣（微信）');
  });
  await checkStep('更多方式只剩公司承担、其他（SY5：优惠 / 免单、团购券、券只走 F4、F11、权益）；应收没取到都加不了', () => {
    expect(morePayOptions({ ready: true }).map((o) => [o.method, o.off])).toEqual([
      ['company', null],
      ['other', null],
    ]);
    expect(morePayOptions({ ready: false }).every((o) => o.off === '应收还没取到，稍等')).toBe(true);
  });
});

test('优惠、团购券、券只留一个入口（SY5，cashierDeskPerks.ts）', async ({ step: checkStep }) => {
  await checkStep('收款中先退回账单再办的是 F3 打折、F4 减免、抹零、F11 团购券、权益；赠送、改价、退项照旧只提示', () => {
    expect([...PERK_CMDS].sort()).toEqual(['benefit', 'coupon', 'discount', 'reduce', 'round']);
    for (const id of PERK_CMDS) expect(CMDS.some((c) => c.id === id)).toBe(true);
    for (const id of ['comp', 'price', 'void']) expect(PERK_CMDS.has(id)).toBe(false);
  });
  await checkStep('退回账单：没在收款直接办；收了扫码的钱走不了；结果待确认不走；没有留着的钱写一句、有留着的由留着那边写', () => {
    const said: string[] = [];
    const say = (t: { title: string }) => void said.push(t.title);
    let left = 0;
    const leave = (ok: boolean) => () => (left++, ok);
    const idle = { scanWaiting: false, uncertain: false };
    expect(leaveForPerk({ paying: false, locked: false, ...idle, rows: [], leavePay: leave(true), say }, '减免')).toBe(true);
    expect(left).toBe(0);
    expect(leaveForPerk({ paying: true, locked: true, ...idle, rows: [], leavePay: leave(true), say }, '减免')).toBe(false);
    expect(left).toBe(0);
    expect(said.pop()).toBe('先查回，不要再改优惠');
    expect(leaveForPerk({ paying: true, locked: false, ...idle, rows: [], leavePay: leave(false), say }, '减免')).toBe(false);
    expect(said).toEqual([]);
    expect(leaveForPerk({ paying: true, locked: false, ...idle, rows: [], leavePay: leave(true), say }, '减免')).toBe(true);
    expect(said.pop()).toBe('先退回账单办「减免」');
    const cash = { id: 1, method: 'cash', amount: '10.00', hkd: false } as unknown as PayRow;
    expect(leaveForPerk({ paying: true, locked: false, ...idle, rows: [cash], leavePay: leave(true), say }, '团购券')).toBe(true);
    expect(said).toEqual([]);
    // 扫码那一笔还没出结果（在收、等密码、超时不确定）：同 Esc，不离开收款（Codex #811 P1）
    const before = left;
    expect(leaveForPerk({ paying: true, locked: false, scanWaiting: true, uncertain: false, rows: [], leavePay: leave(true), say }, '减免')).toBe(false);
    expect(said.pop()).toBe('正在等支付结果');
    expect(leaveForPerk({ paying: true, locked: false, scanWaiting: true, uncertain: true, rows: [], leavePay: leave(true), say }, '团购券')).toBe(false);
    expect(said.pop()).toBe('这一笔结果还不确定');
    expect(left).toBe(before);
  });
  await checkStep('F4 敲的字：免单、全免、整单免掉算整单免掉；别的照金额', () => {
    for (const t of ['免单', ' 全免 ', '整单免掉', '整单免']) expect(isWaiveWord(t)).toBe(true);
    for (const t of ['50', '免', '免单50', '']) expect(isWaiveWord(t)).toBe(false);
  });
  await checkStep('敲的金额不比能减的少：再问一次，默认（第一项）是敲错了不免；选「整单免掉」才算', async () => {
    const asked: { prompt: string; options: { value: string }[] }[] = [];
    const answer = (v: string | null) => async (a: { prompt: string; options: { value: string }[] }) => (asked.push(a), v);
    expect(await confirmWaive(answer('all'), 60_000, 50_900)).toBe(true);
    expect(asked[0]!.prompt).toBe('减 ¥600.00 不比能减的 ¥509.00 少：要整单免掉吗？');
    expect(asked[0]!.options.map((o) => o.value)).toEqual(['no', 'all']);
    expect(await confirmWaive(answer('no'), 60_000, 50_900)).toBe(false);
    expect(await confirmWaive(answer(null), 60_000, 50_900)).toBe(false);
  });
  await checkStep('收款开始带上整单免掉：一笔优惠 / 免单，团购券抵掉的以外全免，原因写「整单免掉 · 」，没有整单调整编号（收款时授权），押金不再抵', () => {
    const dep = { id: 1, depositNo: 'D1', method: 'cash', amount: 5_000 } as unknown as TagDeposit;
    const coupon = { holdId: 7, platform: 'meituan', code: 'MT1', dealName: '双人', amount: 3_000 } as unknown as StagedCoupon;
    const rows = seedPresets({ deposits: [dep] }, 10_000, { reason: '客诉补偿' }, null, [coupon]);
    expect(rows.map(([m, a]) => [m, a])).toEqual([
      ['coupon', 3_000],
      ['discount', 7_000],
    ]);
    expect(rows[1]![2]).toEqual({ reason: '整单免掉 · 客诉补偿' });
    expect(waiveRowReason('x'.repeat(WAIVE_REASON_MAX)).length).toBeLessThanOrEqual(64);
    // 团购券已经抵满：不再带一笔 ¥0 的免单
    expect(seedPresets({}, 3_000, { reason: '客诉补偿' }, null, [coupon]).map(([m]) => m)).toEqual(['coupon']);
    // 登记了 ¥20 现金留着（收款时带回来）：免的是扣掉它以后的 ¥50，押金不再抵（Codex #811 P1：原来免 ¥70 再带回 ¥20，多出 ¥20 结不了）
    const keptRows = seedPresetsFor({ deposits: [dep] }, 10_000, {
      reduce: null,
      waive: { reason: '客诉补偿' },
      kept: 2_000,
      perkCoupon: null,
      coupons: [coupon],
      autoDiscount: null,
      countCard: null,
    });
    expect(keptRows.map(([m, a]) => [m, a])).toEqual([
      ['coupon', 3_000],
      ['discount', 5_000],
    ]);
    // 留着的几笔：没在收款时是留着没带回的；收款中加上收款区里亲手登记的（押金抵扣、扫码到账的不算）
    const cash = { id: 1, method: 'cash', amount: '20.00', hkd: false } as unknown as PayRow;
    const byDeposit = { id: 2, method: 'cash', amount: '50.00', hkd: false, deposit: 'D1' } as unknown as PayRow;
    const store: HeldStore = [{ v1: { rows: [cash], at: 0 } }, () => undefined];
    expect(keptCents(store, 'v1', false, [])).toBe(2_000);
    expect(keptCents(store, 'v2', false, [cash])).toBe(0);
    expect(keptCents(store, 'v2', true, [cash, byDeposit])).toBe(2_000);
    expect(keptCents(store, 'v1', true, [cash])).toBe(4_000);
    // 留着的比剩下的还多：不带 ¥0 的免单
    expect(seedPresets({}, 10_000, { reason: '客诉补偿', kept: 12_000 }, null, []).map(([m]) => m)).toEqual([]);
    // 整单减免（服务端记着的）照旧带编号、不用再授权
    const reduce = { key: 'v1', amount: 2_000, reason: '老客', adjustmentId: 9, approverName: '店长' };
    expect(seedPresets({}, 10_000, reduce, null, [])[0]![2]).toEqual({ reason: '老客', adjustmentId: 9 });
  });
  await checkStep('收齐了回车：优惠 / 免单、公司承担只差授权的直接打开授权框；别的没填好写清是哪一笔、展开中栏；都填好了照常出核对清单', () => {
    const notes: string[] = [];
    let shown = 0;
    let auth: number | null = null;
    const pay = (method: string, problem: string | null) => ({
      rows: [
        { id: 1, method: 'cash' },
        { id: 2, method },
      ] as unknown as PayRow[],
      problems: [null, problem],
      rowCents: [1_000, 9_000],
      setAuthorizing: (id: number | null) => void (auth = id),
    });
    const note = (n: { title: string }) => void notes.push(n.title);
    expect(payFixOf(pay('discount', null), note, () => shown++)).toBe(false);
    expect(payFixOf(pay('discount', '请值班经理、店总或店主当场授权'), note, () => shown++)).toBe(true);
    expect(auth).toBe(2);
    expect(notes.pop()).toBe('「优惠 / 免单」¥90.00 请有授权权限的负责人当场授权');
    expect(shown).toBe(0);
    auth = null;
    expect(payFixOf(pay('company', '手牌、金额或原因改了，请按当前内容重新授权'), note, () => shown++)).toBe(true);
    expect(auth).toBe(2);
    auth = null;
    expect(payFixOf(pay('other', '「其他」收款请在备注里写明收的是什么'), note, () => shown++)).toBe(true);
    expect(auth).toBeNull();
    expect(shown).toBe(1);
    expect(notes.pop()).toBe('「其他」这一笔还没填好');
  });
});

describe('收款中扫码通道状态变了（payChannelShift）', () => {
  const off = payMethodsOf('off');
  const on = payMethodsOf('on');
  const cash = off.list[off.resolve(null)]!;
  const base = { paying: true, scanOn: false, stepScan: false, scanWaiting: false, scanOff: off.scanOff };
  test('通道状态切换时保留可用付款方式', async ({ step: checkStep }) => {
    await checkStep('默认选着扫码支付（收银员没自己选）、还没进等待扫码，通道关了：提示还没有收，第一次回车先确认', () => {
      const r = payChannelShift({ ...base, wasId: 'scan', now: cash });
      expect(r.dropStep).toBe(false);
      expect(r.confirm).toBe(true);
      expect(r.toast).toMatchObject({ tone: 'error', title: '扫码通道没开了，还没有收' });
      expect(r.toast?.body).toMatch(/^收款方式换成了「人民币现金」：确认用它收就再按一次回车/);
    });
    await checkStep('正在等待扫码、还没扫出去：作废这一步；已经扫出去的不动、照旧先查回', () => {
      expect(payChannelShift({ ...base, wasId: 'scan', now: cash, stepScan: true })).toMatchObject({ dropStep: true, confirm: true, toast: { title: '扫码通道没开了，这一笔没有收' } });
      expect(payChannelShift({ ...base, wasId: 'scan', now: cash, stepScan: true, scanWaiting: true })).toMatchObject({
        dropStep: false,
        confirm: true,
        toast: { title: '扫码通道没开了：已经扫出去的这一笔照旧先查回' },
      });
    });
    await checkStep('还在查 → 开着（现金变成扫码支付）、开着以后微信不在了：只提示换成了哪种，清掉确认', () => {
      const scan = on.list[on.resolve(null)]!;
      expect(payChannelShift({ ...base, scanOn: true, scanOff: null, wasId: 'cash', now: scan })).toMatchObject({
        dropStep: false,
        confirm: false,
        toast: { tone: 'info', title: '收款方式换成了「扫码支付」' },
      });
      expect(payChannelShift({ ...base, scanOn: true, scanOff: null, wasId: 'wechat', now: scan }).toast).toMatchObject({ title: '收款方式换成了「扫码支付」' });
    });
    await checkStep('实际用的没变（还在查 → 没开，都是现金）、不在收款时：不提示', () => {
      expect(payChannelShift({ ...base, wasId: 'cash', now: cash })).toEqual({ dropStep: false, confirm: undefined, toast: null });
      expect(payChannelShift({ ...base, paying: false, wasId: 'scan', now: cash })).toEqual({ dropStep: false, confirm: undefined, toast: null });
    });
    await checkStep('还在查通道状态：标出来（没自己选过方式就先不收）', () => {
      expect(payMethodsOf('loading').loading).toBe(true);
      expect(payMethodsOf('off').loading).toBe(false);
    });
  });
});

test('结果待确认时锁住的命令（LOCKED_CMDS，收银台改版 CX47）', async ({ step: checkStep }) => {
  await checkStep('F8 预付、⇧空格 买单不离场、押金、退押金、锁牌外出、先离场都锁住；都是收银台真有的命令', () => {
    const key = (id: string) => CMDS.find((c) => c.id === id)?.key;
    expect(key('prepay')).toBe('F8');
    expect(key('stay')).toBe('⇧空格');
    for (const id of ['prepay', 'stay', 'deposit', 'refund', 'away', 'single', 'leave']) expect(LOCKED_CMDS.has(id), id).toBe(true);
    for (const id of LOCKED_CMDS)
      expect(
        CMDS.some((c) => c.id === id),
        id,
      ).toBe(true);
    // 看操作记录、打单不碰钱：照常能用
    for (const id of ['undo', 'print', 'history']) expect(LOCKED_CMDS.has(id), id).toBe(false); // 「仅打单」XD8 并进「打单」
  });
  await checkStep('操作记录不再挂 Ctrl+Z（CX46）', () => expect(CMDS.find((c) => c.id === 'undo')?.key).toBe(''));
});

test('收银台界面（CX59）：藏起没接上的命令、统一叫法、旧拼音照样找得到', async ({ step: checkStep }) => {
  await checkStep('促销、附加费、审批中心、操作日志藏起来了（G1）', () => {
    for (const name of ['促销', '附加费', '审批中心', '操作日志'])
      expect(
        CMDS.some((c) => c.name === name),
        name,
      ).toBe(false);
  });
  await checkStep('改名的命令：新名字、旧名字、旧拼音首字母都对得上（G4）', () => {
    const hit = (raw: string) => CMDS.filter((c) => cmdHit(c, raw, normalizeQuery(raw))).map((c) => c.name);
    expect(hit('bd')).toEqual(expect.arrayContaining(['补单', '加入本单']));
    expect(hit('并单')).toEqual(['加入本单']);
    expect(hit('ycsp')).toEqual(['移出同行']);
    // 全组离场、全部不管 XD8（店主 2026-12-20）起不占命令：左栏有按钮、Ctrl+A 切；敲了找不到
    expect(hit('hbjz')).toEqual([]);
    expect(hit('qbbg')).toEqual([]);
    expect(hit('f12')).toEqual(['结账']);
    expect(hit('?')).toEqual(['快捷键表']);
  });
});

describe('结账区常驻的状态（deskStatus，CX59 G2）', () => {
  it('都没有时不写；有几样写几样，结果待确认排最前、标红', () => {
    const none = { dueChange: null, merged: 0, billLock: false, backfill: false, locked: false };
    expect(deskStatus(none)).toEqual([]);
    const all = deskStatus({ dueChange: { was: 8800, now: 9900 }, merged: 2, billLock: true, backfill: true, locked: true });
    expect(all.map((x) => x.text)).toEqual(['结果待确认：先查回', '应收变了 ¥88.00 → ¥99.00', '加入本单 2 张', '锁单中', '补录中']);
    expect(all.filter((x) => x.alarm).map((x) => x.key)).toEqual(['locked', 'due']);
  });
});

test('收到一半改已收的一笔（editedRow，SY7）', async ({ step: checkStep }) => {
  const cash = {
    id: 1,
    method: 'cash' as const,
    amount: '200',
    ref: '',
    member: null,
    platform: 'meituan' as const,
    code: '',
    dealName: '',
    tendered: '',
    hkd: false,
    reason: '',
    grant: null,
    companyReason: 'other' as const,
    coupon: null,
    couponInput: '',
    accountId: null,
    signer: '',
    payTx: null,
    verification: null,
    via: '人民币现金',
    orig: 20000,
  } as unknown as PayRow;
  await checkStep('底部记下的现金改少了：原来收的记成客人给的，差额当找零', () => {
    expect(editedRow(cash, { amount: '150' })).toEqual({ amount: '150', tendered: '200' });
    // 客人给的写过了（收的时候就找过零）：照写的算，改少的差额并进找零
    expect(editedRow({ ...cash, tendered: '300' } as PayRow, { amount: '150' })).toEqual({ amount: '150' });
    // 改多了不动客人给的
    expect(editedRow(cash, { amount: '250' })).toEqual({ amount: '250' });
  });
  await checkStep('不是底部记的、港元、别的方式照改；换了收款方式不再按原来的叫', () => {
    expect(editedRow({ ...cash, orig: undefined } as PayRow, { amount: '150' })).toEqual({ amount: '150' });
    expect(editedRow({ ...cash, hkd: true } as PayRow, { amount: '150' })).toEqual({ amount: '150' });
    expect(editedRow({ ...cash, method: 'wallet' } as PayRow, { amount: '150' })).toEqual({ amount: '150' });
    expect(editedRow(cash, { method: 'wechat', ref: '', tendered: '' })).toEqual({ method: 'wechat', ref: '', tendered: '', via: undefined });
  });
});

// SY 第二批（店主 2026-12-17）：收款时那一个输入框搬进结账区（框里灰字、框前那个词）；挂账就地问（协议单位、签单人、额度）；
// 多出的押金、预付核对前问、答案写进核对清单；核对时还要确认的（没上钟的钟单、找零特别大）写在清单里一项项确认
test('收款时的输入框（deskHint、deskFieldLabel、askTakesText）', async ({ step: checkStep }) => {
  const cash = payMethodsOf('on').list[1]!;
  const scan = payMethodsOf('on').list[0]!;
  const base = { ask: null, paying: true, payStep: null as PayStep | null, payRemain: 67100, payMethod: cash };
  await checkStep('不收款写敲牌号；收款时照这一步要敲什么，写短（结账区窄）', () => {
    expect(deskHint({ ...base, paying: false })).toContain('敲牌号');
    expect(deskHint(base)).toBe('敲客人给的钱；直接回车 = 收刚好');
    expect(deskHint({ ...base, payRemain: 0 })).toBe('已收齐，回车结清');
    expect(deskHint({ ...base, payMethod: scan })).toBe('直接回车收全部；分开收敲这一笔的金额');
    expect(deskHint({ ...base, payStep: { kind: 'scan', label: '扫码支付', amount: 100 } })).toBe('扫客人的付款码');
    expect(deskHint({ ...base, payStep: { kind: 'pos', label: 'POS机', amount: 100, refRequired: true } })).toContain('参考号');
    expect(deskHint({ ...base, payStep: { kind: 'pos', label: '微信', amount: 100, refRequired: true, method: 'wechat' } })).toContain('单号');
  });
  await checkStep('框前那个词：金额、付款码、参考号、单号；问一句时是回答', () => {
    expect(deskFieldLabel(base)).toBe('金额');
    expect(deskFieldLabel({ ...base, payStep: { kind: 'scan', label: '扫码支付', amount: 100 } })).toBe('付款码');
    expect(deskFieldLabel({ ...base, payStep: { kind: 'pos', label: 'POS机', amount: 100 } })).toBe('参考号');
    expect(deskFieldLabel({ ...base, payStep: { kind: 'pos', label: '支付宝', amount: 100, method: 'alipay' } })).toBe('单号');
    const ask = { title: '挂账', prompt: '挂到哪', options: [{ label: 'A', value: '1' }], placeholder: '敲编号', resolve: () => {} };
    expect(deskFieldLabel({ ...base, ask })).toBe('回答');
    expect(deskHint({ ...base, ask })).toBe('敲编号');
  });
  await checkStep('只按数字选的问一句不画框；没选项的、能敲编号的画框', () => {
    expect(askTakesText({ title: '到账', prompt: '', options: [{ label: '还没到账', value: 'no' }], resolve: () => {} })).toBe(false);
    expect(askTakesText({ title: '退给谁', prompt: '', resolve: () => {} })).toBe(true);
    expect(askTakesText({ title: '挂账', prompt: '', options: [{ label: 'A', value: '1' }], placeholder: '敲编号', resolve: () => {} })).toBe(true);
  });
});

test('挂账就地问（accountAsk、matchAccount、askOnAccount）', async ({ step: checkStep }) => {
  const units = [
    { id: 1, code: 'A001', name: '东方旅行社', creditLimitCents: 500000, outstandingCents: 450000 },
    { id: 2, code: 'B002', name: '城西会所', creditLimitCents: null, outstandingCents: 0 },
  ];
  const asks: string[] = [];
  const swipes: (string | undefined)[] = [];
  const answer =
    (...xs: (string | null)[]) =>
    async (a: { title: string; swipe?: string }) => {
      asks.push(a.title);
      swipes.push(a.swipe);
      return xs.shift() ?? null;
    };
  await checkStep('选项写还能挂多少；能新建的「新建协议单位」排在第 9 个以内；敲编号、名称对上', () => {
    const a = accountAsk(units, 30000, true);
    expect(a.options!.map((o) => o.label)).toEqual(['A001 · 东方旅行社', 'B002 · 城西会所', '新建协议单位']);
    expect(a.options![0]!.sub).toBe('还能挂 ¥500.00');
    expect(a.options![1]!.sub).toContain('不限额');
    expect(accountAsk(units, 30000, false).options).toHaveLength(2);
    const many = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, code: `C${i}`, name: `单位${i}`, creditLimitCents: null, outstandingCents: 0 }));
    expect(accountAsk(many, 100, true).options![8]!.value).toBe('new');
    expect(matchAccount(units, 'b002')?.id).toBe(2);
    expect(matchAccount(units, '东方')?.id).toBe(1);
    expect(matchAccount(units, 'C')).toBeNull();
    expect(a.live!('a001')).toBe('对上：A001 · 东方旅行社');
    expect(a.live!('zz')).toContain('没有编号');
  });
  await checkStep('选了单位、写了签单人才记；签单人截到 20 个字', async () => {
    const r = await askOnAccount({ list: units, canNew: true, amount: 30000, askFor: answer('2', ' 王经理 ') });
    expect(r).toEqual({ kind: 'row', account: units[1], signer: '王经理' });
    expect(asks.slice(-2)).toEqual(['挂账 ¥300.00', '挂到 城西会所']);
    // 敲的是单位编号、签单人：敲得快的一长串（8 位以上、字间不到 0.12 秒）不能当成刷卡吞掉
    expect(swipes.slice(-2)).toEqual(['off', 'off']);
  });
  await checkStep('Esc、没写签单人、超额度、对不上都不记，写明为什么', async () => {
    expect(await askOnAccount({ list: units, canNew: true, amount: 30000, askFor: answer(null) })).toMatchObject({ kind: 'none', note: { title: '没选协议单位，这一笔没挂' } });
    expect(await askOnAccount({ list: units, canNew: true, amount: 30000, askFor: answer('B002', '') })).toMatchObject({ kind: 'none', note: { title: '没写签单人，这一笔没挂' } });
    expect(await askOnAccount({ list: units, canNew: true, amount: 60000, askFor: answer('1') })).toMatchObject({
      kind: 'none',
      note: { tone: 'error', title: '东方旅行社 还能挂 ¥500.00，这一笔 ¥600.00 超了' },
    });
    expect(await askOnAccount({ list: units, canNew: true, amount: 100, askFor: answer('Z9') })).toMatchObject({ kind: 'none', note: { tone: 'error' } });
  });
  await checkStep('一个协议单位都没有：能新建的去中栏新建，不能的写找财务；没取到的写明', async () => {
    expect(await askOnAccount({ list: [], canNew: true, amount: 100, askFor: answer() })).toEqual({ kind: 'new' });
    expect(await askOnAccount({ list: [], canNew: false, amount: 100, askFor: answer() })).toMatchObject({ kind: 'none', note: { title: '还没有协议单位' } });
    expect(await askOnAccount({ list: undefined, canNew: true, amount: 100, askFor: answer() })).toMatchObject({ kind: 'none', note: { title: '协议单位没取到' } });
    expect(await askOnAccount({ list: units, canNew: true, amount: 100, askFor: answer('new') })).toEqual({ kind: 'new' });
  });
  await checkStep('问的时候退出了收款或换了一单（Codex #790 P1）：不再问签单人、不记，不管答了什么', async () => {
    let live = true;
    const n = asks.length;
    const flip = async (a: { title: string; swipe?: string }) => {
      asks.push(a.title);
      live = false; // 问着的时候换了一单
      return '2';
    };
    expect(await askOnAccount({ list: units, canNew: true, amount: 30000, askFor: flip, alive: () => live })).toEqual({ kind: 'stale' });
    expect(asks.slice(n)).toEqual(['挂账 ¥300.00']); // 签单人那一句没问
    live = true;
    let i = 0;
    const flipLate = async (a: { title: string; swipe?: string }) => {
      asks.push(a.title);
      if (++i === 2) live = false; // 写签单人的时候换了一单
      return i === 1 ? '2' : '王经理';
    };
    expect(await askOnAccount({ list: units, canNew: true, amount: 30000, askFor: flipLate, alive: () => live })).toEqual({ kind: 'stale' });
  });
});

test('结过账的手牌：门票已经记在明细里，不再另画预估的那一行、小计不翻倍（两台收银台开着同一张牌，另一台先结了）', () => {
  const ticket = { amount: 49_900, discount: null, pick: { mealAmount: 0, leisureAmount: 0 } };
  const at = (status: string, amountCents: number) => ({ status, ticket, bill: { amountCents, discountCents: 0 } }) as never;
  // 在店：明细还没有门票，预估的那一行算进小计
  expect(billTicketOf(at('open', 3_800))).toBe(ticket);
  expect(billSubtotalOf(at('open', 3_800))).toBe(53_700);
  // 结过账：¥499 已经在明细里了（原来写 ¥998）
  expect(billTicketOf(at('settled', 49_900))).toBeNull();
  expect(billSubtotalOf(at('settled', 49_900))).toBe(49_900);
  // 打过折的门票、单项折扣照旧减
  const off = { status: 'open', ticket: { ...ticket, discount: { discount: 9_900 } }, bill: { amountCents: 10_000, discountCents: 1_000 } } as never;
  expect(billSubtotalOf(off)).toBe(10_000 + 49_900 - 9_900 - 1_000);
});

test('结清之前问完（depositOffsetsOf、depositReturnLines、reviewChecksOf）', async ({ step: checkStep }) => {
  await checkStep('抵掉的押金照结账请求里带 depositNo 的那几笔算', () => {
    const rows = [
      { method: 'cash', deposit: 'D1', payTx: null, hkd: false },
      { method: 'bank_card', deposit: 'D2', payTx: null, hkd: false },
      { method: 'cash', payTx: null, hkd: false },
      { method: 'wallet', deposit: 'D3', payTx: null, hkd: false },
    ] as PayRow[];
    expect([...depositOffsetsOf(rows, [5000, 3000, 100, 200])]).toEqual([
      ['D1', 5000],
      ['D2', 3000],
      ['D3', 200], // 团员离场时刷的会员卡转过来的（CX103），请求里也带押金编号
    ]);
  });
  await checkStep('核对清单里的退法：原路退回一笔一行写参考号，当面退现金合一行写退给谁', () => {
    const held = { status: 'held', paidByOther: false } as const;
    const deposits = [
      { ...held, depositNo: 'D1', amount: 10000, method: 'wechat', recordedManually: true },
      { ...held, depositNo: 'D2', amount: 8000, method: 'cash', payerNote: '由 A8075 先付' },
    ] as never;
    const offsets = new Map([
      ['D1', 6000],
      ['D2', 5000],
    ]);
    const lines = depositReturnLines(deposits, offsets, { depositRefundRefs: [{ depositNo: 'D1', ref: 'R12345' }], depositReturnNote: '退给 A8075 本人' });
    expect(lines.at(-1)).toEqual({ label: '多出的预付 ¥30.00', value: '当面退现金 · 退给 A8075 本人' });
    expect(lines[0]!.value).toBe('原路退回 · 参考号 R12345');
  });
  await checkStep('客人自己付的现金预付比应收多：写要当面退多少现金（账上照记退，屏幕上原来一个字没写，钱箱会多出这笔）', () => {
    const held = { status: 'held', paidByOther: false } as const;
    const deposits = [
      { ...held, depositNo: 'D1', amount: 60_000, method: 'cash' },
      { ...held, depositNo: 'D2', amount: 8_000, method: 'cash', payerNote: '由 A8075 先付' },
      { ...held, depositNo: 'D3', amount: 10_000, method: 'wechat', recordedManually: true },
      { ...held, depositNo: 'D4', amount: 9_000, method: 'wallet' },
      { ...held, status: 'refunded', depositNo: 'D5', amount: 5_000, method: 'cash' },
    ] as never;
    const offsets = new Map([
      ['D1', 49_900],
      ['D2', 5_000],
      ['D3', 6_000],
    ]);
    // 微信的原路退、储值退回原卡、退过的都不从钱箱拿；别人付的那笔另有一行写退给谁
    expect(cashBackOf(deposits, offsets)).toBe(10_100 + 3_000);
    expect(ownCashBackLine(deposits, offsets)).toEqual([{ label: '多出的预付 ¥101.00', value: '当面退现金给客人' }]);
    expect(
      cashBackOf(
        deposits,
        new Map([
          ['D1', 60_000],
          ['D2', 8_000],
        ]),
      ),
    ).toBe(0);
    expect(ownCashBackLine(undefined, new Map())).toEqual([]);
  });
  await checkStep('还要确认的：没上钟的钟单（普通结账才有）、找零特别大；确认过的打勾，钟单或找零变了重新确认', () => {
    const base = { waitingNos: ['S1', 'S2'], unstartedOk: '', plain: true, change: 0, due: 10000, bigLimit: 50000, okMarks: {} };
    expect(reviewChecksOf(base).map((c) => c.key)).toEqual(['unstarted']);
    expect(reviewChecksOf({ ...base, plain: false })).toEqual([]);
    expect(reviewChecksOf({ ...base, unstartedOk: 'S1,S2' })[0]!.ok).toBe(true);
    expect(reviewChecksOf({ ...base, unstartedOk: 'S1' })[0]!.ok).toBe(false);
    const big = reviewChecksOf({ ...base, waitingNos: [], change: 60000 });
    expect(big).toHaveLength(1);
    expect(big[0]).toMatchObject({ key: 'big', ok: false, mark: '60000:10000', go: '找零 ¥600.00 没敲错' });
    expect(reviewChecksOf({ ...base, waitingNos: [], change: 60000, okMarks: { big: '60000:10000' } })[0]!.ok).toBe(true);
    expect(reviewChecksOf({ ...base, waitingNos: [], change: 60000, okMarks: { big: '50000:10000' } })[0]!.ok).toBe(false);
  });
  await checkStep('桌上还有餐费没结（这张牌是那桌的主牌）：写桌号、金额，回车确认才结清；又加了菜重新确认', () => {
    const base = { waitingNos: [], unstartedOk: '', plain: true, change: 0, due: 10000, bigLimit: 50000, okMarks: {} };
    const a01 = { sessionId: 7, tableId: 1, tableName: 'A01', mergedInto: null, tagCode: 'A8060', amount: 16400, parked: false };
    const c = reviewChecksOf({ ...base, tables: [a01, { ...a01, sessionId: 9, tableName: 'V1', mergedInto: 'V2', amount: 5000 }] });
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ key: 'table', ok: false, mark: '7:16400,9:5000', go: '餐费另外收，只结手牌' });
    expect(c[0]!.text).toContain('桌台 A01 的餐费 ¥164.00、桌台 V1（并在 V2） 的餐费 ¥50.00');
    expect(reviewChecksOf({ ...base, tables: [a01], okMarks: { table: '7:16400' } })[0]!.ok).toBe(true);
    expect(reviewChecksOf({ ...base, tables: [{ ...a01, amount: 20000 }], okMarks: { table: '7:16400' } })[0]!.ok).toBe(false);
    // 升级前的服务端没有这一项、桌上没有没结的：不问
    expect(reviewChecksOf(base)).toEqual([]);
    expect(reviewChecksOf({ ...base, tables: [] })).toEqual([]);
  });
});
