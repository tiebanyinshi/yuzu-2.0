import { beforeEach, describe, it, expect, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  request: vi.fn(),
}));
vi.mock('../src/client/lib/api', () => {
  class ApiError extends Error {
    constructor(public status: number) {
      super('rejected');
    }
  }
  class UncertainError extends Error {}
  return {
    api: { get: mocks.get, post: mocks.post },
    request: mocks.request,
    ApiError,
    UncertainError,
    // 8.1.3：管家部判断「明确没处理」、「第一次提交没发出去」改用 lib/api 的这两个（这里没有断网的情况，原样返回）
    isRejected: (e: unknown) => e instanceof ApiError && e.status < 500,
    notSentAsRejection: (e: unknown) => e,
  };
});
import { ApiError, UncertainError } from '../src/client/lib/api';
import { conciergeFetch, forgetPending, pendingRequests, setConciergeActor, loadReceipt, loadWorkspace, unresolvedPending, retryPending } from '../src/client/features/concierge/api';
import { receiptSubmission } from '../src/client/features/concierge/receipt-submission';
import { createWorkspaceRequestIds } from '../src/client/features/concierge/workspace-request';
import { applyDraftCatalog, inputReceiptItems } from '../src/client/features/concierge/receipt-input';
import type { CatalogItem } from '../src/client/features/concierge/types';
let actor = 1000;
let storage = new Map<string, string>();
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) || null,
    setItem: (k: string, v: string) => storage.set(k, v),
  });
  vi.stubGlobal('window', new EventTarget());
  vi.clearAllMocks();
  setConciergeActor(++actor);
});
const input = () => ({
  method: 'POST',
  body: JSON.stringify({
    requestId: 'original-id',
    action: 'createMember',
    payload: { name: '合成客户', cardNo: 'QA' },
  }),
});
describe('管家持久操作编号与按需详情', () => {
  it('本机存储静默失败时禁止发送写请求', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow('尚未发送');
    expect(mocks.request).not.toHaveBeenCalled();
  });
  it('曾超时的原编号重提即使409也保留，直到查回或明确停止', async () => {
    mocks.request.mockRejectedValueOnce(new UncertainError('network'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow('结果待确认');
    expect(pendingRequests()).toHaveLength(1);
    mocks.request.mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'rejected'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow();
    expect(pendingRequests()[0]?.requestId).toBe('original-id');
  });
  it('首次明确校验失败可清除该编号，不产生假未决', async () => {
    mocks.request.mockRejectedValueOnce(new ApiError(400, 'VALIDATION', 'bad input'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow();
    expect(pendingRequests()).toHaveLength(0);
  });
  it('历史第501单的详情在无新版本的轮询后仍保留', async () => {
    const full = {
      id: 'old-501',
      version: 2,
      rawText: '旧单全文',
      items: [{ name: '标准项目' }],
    };
    mocks.get.mockImplementation(async (url: string) => (url.endsWith('/revision') ? { revision: 'same' } : url.endsWith('/receipts/old-501') ? full : { receipts: [{ id: 'new-1', version: 1 }] }));
    await conciergeFetch('/api/concierge/workspace');
    await loadReceipt('old-501');
    const result = await (await conciergeFetch('/api/concierge/workspace')).json();
    expect(result.receipts.find((r: any) => r.id === 'old-501')).toEqual(full);
  });
  it('近期单据的同版本摘要也被完整明细替换，不能经轮询清空项目', async () => {
    const full = {
      id: 'recent-1',
      version: 1,
      rawText: '完整识别原文',
      items: [{ name: '实际识别明细', amountCents: 3200 }],
    };
    mocks.get.mockImplementation(async (url: string) =>
      url.endsWith('/revision')
        ? { revision: 'same' }
        : url.endsWith('/receipts/recent-1')
          ? full
          : {
              receipts: [{ id: 'recent-1', version: 1, rawText: '', itemsText: '' }],
            },
    );
    await conciergeFetch('/api/concierge/workspace');
    await loadReceipt('recent-1');
    const result = await (await conciergeFetch('/api/concierge/workspace')).json();
    expect(result.receipts[0]).toEqual(full);
  });
  // ── 主线整改（docs/HANDOFF_V8012.md）──
  it('正在发的请求不算「结果待确认」；没有明确结果以后才算', async () => {
    let seenWhileSending = -1;
    mocks.request.mockImplementationOnce(async () => {
      // 请求在路上：本机已经记下（发之前存的），但不显示成待确认
      expect(pendingRequests()).toHaveLength(1);
      seenWhileSending = unresolvedPending().length;
      throw new UncertainError('timeout');
    });
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow('结果待确认');
    expect(seenWhileSending).toBe(0);
    expect(unresolvedPending().map((p) => p.requestId)).toEqual(['original-id']);
  });
  it('页面关掉时还在发的那一笔（本机存着、没来得及标待确认）：再打开也算结果待确认，拦新写入；原编号重提被拒绝也不删', async () => {
    // 发之前存下的样子：有编号与原请求，没有 uncertain；本页没在发（新打开的页面）
    storage.set(`yuzu:concierge:pending:${actor}`, JSON.stringify([{ ...JSON.parse(input().body), createdAt: '2026-12-09T05:00:00.000Z' }]));
    expect(unresolvedPending().map((p) => p.requestId)).toEqual(['original-id']);
    const other = { method: 'POST', body: JSON.stringify({ requestId: 'second-id', action: 'createMember', payload: { name: '合成客户', cardNo: 'QA' } }) };
    await expect(conciergeFetch('/api/concierge/workspace', other)).rejects.toThrow('尚未发送');
    expect(mocks.request).not.toHaveBeenCalled();
    mocks.request.mockRejectedValueOnce(new ApiError(409, 'CONFLICT', 'rejected'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow();
    expect(pendingRequests().map((p) => [p.requestId, p.uncertain])).toEqual([['original-id', true]]);
  });
  it('有一笔结果待确认时，不发新的写入（换个编号重新填一遍也不行）；原编号原样重试可以', async () => {
    mocks.request.mockRejectedValueOnce(new UncertainError('timeout'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow();
    mocks.request.mockClear();
    const again = {
      method: 'POST',
      body: JSON.stringify({
        requestId: 'second-id',
        action: 'createMember',
        payload: { name: '合成客户', cardNo: 'QA' },
      }),
    };
    await expect(conciergeFetch('/api/concierge/workspace', again)).rejects.toThrow('尚未发送');
    expect(mocks.request).not.toHaveBeenCalled();
    expect(pendingRequests().map((p) => p.requestId)).toEqual(['original-id']);
    // 原编号、原内容重试：照常发；成功以后清掉，别的写入恢复
    mocks.request.mockResolvedValueOnce({ id: 'm1' });
    await conciergeFetch('/api/concierge/workspace', input());
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(unresolvedPending()).toHaveLength(0);
    mocks.request.mockResolvedValueOnce({ id: 'm2' });
    await conciergeFetch('/api/concierge/workspace', again);
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });
  it('待确认面板的「原样重试」只发原来的操作、内容与编号', async () => {
    mocks.request.mockRejectedValueOnce(new UncertainError('timeout'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow();
    mocks.post.mockResolvedValueOnce({ id: 'm1' });
    await retryPending(unresolvedPending()[0]!);
    expect(mocks.post).toHaveBeenCalledWith(
      '/api/concierge/workspace',
      {
        action: 'createMember',
        payload: { name: '合成客户', cardNo: 'QA' },
        requestId: 'original-id',
      },
      { pendingRetry: true },
    );
    expect(pendingRequests()).toHaveLength(0);
  });
  it('同步版本号没变：不重新取工作区、告诉页面没有变化；取到凭证明细以后算有变化', async () => {
    const full = { id: 'r1', version: 1, rawText: '原文', items: [{ name: '项目' }] };
    let rev = '7';
    mocks.get.mockImplementation(async (url: string) => (url.endsWith('/revision') ? { revision: rev } : url.endsWith('/receipts/r1') ? full : { receipts: [{ id: 'r1', version: 1 }] }));
    const first = await loadWorkspace();
    expect(first.changed).toBe(true);
    const second = await loadWorkspace();
    expect(second.changed).toBe(false);
    expect(second.data).toBe(first.data);
    expect(mocks.get.mock.calls.filter((c) => c[0] === '/api/concierge/workspace')).toHaveLength(1);
    await loadReceipt('r1');
    const third = await loadWorkspace();
    expect(third.changed).toBe(true);
    expect(third.data.receipts[0]).toEqual(full);
    expect((await loadWorkspace()).changed).toBe(false);
    rev = '8';
    expect((await loadWorkspace()).changed).toBe(true);
    expect(mocks.get.mock.calls.filter((c) => c[0] === '/api/concierge/workspace')).toHaveLength(2);
  });
  it('本机存的待确认记录不是数组（被别的东西写坏）时当作没有，不让页面崩掉', () => {
    storage.set(`yuzu:concierge:pending:${actor}`, JSON.stringify({ broken: true }));
    expect(pendingRequests()).toEqual([]);
    expect(unresolvedPending()).toEqual([]);
  });
});

describe('管家工作台的编辑与重试', () => {
  it('结果未明时允许原样重试，拒绝改填或换动作；解除后改填只取一次新编号', async () => {
    const nextId = vi.fn(() => 'corrected-id');
    const reserve = createWorkspaceRequestIds((id) => pendingRequests().some((p) => p.requestId === id), nextId);
    const data = { name: '合成客户', cardNo: 'QA' };
    const edited = { ...data, cardNo: 'QA-2' };
    const key = 'original-id';
    expect(reserve(key, 'createMember', data)).toBe(key);
    mocks.request.mockRejectedValueOnce(new UncertainError('timeout'));
    await expect(conciergeFetch('/api/concierge/workspace', input())).rejects.toThrow('结果待确认');
    expect(reserve(key, 'createMember', edited)).toBeNull();
    expect(reserve(key, 'updateMember', data)).toBeNull();
    expect(reserve(key, 'createMember', { ...data })).toBe(key);
    expect(nextId).not.toHaveBeenCalled();
    forgetPending(key);
    expect(reserve(key, 'createMember', edited)).toBe('corrected-id');
    expect(reserve(key, 'createMember', { ...edited })).toBe('corrected-id');
    expect(nextId).toHaveBeenCalledTimes(1);
  });
});

describe('管家凭证的目录匹配与金额转换', () => {
  const item: CatalogItem = {
    id: 'water',
    name: '瓶装水',
    spec: '1.5L',
    aliases: ['饮用水1.5L'],
    code: 'QA',
    packageIncluded: true,
    active: true,
    version: 1,
    createdByName: '',
    updatedByName: '',
    createdAt: '',
    updatedAt: '',
  };
  it('别名命中时只规范名称，保留识别原文、套餐标记与票面金额', () => {
    const original = { name: '饮用水 1.5L', ocrName: '饮用水 1.5l', rawText: '饮用水 1.5l x2', quantity: '2', unitPrice: '6.05', amount: '12.10' };
    const [draft] = applyDraftCatalog([Object.freeze(original)], [item]);
    expect(draft).toEqual({ ...original, name: '瓶装水 1.5L', catalogItemId: 'water', packageIncluded: true });
    expect(inputReceiptItems([draft!])[0]).toMatchObject({ unitPriceCents: 605, amountCents: 1210, rawText: original.rawText, ocrName: original.ocrName, packageIncluded: true });
  });
  it('规格冲突不保留旧目录关联，空白、超精度与超范围金额都留待核对', () => {
    const draft = applyDraftCatalog(
      [
        { name: '瓶装水 15L', quantity: '1', amount: '6.009', catalogItemId: 'water' },
        { name: '其他', quantity: '1', unitPrice: '9007199254740992', amount: '0.00' },
      ],
      [item],
    );
    const [conflict, other] = inputReceiptItems(draft);
    expect(conflict).toMatchObject({ name: '瓶装水 15L', ocrName: '瓶装水 15L', catalogItemId: '', unitPriceCents: null, amountCents: null, packageIncluded: false });
    expect(other).toMatchObject({ unitPriceCents: null, amountCents: 0 });
  });
});

describe('管家凭证提交前校验', () => {
  const input = { mode: 'confirm', kind: '结算单', status: '待核对', manager: false, reason: '', pendingCount: 0, summaryConfirmed: true, keepLegacyItems: false } as const;
  it('确认先核异常再核整单；旧凭证保留原明细时仍需整单确认', () => {
    const pending = { ...input, pendingCount: 2, summaryConfirmed: false };
    expect(receiptSubmission(pending)).toEqual({ error: expect.stringContaining('还有2项异常') });
    const legacy = { ...pending, previousStatus: '已确认', status: '已确认', keepLegacyItems: true } as const;
    expect(receiptSubmission(legacy)).toEqual({ error: expect.stringContaining('确认整单') });
    expect(receiptSubmission({ ...legacy, summaryConfirmed: true })).toEqual({ status: '已确认' });
    expect(receiptSubmission({ ...pending, mode: 'draft' })).toEqual({ status: '待核对' });
  });
  it('退款草稿只进入待复核，作废必须有经理权限和非空原因', () => {
    expect(receiptSubmission({ ...input, mode: 'draft', kind: '退款单' })).toEqual({ status: '待复核' });
    expect(receiptSubmission({ ...input, kind: '退款单' })).toEqual({ error: expect.stringContaining('只保存待复核') });
    const voided = { ...input, status: '已作废', reason: '重复' } as const;
    expect(receiptSubmission(voided)).toEqual({ error: expect.stringContaining('管理员') });
    expect(receiptSubmission({ ...voided, manager: true, reason: '  ' })).toEqual({ error: expect.stringContaining('填写原因') });
    expect(receiptSubmission({ ...voided, manager: true })).toEqual({ status: '已作废' });
  });
});
