// 桌台页「赠送选中的这道」怎么问（店主 2027-01-02 定 JD4）。拦的是：页面照退菜的小额、本人刚点的直接送，被服务端拒了才知道要经理；
// 授权框申请的是退不是送（小额申请不到、送不出去）。同时拦误伤：退菜照旧小额直接退，经理送菜不用再授权。
import { beforeEach, expect, vi } from 'vitest';
import { test } from './steps';
import type { LineVoidGrantRequest } from '../src/shared/grants';
import type { FlowCtx, ViewLine } from '../src/client/features/frontline/tableDeskFlows';

const post = vi.hoisted(() => vi.fn());
vi.mock('../src/client/lib/api', async (load) => ({ ...(await load<typeof import('../src/client/lib/api')>()), api: { post } }));
const { voidFlow } = await import('../src/client/features/frontline/tableDeskFlows');

/** 自己刚点的一份虾饺 ¥48（退菜能直接退的那一种） */
const line = {
  line: { id: 11, itemId: 1, name: '虾饺', quantity: 1, amount: 4800, status: 'active', postedById: 7, postedAt: new Date().toISOString() },
  p: undefined,
  sessionId: 5,
  tableName: 'A1',
  onTag: false,
  water: false,
  addons: [],
  waiting: [],
} as unknown as ViewLine;

const said: string[] = [];
const asked: string[] = [];
const authed: { request: LineVoidGrantRequest; lines: string[] }[] = [];
let manager = false;
let granted: string | null = 'G1';
const ctx = {
  can: (p: string) => p !== 'frontdesk.correct' || manager,
  staffId: 7,
  postName: '收银员',
  menu: { dishes: [], rules: { voidFreeCents: 5000 }, selfVoidMinutes: 15 },
  tables: [],
  blocked: () => false,
  kit: { askFor: async (a: { prompt: string; options: { value: string }[] }) => (asked.push(a.prompt), a.options[0]!.value) },
  askStrict: async () => '客户经理招待',
  askAuth: async (request: LineVoidGrantRequest, lines: string[]) => (authed.push({ request, lines }), granted),
  run: async (fn: () => Promise<unknown>) => fn(),
  say: (title: string, body?: string) => void said.push(`${title}｜${body ?? ''}`),
  no: (title: string, body?: string) => void said.push(`${title}｜${body ?? ''}`),
} as unknown as FlowCtx;

beforeEach(() => {
  for (const x of [said, asked, authed]) x.length = 0;
  post.mockReset().mockResolvedValue({});
  manager = false;
  granted = 'G1';
});
const sent = () => post.mock.calls.map((c) => c[1]);

test('送菜先请经理授权，退菜照旧', async ({ step }) => {
  await step('店员送自己刚点的 ¥48：先问经理授权（写明是送、不分金额），拿到了才发，授权写的是送', async () => {
    await voidFlow(ctx, line, true);
    expect(asked).toEqual(['送菜不分金额，都要值班经理及以上当场授权']);
    expect(authed).toEqual([
      { request: { purpose: 'line_void', scope: { lineId: 11, amount: 4800, name: '虾饺', reason: '客户经理招待', gift: true } }, lines: ['赠送「虾饺」× 1 · ¥48.00', '原因：客户经理招待'] },
    ]);
    expect(sent()).toEqual([{ reason: '客户经理招待', gift: true, grantId: 'G1' }]);
    expect(said.at(-1)).toContain('已赠送 虾饺 ×1');
    expect(said.at(-1)).toContain('经理当场授权');
  });
  await step('经理没授权（关掉授权框）：不发', async () => {
    post.mockClear();
    granted = null;
    await voidFlow(ctx, line, true);
    expect(sent()).toEqual([]);
  });
  await step('值班经理及以上：不问授权，直接送', async () => {
    authed.length = 0;
    manager = true;
    await voidFlow(ctx, line, true);
    expect(authed).toEqual([]);
    expect(sent()).toEqual([{ reason: '客户经理招待', gift: true }]);
    expect(said.at(-1)).toContain('你的岗位可以直接送');
  });
  await step('店员退同一道 ¥48：照旧直接退，不问授权', async () => {
    post.mockClear();
    manager = false;
    await voidFlow(ctx, line);
    expect(authed).toEqual([]);
    expect(sent()).toMatchObject([{ reason: '客户经理招待' }]);
    expect(sent()[0]).not.toHaveProperty('gift');
    expect(said.at(-1)).toContain('不超过 ¥50.00，直接退');
  });
});
