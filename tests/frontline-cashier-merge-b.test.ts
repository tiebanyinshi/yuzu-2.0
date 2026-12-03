// 新版收银台换到原地址之前补的（8.3.21，docs/FRONTLINE_MERGE.md）第二批里的纯逻辑（src/client/features/frontline/cashierDeskModel.ts）：
// ① 签赠券的来历（giftOriginText）：渠道 · 发放人 · 授权人 · 事由，缺的不出空段；
// ② 明细能不能由这个账号转走（lineFixable）：有「前台更正」随时可以，别的只能动自己在规定分钟内挂的；
// ③ 转项转哪几行（moveSetOf）：选中的这一行 + 它没退的加料；
// ④ 撤下备注（removableRemarks）：没撤下的、自己写的或有「前台更正」；
// ⑤ 备注的操作编号（remarkKeyFor）：原样再记沿用上次的编号，内容变了换新的；
// ⑥ 「撤下备注」在命令里，不占 F 键。秒级，不连数据库。

import { describe, expect, it } from 'vitest';
import type { BillLine } from '../src/shared/frontdesk';
import type { VisitRemark } from '../src/shared/frontdesk-remarks';
import { CMDS, giftOriginText, lineFixable, moveSetOf, remarkKeyFor, removableRemarks } from '../src/client/features/frontline/cashierDeskModel';

describe('giftOriginText：签赠券的来历', () => {
  it('四项都有：渠道 · 发放 · 授权 · 事由', () => {
    expect(giftOriginText({ channel: '管家部', issuerName: '林岚', authorizerName: '张经理', reason: 'E2E：老客户回馈' })).toBe('管家部 · 发放 林岚 · 授权 张经理 · E2E：老客户回馈');
  });

  it('缺发放人、授权人、事由时不出空段', () => {
    expect(giftOriginText({ channel: '前台', issuerName: '', authorizerName: null, reason: '' })).toBe('前台');
    expect(giftOriginText({ channel: '前台', authorizerName: '张经理' })).toBe('前台 · 授权 张经理');
  });
});

const T0 = Date.parse('2026-12-03T10:00:00Z');
const line = (over: Partial<BillLine> = {}): BillLine =>
  ({ id: 1, status: 'active', postedById: 5, postedAt: new Date(T0).toISOString(), amount: 1000, addonOf: null, source: 'other', sessionId: null, ...over }) as BillLine;

describe('lineFixable：这一行这个账号能不能转走、作废', () => {
  const opts = { staffId: 5, now: T0 + 10 * 60_000, selfMinutes: 15, canCorrect: false };

  it('有「前台更正」：别人挂的、早挂的都可以', () => {
    expect(lineFixable(line({ postedById: 9, postedAt: new Date(T0 - 86_400_000).toISOString() }), { ...opts, canCorrect: true })).toBe(true);
  });

  it('自己挂的、还在规定分钟内：可以（正好到点也算）', () => {
    expect(lineFixable(line(), opts)).toBe(true);
    expect(lineFixable(line(), { ...opts, now: T0 + 15 * 60_000 })).toBe(true);
  });

  it('自己挂的、超过规定分钟：不行', () => {
    expect(lineFixable(line(), { ...opts, now: T0 + 16 * 60_000 })).toBe(false);
  });

  it('别人挂的：没有「前台更正」就不行', () => {
    expect(lineFixable(line({ postedById: 9 }), opts)).toBe(false);
  });
});

describe('moveSetOf：转项转哪几行', () => {
  it('选中的这一行加上挂在它上面、没退的加料；别的行、退了的加料不带', () => {
    const main = line({ id: 10 });
    const lines = [main, line({ id: 11, addonOf: 10 }), line({ id: 12, addonOf: 10, status: 'voided' }), line({ id: 13 }), line({ id: 14, addonOf: 13 })];
    expect(moveSetOf(main, lines).map((l) => l.id)).toEqual([10, 11]);
  });

  it('没有加料：只有它自己', () => {
    const one = line({ id: 20 });
    expect(moveSetOf(one, [one, line({ id: 21 })]).map((l) => l.id)).toEqual([20]);
  });
});

const remark = (over: Partial<VisitRemark> = {}): VisitRemark => ({
  id: 1,
  scope: 'single',
  visitId: 1,
  tagCode: 'A8001',
  groupNo: null,
  tag: '',
  note: '客人对花生过敏',
  createdById: 5,
  createdByName: '小周',
  createdAt: new Date(T0).toISOString(),
  removed: null,
  ...over,
});

describe('removableRemarks：撤下备注能撤哪几条', () => {
  const list = [remark({ id: 1 }), remark({ id: 2, createdById: 9 }), remark({ id: 3, removed: { byName: '林岚', at: new Date(T0).toISOString(), reason: '写错了' } })];

  it('没有「前台更正」：只有自己写的、没撤下的', () => {
    expect(removableRemarks(list, 5, false).map((r) => r.id)).toEqual([1]);
  });

  it('有「前台更正」：别人写的也能撤；撤下过的不再列', () => {
    expect(removableRemarks(list, 5, true).map((r) => r.id)).toEqual([1, 2]);
  });
});

describe('remarkKeyFor：备注的操作编号', () => {
  let n = 0;
  const fresh = () => `k${++n}`;

  it('第一次记：新编号', () => {
    expect(remarkKeyFor(null, '1|single||过敏', fresh)).toEqual({ sig: '1|single||过敏', key: 'k1' });
  });

  it('没收到结果、原样再记：沿用上次的编号（服务端只记一条）', () => {
    const prev = { sig: '1|single||过敏', key: 'k1' };
    expect(remarkKeyFor(prev, '1|single||过敏', fresh)).toBe(prev);
  });

  it('换了内容、标签或范围：换新编号', () => {
    const prev = { sig: '1|single||过敏', key: 'k1' };
    expect(remarkKeyFor(prev, '1|single|客诉|过敏', fresh).key).not.toBe('k1');
    expect(remarkKeyFor(prev, '1|group||过敏', fresh).key).not.toBe('k1');
  });
});

describe('补的命令不改 demo 的 F 键位（第二批）', () => {
  it('撤下备注在命令里，没有 F 键', () => {
    expect(CMDS.find((c) => c.id === 'unnote')).toMatchObject({ name: '撤下备注', key: '', st: 'ok' });
  });
});
