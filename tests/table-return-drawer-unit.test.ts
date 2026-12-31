// 桌台「返台补低消」退现金从哪个钱箱出（试营业前排查，2026-12-31；与反结账同一规矩，店主 2026-10-30 方案 A）：
// 原来页面不问，一律记到经理自己的班次，经理没开班就办不了。拦的是：几个钱箱当班时不问、问了没带上、没有钱箱还照样提交。
import { beforeEach, expect, vi } from 'vitest';
import { test } from './steps';
import type { ReturnableSession } from '../src/shared/dining-v8224';
import type { FlowCtx } from '../src/client/features/frontline/tableDeskFlows';
import type { Tile } from '../src/client/features/frontline/tableDeskModel';

const get = vi.hoisted(() => vi.fn());
vi.mock('../src/client/lib/api', async (load) => ({ ...(await load<typeof import('../src/client/lib/api')>()), api: { get } }));
const { returnFlow } = await import('../src/client/features/frontline/tableDeskPay');

type Drawers = NonNullable<ReturnableSession['drawers']>;
const drawer = (id: number, who: string, o: Partial<Drawers['shifts'][number]> = {}): Drawers['shifts'][number] => ({
  id,
  shiftNo: `S${id}`,
  staffName: who,
  drawerName: null,
  startedAt: '2026-12-31T10:00:00Z',
  original: false,
  mine: false,
  ...o,
});
const returnable = (cash: number, drawers: Drawers | null): { session: ReturnableSession } => ({
  session: { sessionId: 7, sessionNo: 'T1', checkoutNo: 'C1', checkedOutAt: '2026-12-31T10:00:00Z', topUp: 6200, cash, drawers },
});

const sent: unknown[][] = [];
const said: string[] = [];
const asked: { prompt: string; labels: string[] }[] = [];
let answers: (string | null)[] = [];
const ctx = {
  can: () => true,
  postName: '值班经理',
  blocked: () => false,
  parked: [],
  kit: { askFor: async (a: { prompt: string; options?: { label: string }[] }) => (asked.push({ prompt: a.prompt, labels: (a.options ?? []).map((o) => o.label) }), answers.shift() ?? null) },
  askStrict: async (a: { prompt: string }) => (asked.push({ prompt: a.prompt, labels: [] }), '客人还要点'),
  say: (title: string, body?: string) => void said.push(`${title}｜${body ?? ''}`),
  no: (title: string, body?: string) => void said.push(`${title}｜${body ?? ''}`),
  submitReturn: async (...a: unknown[]) => (sent.push(a), { id: 7, tableId: 1 }),
  pickBill: () => undefined,
} as unknown as FlowCtx;
const tile = { id: 1, name: '包A', state: 'dirty', session: null } as unknown as Tile;

beforeEach(() => {
  for (const x of [sent, said, asked]) x.length = 0;
  answers = [];
});

test('返台退现金从哪个钱箱出', async ({ step }) => {
  await step('几个钱箱当班：先列原单收款的那一个，选了哪个就带上哪个，结果里写明', async () => {
    get.mockResolvedValue(returnable(10000, { shifts: [drawer(1, '小王', { mine: true }), drawer(2, '小李', { original: true })], suggested: 2 }));
    answers = ['2'];
    await returnFlow(ctx, tile);
    expect(asked[0]!.labels).toEqual(['小李的钱箱', '小王的钱箱']);
    expect(asked[1]!.prompt).toContain('现金 ¥100.00 从小李的钱箱退');
    expect(sent).toEqual([[7, '包A', '客人还要点', 2]]);
    expect(said.at(-1)).toContain('现金 ¥100.00 从小李的钱箱退');
  });
  await step('按 Esc 不选：不提交', async () => {
    sent.length = 0;
    answers = [null];
    await returnFlow(ctx, tile);
    expect(sent).toEqual([]);
  });
  await step('只有一个当班的、或者就是自己收的那一班：不问钱箱，照样带上', async () => {
    asked.length = 0;
    get.mockResolvedValue(returnable(10000, { shifts: [drawer(3, '小李')], suggested: 3 }));
    await returnFlow(ctx, tile);
    get.mockResolvedValue(returnable(10000, { shifts: [drawer(4, '小王', { mine: true, original: true }), drawer(5, '小李')], suggested: 4 }));
    await returnFlow(ctx, tile);
    expect(sent.map((a) => a[3])).toEqual([3, 4]);
    expect(asked).toHaveLength(2);
  });
  await step('没有当班的钱箱：说先开班，不提交；没收现金的不问也不带', async () => {
    sent.length = 0;
    get.mockResolvedValue(returnable(10000, { shifts: [], suggested: null }));
    await returnFlow(ctx, tile);
    expect(said.at(-1)).toContain('先开班');
    expect(sent).toEqual([]);
    get.mockResolvedValue(returnable(0, null));
    await returnFlow(ctx, tile);
    expect(sent).toEqual([[7, '包A', '客人还要点', undefined]]);
  });
});
