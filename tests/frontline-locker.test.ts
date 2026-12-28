// 前端线第三波 · 柜况新版的纯逻辑（src/client/features/frontline/lockerDeskModel.ts，验收单 docs/FRONTLINE_LOCKER.md）
import { expect } from 'vitest';
import { test } from './steps';
import type { BoardTag } from '../src/shared/frontdesk';
import type { LockerSelectView } from '../src/shared/lockers';
import { canResendClean, cleanPendingOfStore, isLockerCleanPending, lockerCleanPending, resendableClean } from '../src/client/features/frontline/lockerCleanPending';
import { canResend, isPending, lockerDeskPending, ofStore, resendable } from '../src/client/features/frontline/lockerDeskPending';
import {
  afterText,
  countStates,
  countTiers,
  findLocker,
  looksLikeScan,
  PHONE_ZONE,
  reasonEnter,
  reasonProblem,
  resolveQuery,
  tagOpDone,
  tagOpRequest,
  zoneKeyOf,
  zonesOf,
  zoneTags,
  zoneTitle,
} from '../src/client/features/frontline/lockerDeskModel';

let seq = 0;
const tag = (code: string, over: Partial<BoardTag> = {}): BoardTag => ({
  id: ++seq,
  code,
  zone: 'male',
  kind: /^\d+$/.test(code) ? 'vip' : 'normal',
  vipLevel: /^\d+$/.test(code) ? 1 : null,
  locked: false,
  lockReason: null,
  active: true,
  isSynthetic: false,
  serviceStatus: 'normal',
  serviceNote: null,
  visit: null,
  cabinetTier: null,
  lastReleasedAt: null,
  ...over,
});

const TAGS: BoardTag[] = [
  tag('A8060'),
  tag('A8061', { locked: true, lockReason: '柜锁故障' }),
  tag('B8186'),
  tag('8001', { vipLevel: 3 }),
  tag('9033', { vipLevel: 1 }),
  tag('A6001', { zone: 'female' }),
  tag('D6581', { zone: 'female', serviceStatus: 'repair', serviceNote: '锁打不开' }),
];

test('分区页签', async ({ step }) => {
  await step('普通柜按区、VIP 各级合成一个页签（需求方第 2 条 B），VIP 按等级排', () => {
    expect(zonesOf(TAGS, 'male')).toEqual(['male:A', 'male:B', 'male:VIP']);
    expect(zonesOf(TAGS, 'female')).toEqual(['female:A', 'female:D']);
    expect(zoneTags(TAGS, 'male:VIP').map((t) => t.code)).toEqual(['9033', '8001']);
    expect(zoneKeyOf(TAGS[3]!)).toBe('male:VIP');
    expect(zoneTitle('male:A')).toBe('男宾 A 区');
    expect(zoneTitle('female:VIP', true)).toBe('VIP 柜');
    expect(zoneTitle(PHONE_ZONE, true)).toBe('手机柜');
  });
  await step('各状态计数', () => {
    const c = countStates([...TAGS, tag('A8062', { serviceStatus: 'cleaning', serviceNote: '离场待清洁' })]);
    expect(c.locked).toBe(1);
    expect(c.repair).toBe(1);
    expect(c.cleaning).toBe(1);
    expect(c.free).toBe(5);
  });
  await step('柜子三类型计数（单号下柜、双号上柜、VIP 柜默认通柜）', () => {
    const male = TAGS.filter((t) => t.zone === 'male');
    expect(countTiers(male, 'even_upper')).toEqual({ upper: 2, lower: 1, full: 2 });
    expect(countTiers(male, 'none')).toEqual({ upper: 0, lower: 0, full: 0 });
  });
});

test('敲柜号、区名', async ({ step }) => {
  await step('柜号就是手牌号：整号、小写、全角、只输数字都认', () => {
    expect(findLocker(TAGS, 'a8061')?.code).toBe('A8061');
    expect(findLocker(TAGS, 'Ａ８０６１')?.code).toBe('A8061');
    expect(findLocker(TAGS, '8186')?.code).toBe('B8186');
    expect(findLocker(TAGS, '8001')?.code).toBe('8001');
    expect(findLocker(TAGS, '7777')).toBeNull();
  });
  await step('区名换区，前面可以带男 / 女；对不上的写「没有对得上」', () => {
    const ctx = { tags: TAGS, sex: 'male' as const, phones: null };
    expect(resolveQuery('b', ctx)).toEqual({ kind: 'zone', sex: 'male', zone: 'male:B' });
    expect(resolveQuery('女d区', ctx)).toEqual({ kind: 'zone', sex: 'female', zone: 'female:D' });
    expect(resolveQuery('vip', ctx)).toEqual({ kind: 'zone', sex: 'male', zone: 'male:VIP' });
    expect(resolveQuery('女', ctx)).toEqual({ kind: 'zone', sex: 'female', zone: 'female:A' });
    expect(resolveQuery('手机柜', ctx)).toEqual({ kind: 'phone', no: null });
    expect(resolveQuery('清卡', ctx)).toEqual({ kind: 'clear' });
    const none = resolveQuery('zz?', ctx);
    expect(none.kind === 'none' && none.text).toContain('没有对得上「zz?」');
    const miss = resolveQuery('A9999', ctx);
    expect(miss.kind === 'none' && miss.text).toContain('柜号就是手牌号');
  });
  await step('手机柜号', () => {
    const phones = [{ no: 'P012', uid: null, doorOpen: null, since: null, holder: null, issue: null }] as LockerSelectView[];
    expect(resolveQuery('p12', { tags: TAGS, sex: 'male', phones })).toEqual({ kind: 'phone', no: 'P012' });
  });
});

