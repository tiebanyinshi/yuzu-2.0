// 团队接待的本机待确认记录（src/client/features/frontdesk/groupOps.ts，Codex 安全审查 a03730e）：
// 本机存储谁都能改，共用的前台电脑上有人伪造一条记录、写上别人的员工编号，那人点「原样重提」就会用他的登录发出去。
// 只认新建预订、导入、签字三种请求的封闭格式；别的不列、不发，列表上的说明按请求内容生成。
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ post: vi.fn(), put: vi.fn() }));
vi.mock('../src/client/lib/api', () => {
  class ApiError extends Error {
    constructor(
      public status: number,
      public code = '',
    ) {
      super('rejected');
    }
  }
  class UncertainError extends Error {}
  return { api: { post: mocks.post, put: mocks.put }, ApiError, UncertainError, isRejected: (e: unknown) => e instanceof ApiError && e.status < 500 };
});
import { UncertainError } from '../src/client/lib/api';
import { createLocalOps } from '../src/client/lib/localOps';
import { groupOpLabel } from '../src/client/features/frontdesk/groupOps';

let storage = new Map<string, string>();
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  });
  vi.stubGlobal('window', new EventTarget());
  vi.clearAllMocks();
});

const KEY = '0b6f6a52-6a3e-4f43-9d5c-2a8f1d7e9c10';
const create = {
  key: KEY,
  method: 'POST' as const,
  url: '/api/group-bookings',
  body: {
    clientKey: KEY,
    source: 'walkin',
    businessDate: '2026-12-04',
    teamName: '柚子科技',
    leaderName: '王总',
    leaderPhone: '',
    expectedCount: 5,
    packageId: null,
    payMode: 'all_master',
    specialRequirements: '',
  },
};

describe('groupOpLabel：只认三种团队接待请求', () => {
  it('新建、导入、签字：说明按内容生成', () => {
    expect(groupOpLabel(create)).toBe('现场新建团队「柚子科技」（2026-12-04，5 人）');
    const rows = [{ businessDate: '2026-12-05', teamName: '甲团', leaderName: '甲', leaderPhone: '', expectedCount: 3, packageCode: '', specialRequirements: '' }];
    expect(groupOpLabel({ key: KEY, method: 'POST', url: '/api/group-bookings/import', body: { clientKey: KEY, rows } })).toBe('导入 1 张团队预订（甲团）');
    const sign = { key: KEY, method: 'POST' as const, url: '/api/group-bookings/12/signatures', body: { clientKey: KEY, signerName: '王总', path: 'M1 1 L2 2', width: 600, height: 200 } };
    expect(groupOpLabel(sign)).toBe('负责人「王总」签字（团队预订 #12）');
  });
  it('伪造的：别的地址、PUT、多出字段、编号对不上、编号不是 UUID，都不认', () => {
    expect(groupOpLabel({ ...create, url: '/api/admin/permissions' })).toBeNull();
    expect(groupOpLabel({ ...create, method: 'PUT' })).toBeNull();
    expect(groupOpLabel({ ...create, url: '/api/group-bookings/../admin/permissions' })).toBeNull();
    expect(groupOpLabel({ ...create, url: '/api/group-bookings/1/signatures?x=1' })).toBeNull();
    expect(groupOpLabel({ ...create, body: { ...create.body, role: 'owner' } })).toBeNull();
    expect(groupOpLabel({ ...create, body: { ...create.body, clientKey: '1c0b3a3e-2d4f-4a8b-9c6d-7e8f9a0b1c2d' } })).toBeNull();
    expect(groupOpLabel({ ...create, key: 'x', body: { ...create.body, clientKey: 'x' } })).toBeNull();
    expect(groupOpLabel({ ...create, body: [] })).toBeNull();
    expect(groupOpLabel({ key: KEY, method: 'POST', url: '/api/group-bookings/import', body: { clientKey: KEY, rows: [{ teamName: 'x', staffId: 1 }] } })).toBeNull();
  });
});

describe('createLocalOps 的 accept', () => {
  const ops = createLocalOps('yuzu.test.groupOps', { accept: (op) => groupOpLabel(op) !== null });
  it('本机存着伪造的记录：不列；拿它重提不发', async () => {
    const forged = { ...create, key: KEY, url: '/api/admin/permissions', body: { clientKey: KEY, permissions: ['staff.manage'] }, summary: '新建团队', staffId: 1, createdAt: '2026-12-04T00:00:00Z' };
    storage.set('yuzu.test.groupOps', JSON.stringify([forged]));
    // 列表（useOps）用同一个 accept 过滤；这里核对拿它发会被拒绝、不发请求、记录不动
    await expect(ops.send(forged)).rejects.toThrow('不是本页的操作');
    expect(mocks.post).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
    expect(JSON.parse(storage.get('yuzu.test.groupOps')!)).toHaveLength(1);
  });
  it('认得的：照旧先存本机再发，没收到结果留着，原样重提成功就删', async () => {
    mocks.post.mockRejectedValueOnce(new UncertainError('timeout'));
    await expect(ops.send({ ...create, summary: 's', staffId: 1 })).rejects.toBeInstanceOf(UncertainError);
    expect(JSON.parse(storage.get('yuzu.test.groupOps')!).map((x: { key: string }) => x.key)).toEqual([KEY]);
    mocks.post.mockResolvedValueOnce({ id: 1 });
    await expect(ops.send({ ...create, summary: 's', staffId: 1 })).resolves.toEqual({ id: 1 });
    expect(storage.has('yuzu.test.groupOps')).toBe(false);
  });
});
