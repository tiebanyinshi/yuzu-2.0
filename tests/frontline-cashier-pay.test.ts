// 新版收银台（/crm/new/cashier）收款方式与收款时 ⌥ 键的纯逻辑（src/client/features/frontline/cashierDeskModel.ts，需求方 2026-12-01「修」）：
// ① 扫码通道没开（还在查、没查到也算）时「扫码支付」不能选、默认换成能用的第一种、↑↓ 跳过它、选着的不能用了回到默认，另加微信、支付宝；
//    通道开着时和原来一样（7 种，默认扫码支付）；
// ② 收款时 ⌥1–⌥9 选第几种收款方式，不能用的、超出的、等扫码 / 等 POS / 正在结账 / 结果待确认 / 就地问一句时只提示；⌥0、⌥N 只提示；
//    收款明细（旧版 PaymentsSection）展开着时照明细按钮上写的加第几种；
// ③ 收款中通道状态变了（payChannelShift，审稿 2026-12-01）：实际用的从扫码支付换走了（默认选着的也算）要提示、第一次回车先确认。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import { normalizeQuery } from '../src/shared/pinyin-initials';
import { deskStatus } from '../src/client/features/frontline/CashierDeskStatus';
import { CMDS, cmdHit, LOCKED_CMDS, payAltKey, payChannelShift, payMethodsOf, type PayStep } from '../src/client/features/frontline/cashierDeskModel';

const ids = (scan: Parameters<typeof payMethodsOf>[0]) => payMethodsOf(scan).list.map((m) => m.id);