test('写原因', async ({ step }) => {
  const opts = ['找回手牌了', '查过了，能正常用'];
  await step('框里只有 1 位数字再回车才算选常用原因，别的字都当原因', () => {
    expect(reasonEnter('2', -1, opts)).toEqual({ kind: 'pick', value: '查过了，能正常用' });
    expect(reasonEnter('12 点的客人说打不开', -1, opts)).toEqual({ kind: 'text', value: '12 点的客人说打不开' });
    expect(reasonEnter('3', -1, opts).kind).toBe('hint');
  });
  await step('空着回车：↑↓ 动过选高亮的，没动过提示，不默认选第 1 项', () => {
    expect(reasonEnter('', 1, opts)).toEqual({ kind: 'pick', value: '查过了，能正常用' });
    expect(reasonEnter('', -1, opts).kind).toBe('hint');
  });
  await step('原因 2–100 字；像刷到的卡号的不算', () => {
    expect(reasonProblem('坏')).not.toBeNull();
    expect(reasonProblem('A8061')).toContain('卡号');
    expect(reasonProblem('04A1B2C3')).toContain('卡号');
    expect(reasonProblem('柜门关不上')).toBeNull();
    expect(looksLikeScan('柜门关不上')).toBe(false);
  });
});

test('锁牌、报修、暂停的结果待确认', async ({ step }) => {
  await step('柜子现在的样子是不是要的结果', () => {
    expect(tagOpDone('lock', { locked: true, serviceStatus: 'normal' })).toBe(true);
    expect(tagOpDone('unlock', { locked: true, serviceStatus: 'normal' })).toBe(false);
    expect(tagOpDone('repair', { locked: false, serviceStatus: 'repair' })).toBe(true);
    expect(tagOpDone('pause', { locked: false, serviceStatus: 'repair' })).toBe(false);
    expect(tagOpDone('fixed', { locked: false, serviceStatus: 'normal' })).toBe(true);
    expect(tagOpDone('resume', { locked: false, serviceStatus: 'paused' })).toBe(false);
  });
  await step('请求：锁定带原因；报修、暂停、恢复走 /service，原因写进说明', () => {
    expect(tagOpRequest('lock', 7, '柜门坏了')).toEqual({ url: '/api/frontdesk/tags/7/lock', body: { reason: '柜门坏了' } });
    expect(tagOpRequest('repair', 7, '锁打不开')).toEqual({ url: '/api/frontdesk/tags/7/service', body: { status: 'repair', note: '锁打不开' } });
    expect(tagOpRequest('resume', 7, '查过了')).toEqual({ url: '/api/frontdesk/tags/7/service', body: { status: 'normal', note: '查过了' } });
  });
  await step('做完以后还发不发得出去', () => {
    expect(afterText(TAGS[0]!)).toBe('现在可以发');
    expect(afterText(TAGS[1]!)).toContain('锁定了（柜锁故障）');
  });
});

