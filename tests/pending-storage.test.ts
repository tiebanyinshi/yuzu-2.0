import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pendingView } from '../src/client/lib/pendingView';
import { reconcilePending, type FrontdeskPendingOp } from '../src/client/features/frontdesk/pending';
import { api, ApiError, UncertainError } from '../src/client/lib/api';
import { findPending, PendingStoreError, removePending, savePending, type PendingOp } from '../src/client/lib/pendingOps';
import { canResendErpOp, ErpPendingStoreError, removeErpPending, sendErpOp } from '../src/client/lib/erpPending';

const wallet = 'yuzu.pendingOps.v1';
const erp = 'yuzu.erpPending.v1';
const member: PendingOp = {
  key: 'a',
  type: 'recharge',
  url: '/api/recharge',
  body: { clientKey: 'a' },
  memberId: 1,
  memberName: '甲',
  amount: 100,
  summary: '登记',
  staffName: '乙',
  createdAt: '2026-01-01T00:00:00Z',
};
const pin = { key: 'test-pin', type: 'member_pay_pin' as const, url: '/api/test-pin', body: { clientKey: 'test-pin' }, summary: '甲', staffName: '乙' };
const records = new Map<string, string>();
const storage = {
  getItem: (key: string) => records.get(key) ?? null,
  setItem: (key: string, value: string) => records.set(key, value),
  removeItem: (key: string) => records.delete(key),
};
beforeEach(() => {
  records.clear();
  vi.stubGlobal('localStorage', storage);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('本机结果待确认', () => {
  it('同一个存储键只监听一次，跨页清空也刷新；认领只隐藏顶部提醒', () => {
    const tab = new EventTarget();
    vi.stubGlobal('window', tab);
    const invalidate = vi.fn();
    const rows = ['a', 'b'];
    const view = pendingView(
      wallet,
      () => rows,
      invalidate,
      (key) => key,
    );
    const first = vi.fn();
    const last = vi.fn();
    const off = view.subscribe(first);
    const stop = view.subscribe(last);
    const visible = view.snapshot();
    view.setClaimed('a', true);
    expect(view.snapshot()).toBe(visible);
    expect(view.bannerSnapshot()).toEqual(['b']);
    view.setInFlight(['a', 'b'], true);
    expect(view.snapshot()).toEqual([]);
    const change = (key: string | null) => tab.dispatchEvent(Object.assign(new Event('storage'), { key }));
    change(erp);
    expect(invalidate).not.toHaveBeenCalled();
    change(wallet);
    expect(invalidate).toHaveBeenCalledTimes(1);
    off();
    change(null);
    expect(last.mock.calls.length).toBe(first.mock.calls.length + 1);
    stop();
    change(wallet);
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('上一次只读失败，后面能写时，也不能把别人的原始记录覆盖成空表', () => {
    const original = JSON.stringify([{ ...member, key: 'earlier' }]);
    records.set(wallet, original);
    vi.spyOn(storage, 'getItem').mockImplementationOnce(() => {
      throw new Error('此刻读取失败');
    });
    expect(() => savePending(member)).toThrow(PendingStoreError);
    expect(records.get(wallet)).toBe(original);
    expect(findPending(1, 'recharge')?.key).toBe('earlier');
  });
  it('无法解析的旧记录留在原处，不能当作没有记录继续写款项', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    for (const raw of ['[{"key":"断在一半', '{}', 'null', '']) {
      records.set(wallet, raw);
      records.set(erp, raw);
      expect(() => savePending(member)).toThrow(PendingStoreError);
      await expect(sendErpOp(pin)).rejects.toBeInstanceOf(ErpPendingStoreError);
      expect([records.get(wallet), records.get(erp)]).toEqual([raw, raw]);
    }
    expect(post).not.toHaveBeenCalled();
  });
  it('读和写之间另一页加了单据时，不能覆盖。重新读后才能保存，删除只影响本笔', () => {
    const original = JSON.stringify([{ ...member, key: 'other' }]);
    vi.spyOn(storage, 'getItem').mockImplementationOnce(() => {
      records.set(wallet, original);
      return null;
    });
    expect(() => savePending(member)).toThrow(PendingStoreError);
    expect(records.get(wallet)).toBe(original);
    savePending(member);
    expect(JSON.parse(records.get(wallet)!)).toHaveLength(2);
    removePending(member);
    expect(records.get(wallet)).toBe(original);
  });
  it('夹着无法识别的旧条目时，已知条目仍可查回，新增与删除都不能丢掉旧条目', () => {
    const kept = [null, { unrecognized: 'v2' }];
    const earlier = { ...member, key: 'earlier' };
    records.set(wallet, JSON.stringify([earlier, ...kept]));
    expect(findPending(1, 'recharge')?.key).toBe('earlier');
    savePending(member);
    removePending(member);
    expect(JSON.parse(records.get(wallet)!)).toEqual([earlier, ...kept]);
  });

  it('同一个编号重提必须是同一请求，展示文案和本机时间不影响原样重提', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    const earlier = { ...pin, staffId: 7, createdAt: member.createdAt, uncertain: true };
    const raw = JSON.stringify([earlier]);
    records.set(erp, raw);
    for (const change of [{ url: '/api/other' }, { method: 'PUT' as const }, { staffId: 8 }, { body: { clientKey: pin.key, amount: 100 } }, { type: 'member_pay_pin_cancel' as const }]) {
      await expect(sendErpOp({ ...earlier, ...change })).rejects.toBeInstanceOf(ErpPendingStoreError);
      expect(records.get(erp)).toBe(raw);
    }
    expect(post).not.toHaveBeenCalled();
    savePending(member);
    expect(() => savePending({ ...member, body: { clientKey: 'a', amount: 10 } })).toThrow(PendingStoreError);
    expect(() => savePending({ ...member, summary: '换个描述', createdAt: '2026-01-02T00:00:00Z' })).not.toThrow();
    expect(JSON.parse(records.get(wallet)!)).toEqual([member]);
  });
  it('未知条目或重复条目占用同一编号时，不能把它们当作原单重提', () => {
    for (const rows of [[{ key: member.key, future: true }], [member, { ...member, url: '/api/other' }]]) {
      const raw = JSON.stringify(rows);
      records.set(wallet, raw);
      expect(() => savePending(member)).toThrow(PendingStoreError);
      expect(records.get(wallet)).toBe(raw);
    }
  });
  it('会员交易确认后写回失败，只在本页隐藏原请求，不能连同另一页的同号异单一起隐藏或清除', () => {
    const original = { ...member, key: 'member-write-failure' };
    savePending(original);
    vi.spyOn(storage, 'removeItem').mockImplementationOnce(() => {
      throw new Error('临时只读');
    });
    removePending(original);
    expect(findPending(original.memberId, original.type)).toBeUndefined();
    const changed = { ...original, body: { ...member, amount: 200 } };
    records.set(wallet, JSON.stringify([changed]));
    expect(findPending(original.memberId, original.type)).toEqual(changed);
    savePending({ ...member, key: 'another' });
    expect(JSON.parse(records.get(wallet)!)[0]).toEqual(changed);
  });
  it('ERP 收到旧请求的成功或超时后，不能删除或改写另一页留下的同号不同内容', async () => {
    const changed = JSON.stringify([{ ...pin, body: { clientKey: pin.key, version: 2 }, createdAt: member.createdAt }]);
    const post = vi.spyOn(api, 'post').mockImplementationOnce(async () => {
      records.set(erp, changed);
      return {};
    });
    await sendErpOp(pin);
    expect(records.get(erp)).toBe(changed);
    records.delete(erp);
    post.mockImplementationOnce(async () => {
      records.set(erp, changed);
      throw new UncertainError('network');
    });
    await expect(sendErpOp(pin)).rejects.toBeInstanceOf(UncertainError);
    expect(records.get(erp)).toBe(changed);
  });
  it('ERP 首次读失败时不把旧的待确认单当作首次提交清掉', async () => {
    const post = vi.spyOn(api, 'post').mockRejectedValue(new ApiError(409, 'BUSY', '忙'));
    const raw = JSON.stringify([{ ...pin, createdAt: member.createdAt }]);
    records.set(erp, raw);
    vi.spyOn(storage, 'getItem').mockImplementationOnce(() => {
      throw new Error('第一次读失败');
    });
    await expect(sendErpOp(pin)).rejects.toBeInstanceOf(ErpPendingStoreError);
    expect(post).not.toHaveBeenCalled();
    expect(records.get(erp)).toBe(raw);
  });
  it('保存失败时不留下消费密码的临时回调，不发请求', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    vi.spyOn(storage, 'setItem').mockImplementationOnce(() => {
      throw new Error('空间不足');
    });
    const op = { ...pin, key: 'failed' };
    await expect(sendErpOp(op, () => ({ extra: '不存本机' }))).rejects.toBeInstanceOf(ErpPendingStoreError);
    expect(canResendErpOp(op)).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });
  it('不确定后原编号重提被拒仍能查回，查回结论后清掉临时内容', async () => {
    const post = vi
      .spyOn(api, 'post')
      .mockRejectedValueOnce(new UncertainError('network'))
      .mockRejectedValueOnce(new ApiError(409, 'BUSY', '忙'));
    const op = { ...pin, key: 'unknown' };
    await expect(sendErpOp(op, () => ({ extra: '不存本机' }))).rejects.toBeInstanceOf(UncertainError);
    expect(canResendErpOp(op)).toBe(true);
    expect(records.get(erp)).not.toContain('不存本机');
    await expect(sendErpOp(op)).rejects.toBeInstanceOf(ApiError);
    expect(JSON.parse(records.get(erp)!)).toMatchObject([{ key: op.key, uncertain: true }]);
    expect(post).toHaveBeenCalledTimes(2);
    removeErpPending(op);
    expect(records.has(erp)).toBe(false);
    expect(canResendErpOp(op)).toBe(false);
  });
});

describe('网络恢复后的发牌重提', () => {
  const storageKey = 'yuzu.frontdeskPending.v1';
  const key = '64a83d7e-cea2-4d9d-90df-774b11812e33';
  const guest = { tagCode: 'A123', zone: 'male' };
  const body = { clientKey: key, guests: [guest], joinVisitId: null };
  const op: FrontdeskPendingOp = {
    key,
    type: 'checkin',
    url: '/api/frontdesk/checkins',
    body,
    tagCodes: [guest.tagCode],
    createdAt: new Date().toISOString(),
    visitId: null,
    staffName: '甲',
    summary: '接待',
    amount: null,
  };
  it('查回期间同号的请求已被替换或重复，不得用旧结果删除记录', async () => {
    const get = vi.spyOn(api, 'get');
    for (const replacement of [[{ ...op, body: { ...body, joinVisitId: 8 } }], [op, op], [op, { key, future: true }]]) {
      const changed = JSON.stringify(replacement);
      records.set(storageKey, JSON.stringify([op]));
      get.mockImplementationOnce(async () => {
        records.set(storageKey, changed);
        return { found: false, abandoned: true };
      });
      await reconcilePending(op, true);
      expect(records.get(storageKey)).toBe(changed);
    }
  });
  it('另一个标签已在按原号核对时，不排队补发，下一次可再查', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ found: false });
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    const request = vi.fn(async (_name: string, _options: unknown, run: (lock: object | null) => Promise<unknown>) => run(null));
    vi.stubGlobal('navigator', { locks: { request } });
    records.set(storageKey, JSON.stringify([op]));
    expect(await reconcilePending(op, true)).toEqual({ kind: 'pending' });
    expect(request).toHaveBeenCalledWith(expect.stringContaining(key), { ifAvailable: true }, expect.any(Function));
    expect(get).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
    request.mockRejectedValueOnce(new Error('不允许使用锁'));
    expect(await reconcilePending(op, true)).toEqual({ kind: 'pending' });
    expect(post).not.toHaveBeenCalled();
    request.mockImplementationOnce(async (_name, _options, run) => run({}));
    expect(await reconcilePending(op, true)).toMatchObject({ kind: 'resent' });
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('查回期间其他页面已经处理，或原记录对不上时，不自动发出写请求', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ found: false });
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    const raw = JSON.stringify([op]);
    records.set(storageKey, raw);
    get.mockImplementationOnce(async () => {
      records.delete(storageKey);
      return { found: false };
    });
    expect(await reconcilePending(op, true)).toEqual({ kind: 'pending' });
    records.set(storageKey, JSON.stringify([{ ...op, autoRejected: { at: op.createdAt, message: '已拒绝' } }]));
    expect(await reconcilePending(op, true)).toEqual({ kind: 'pending' });
    records.set(storageKey, JSON.stringify([{ ...op, body: { ...body, joinVisitId: 2 } }]));
    expect(await reconcilePending(op, true)).toEqual({ kind: 'pending' });
    for (const change of [
      { createdAt: '未知日期' },
      { createdAt: new Date(Date.now() + 3600000).toISOString() },
      { url: '/api/other' },
      { body: { ...body, clientKey: '另一个编号' } },
      { body: { ...body, guests: [{ ...guest, tagCode: 'A124' }] } },
      { body: { ...body, extra: true } },
      { body: { ...body, guests: [{ ...guest, boys: -1 }] } },
    ]) {
      const stale = { ...op, ...change };
      const original = JSON.stringify([stale]);
      records.set(storageKey, original);
      expect(await reconcilePending(stale, true)).toEqual({ kind: 'pending' });
      expect(records.get(storageKey)).toBe(original);
    }
    expect(post).not.toHaveBeenCalled();
  });
  it('接待、团队、负责人回来按原来的内容各重提一次，查回已生效时不再发', async () => {
    const get = vi.spyOn(api, 'get').mockResolvedValue({ found: false });
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    for (const extra of [{ guests: [{ ...guest, guestLabel: '甲', boys: 1, memberId: null }], ticketGrantId: null }, { groupBookingId: 8 }, { leaderReturnBookingId: 9 }]) {
      const current = { ...op, body: { ...body, ...extra } };
      records.set(storageKey, JSON.stringify([current]));
      expect(await reconcilePending(current, true)).toMatchObject({ kind: 'resent' });
      expect(post).toHaveBeenLastCalledWith('/api/frontdesk/checkins', current.body, { silent: true });
      expect(records.has(storageKey)).toBe(false);
    }
    get.mockResolvedValueOnce({ found: true, type: 'checkin', checkin: { visits: [] } });
    records.set(storageKey, JSON.stringify([op]));
    expect(await reconcilePending(op, true)).toMatchObject({ kind: 'found' });
    expect(post).toHaveBeenCalledTimes(3);
  });
});