describe('收款方式（payMethodsOf）', () => {
  it('通道开着：照原来的 7 种，默认扫码支付，没有不能用的', () => {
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

  it('通道没开：扫码支付还在第 1 个但不能用、写明原因，默认人民币现金，后面加微信、支付宝', () => {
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

  it('还在查、没查到通道状态：一样不能扫码收，原因各写一句', () => {
    for (const s of ['loading', 'error'] as const) {
      const m = payMethodsOf(s);
      expect(m.scanOff).toMatch(/微信或支付宝登记/);
      expect(m.resolve(null)).toBe(1);
      expect(m.offOf(m.list[0]!)).toBe(m.scanOff);
    }
    expect(payMethodsOf('loading').scanOff).toMatch(/^正在查/);
    expect(payMethodsOf('error').scanOff).toMatch(/^没查到/);
  });

  it('通道从没开变成开着：选着的微信（第 8 种）不在了，回到默认扫码支付', () => {
    expect(payMethodsOf('on').resolve(7)).toBe(0);
  });

  it('CX74：通道开着、服务端放开了手工登记（通道故障或后台关了开关）：9 种都列，默认还是扫码支付；故障时写明原因，后台关了开关的不写', () => {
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

describe('收款时的 ⌥ 键（payAltKey）', () => {
  const base = { payStep: null, busy: false, locked: false, asking: null, rows: null };
  it('⌥1–⌥9 选第几种；不能用的、超出的只提示', () => {
    const off = payMethodsOf('off');
    expect(payAltKey('2', { ...base, methods: off })).toEqual({ pick: 1 });
    expect(payAltKey('9', { ...base, methods: off })).toEqual({ pick: 8 });
    const scan = payAltKey('1', { ...base, methods: off });
    expect(scan).toMatchObject({ text: '「扫码支付」现在不能用，没有换', body: off.scanOff });
    expect(payAltKey('1', { ...base, methods: payMethodsOf('on') })).toEqual({ pick: 0 });
    expect(payAltKey('8', { ...base, methods: payMethodsOf('on') })).toMatchObject({ text: '收款方式只有 7 种' });
  });

  it('⌥0、⌥N 收款时只提示，不打开全部功能、不去通知页', () => {
    const methods = payMethodsOf('on');
    expect(payAltKey('0', { ...base, methods })).toMatchObject({ text: '正在收款：⌥0 先不打开全部功能' });
    expect(payAltKey('N', { ...base, methods })).toMatchObject({ text: '正在收款：⌥N 先不去系统通知' });
  });

  it('等扫码、等 POS、正在结账、结果待确认、就地问一句时不换方式', () => {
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

describe('收款明细展开着时的 ⌥ 键（payAltKey 的 rows）', () => {
  const base = { payStep: null, busy: false, locked: false, asking: null };
  const rows = [
    { label: '微信', disabled: false },
    { label: '支付宝', disabled: false },
    { label: '现金', disabled: false },
    { label: '优惠/免单', disabled: true },
  ];
  it('照明细按钮上写的加第几种，不改上面选着的收款方式', () => {
    const methods = payMethodsOf('off');
    expect(payAltKey('1', { ...base, methods, rows })).toEqual({ row: 0 });
    expect(payAltKey('3', { ...base, methods, rows })).toEqual({ row: 2 });
  });
  it('灰的、超出的只提示；等扫码、正在结账时照旧不动', () => {
    const methods = payMethodsOf('on');
    expect(payAltKey('4', { ...base, methods, rows })).toMatchObject({ text: '「优惠/免单」现在加不了' });
    expect(payAltKey('6', { ...base, methods, rows })).toMatchObject({ text: '收款明细里只有 4 种可以加' });
    expect(payAltKey('1', { ...base, methods, rows, busy: true })).toMatchObject({ text: '正在结账，稍等' });
    expect(payAltKey('1', { ...base, methods, rows, payStep: { kind: 'scan', label: '扫码支付', amount: 1 } })).toMatchObject({ text: '正在等扫码，没有换方式' });
    expect(payAltKey('0', { ...base, methods, rows })).toMatchObject({ text: '正在收款：⌥0 先不打开全部功能' });
  });
});

describe('收款中扫码通道状态变了（payChannelShift）', () => {
  const off = payMethodsOf('off');
  const on = payMethodsOf('on');
  const cash = off.list[off.resolve(null)]!;
  const base = { paying: true, scanOn: false, stepScan: false, scanWaiting: false, scanOff: off.scanOff };
  it('默认选着扫码支付（收银员没自己选）、还没进等待扫码，通道关了：提示还没有收，第一次回车先确认', () => {
    const r = payChannelShift({ ...base, wasId: 'scan', now: cash });
    expect(r.dropStep).toBe(false);
    expect(r.confirm).toBe(true);
    expect(r.toast).toMatchObject({ tone: 'error', title: '扫码通道没开了，还没有收' });
    expect(r.toast?.body).toMatch(/^收款方式换成了「人民币现金」：确认用它收就再按一次回车/);
  });
  it('正在等待扫码、还没扫出去：作废这一步；已经扫出去的不动、照旧先查回', () => {
    expect(payChannelShift({ ...base, wasId: 'scan', now: cash, stepScan: true })).toMatchObject({ dropStep: true, confirm: true, toast: { title: '扫码通道没开了，这一笔没有收' } });
    expect(payChannelShift({ ...base, wasId: 'scan', now: cash, stepScan: true, scanWaiting: true })).toMatchObject({
      dropStep: false,
      confirm: true,
      toast: { title: '扫码通道没开了：已经扫出去的这一笔照旧先查回' },
    });
  });
  it('还在查 → 开着（现金变成扫码支付）、开着以后微信不在了：只提示换成了哪种，清掉确认', () => {
    const scan = on.list[on.resolve(null)]!;
    expect(payChannelShift({ ...base, scanOn: true, scanOff: null, wasId: 'cash', now: scan })).toMatchObject({
      dropStep: false,
      confirm: false,
      toast: { tone: 'info', title: '收款方式换成了「扫码支付」' },
    });
    expect(payChannelShift({ ...base, scanOn: true, scanOff: null, wasId: 'wechat', now: scan }).toast).toMatchObject({ title: '收款方式换成了「扫码支付」' });
  });
  it('实际用的没变（还在查 → 没开，都是现金）、不在收款时：不提示', () => {
    expect(payChannelShift({ ...base, wasId: 'cash', now: cash })).toEqual({ dropStep: false, confirm: undefined, toast: null });
    expect(payChannelShift({ ...base, paying: false, wasId: 'scan', now: cash })).toEqual({ dropStep: false, confirm: undefined, toast: null });
  });
  it('还在查通道状态：标出来（没自己选过方式就先不收）', () => {
    expect(payMethodsOf('loading').loading).toBe(true);
    expect(payMethodsOf('off').loading).toBe(false);
  });
});

describe('结果待确认时锁住的命令（LOCKED_CMDS，收银台改版 CX47）', () => {
  it('F8 预付、⇧空格 买单不离场、押金、退押金、锁牌外出、先离场都锁住；都是收银台真有的命令', () => {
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
    for (const id of ['undo', 'printonly', 'history']) expect(LOCKED_CMDS.has(id), id).toBe(false);
  });
  it('操作记录不再挂 Ctrl+Z（CX46）', () => {
    expect(CMDS.find((c) => c.id === 'undo')?.key).toBe('');
  });
});

describe('收银台界面（CX59）：藏起没接上的命令、统一叫法、旧拼音照样找得到', () => {
  it('促销、附加费、审批中心、操作日志藏起来了（G1）', () => {
    for (const name of ['促销', '附加费', '审批中心', '操作日志'])
      expect(
        CMDS.some((c) => c.name === name),
        name,
      ).toBe(false);
  });
  it('改名的命令：新名字、旧名字、旧拼音首字母都对得上（G4）', () => {
    const hit = (raw: string) => CMDS.filter((c) => cmdHit(c, raw, normalizeQuery(raw))).map((c) => c.name);
    expect(hit('bd')).toEqual(expect.arrayContaining(['补单', '加入本单']));
    expect(hit('并单')).toEqual(['加入本单']);
    expect(hit('ycsp')).toEqual(['移出同行']);
    expect(hit('hbjz')).toEqual(['全组离场']);
    expect(hit('qbbg')).toEqual(['全部不管']);
    expect(hit('qbx')).toEqual(['全部不管']);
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