test('柜况「结果待确认」的本机记录（Codex 安全审查）', async ({ step }) => {
  const ok = {
    id: '1b4e28ba-2fa1-11d2-883f-0016d3cca427',
    storeId: 1,
    staffId: 7,
    staffName: '小王',
    tagId: 12,
    code: 'A8012',
    op: 'lock' as const,
    reason: '客人说丢了',
    at: '2026-12-02T12:00:00.000Z',
  };
  await step('只认格式对的：不存请求地址与内容，项目只能是那六种，柜号、原因有长度，时间不在以后', () => {
    expect(isPending(ok)).toBe(true);
    expect(isPending({ ...ok, op: 'delete' })).toBe(false);
    expect(isPending({ ...ok, staffId: undefined })).toBe(false);
    expect(isPending({ ...ok, tagId: -1 })).toBe(false);
    expect(isPending({ ...ok, code: 'A8012/../unlock' })).toBe(false);
    expect(isPending({ ...ok, reason: ' ' })).toBe(false);
    expect(isPending({ ...ok, at: 'later' })).toBe(false);
    expect(isPending({ ...ok, at: new Date(Date.now() + 86_400_000).toISOString() })).toBe(false);
    expect(isPending(null)).toBe(false);
  });
  await step('本店的都列出来（换班的同事也看得到）；按原内容重提只认这个页面自己记下、现在登录的这位', () => {
    const list = [ok, { ...ok, id: 'b0000000-0000', staffId: 8 }, { ...ok, id: 'c0000000-0000', storeId: 2 }].filter(isPending);
    expect(ofStore(list, 1).map((p) => p.id)).toEqual([ok.id, 'b0000000-0000']);
    // 本机记录里写着是 7 号记的，但不是这个页面记下的：不能重提
    expect(canResend(ok, 7)).toBe(false);
    const own = { ...ok, id: '2c4e28ba-2fa1-11d2-883f-0016d3cca427' };
    lockerDeskPending.add(own);
    expect(canResend(own, 7)).toBe(true);
    expect(canResend(own, 8)).toBe(false);
    // 第 5 轮：留着编号、把内容改成解锁别的柜，不让重提；重提用的是原件
    expect(canResend({ ...own, op: 'unlock', tagId: 13, code: 'A8013' }, 7)).toBe(false);
    expect(resendable({ ...own, at: '2026-12-02T12:05:00.000Z' }, 7)).toEqual(own);
    lockerDeskPending.remove(own.id);
    expect(canResend(own, 7)).toBe(false);
  });
});

test('清洁完成（单柜 / 本区批量）「结果待确认」的本机记录与幂等防篡改（PR #1072 Codex P1）', async ({ step }) => {
  const single = {
    clientKey: '5e4e28ba-2fa1-41d2-883f-0016d3cca427',
    storeId: 1,
    staffId: 7,
    staffName: '小王',
    opKind: 'single' as const,
    tagId: 12,
    code: 'A8060',
    zoneKey: null,
    zoneName: '',
    excludeCodes: [],
    reason: '清扫完毕',
    at: '2026-12-28T05:00:00.000Z',
  };
  const zone = {
    clientKey: '6f4e28ba-2fa1-41d2-883f-0016d3cca427',
    storeId: 1,
    staffId: 7,
    staffName: '小王',
    opKind: 'zone' as const,
    tagId: null,
    code: null,
    zoneKey: 'male:A',
    zoneName: '男宾 A 区',
    excludeCodes: ['A8061'],
    reason: '本区清扫完毕',
    at: '2026-12-28T05:01:00.000Z',
  };
  await step('字段校验：单柜与本区结构严格互斥，拒绝非法 UUID、柜号、分区键或过短原因', () => {
    expect(isLockerCleanPending(single)).toBe(true);
    expect(isLockerCleanPending(zone)).toBe(true);
    expect(isLockerCleanPending({ ...single, clientKey: 'not-a-uuid' })).toBe(false);
    expect(isLockerCleanPending({ ...single, zoneKey: 'male:A' })).toBe(false);
    expect(isLockerCleanPending({ ...zone, tagId: 12 })).toBe(false);
    expect(isLockerCleanPending({ ...zone, zoneKey: 'bad' })).toBe(false);
    expect(isLockerCleanPending({ ...single, reason: 'a' })).toBe(false);
    expect(isLockerCleanPending({ ...zone, excludeCodes: ['../etc'] })).toBe(false);
  });
  await step('保存后仅本次页面会话的原经办人可原样重提，篡改任意字段立刻拒重提；本机存储不可用时拒绝记入', () => {
    lockerCleanPending._clearOriginalsForTest();
    // Node 环境无 localStorage 时必须返回 false（AGENTS.md：存不了就不发），且不污染内存原件
    expect(lockerCleanPending.add(single)).toBe(false);
    expect(canResendClean(single, 7)).toBe(false);

    const store = new Map<string, string>();
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    try {
      expect(canResendClean(single, 7)).toBe(false);
      expect(lockerCleanPending.add(single)).toBe(true);
      expect(lockerCleanPending.add(zone)).toBe(true);
      expect(cleanPendingOfStore(lockerCleanPending.list(), 1).map((x) => x.clientKey)).toEqual([single.clientKey, zone.clientKey]);
      expect(cleanPendingOfStore(lockerCleanPending.list(), 2)).toEqual([]);
      expect(canResendClean(single, 7)).toBe(true);
      expect(canResendClean(single, 8)).toBe(false);
      expect(canResendClean({ ...single, tagId: 99, code: 'A8099' }, 7)).toBe(false);
      expect(canResendClean({ ...zone, excludeCodes: [] }, 7)).toBe(false);
      expect(resendableClean(zone, 7)).toEqual(zone);
      lockerCleanPending.remove(single.clientKey);
      lockerCleanPending.remove(zone.clientKey);
      expect(canResendClean(single, 7)).toBe(false);
    } finally {
      if (prevStorage) Object.defineProperty(globalThis, 'localStorage', prevStorage);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });
});
