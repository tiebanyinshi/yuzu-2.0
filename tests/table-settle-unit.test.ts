// 桌台结账的两处提示（试营业前排查，2026-12-31；桌台页自己收、在柚子的结账面板里收都算）：
// ① 扫码支付没开通：原来照样排第 1 项、空着回车就进去，到面板里才发现扫不了；改成排最后写明原因，第 1 项是能收的，选了也只说明、留在这一问；
// ② 拼台里一拨结完、别的还在吃：原来写「收拾好按 F9 清台」，按了被拒；改成写清还有几拨没结。秒级，不连数据库。
import { beforeEach, expect, vi } from 'vitest';
import { test } from './steps';
import type { CheckoutDetail } from '../src/shared/checkout';
import type { PayTerminalStatus } from '../src/shared/integrations';
import type { FlowCtx } from '../src/client/features/frontline/tableDeskFlows';
import type { Tile } from '../src/client/features/frontline/tableDeskModel';
import { afterSettled } from '../src/client/features/frontline/tableDeskBills';
import { payMethodsOf } from '../src/client/features/frontline/cashierDeskModel';

const get = vi.hoisted(() => vi.fn());
vi.mock('../src/client/lib/api', async (load) => ({ ...(await load<typeof import('../src/client/lib/api')>()), api: { get } }));
vi.mock('../src/client/lib/deskPresence', () => ({ claimDesk: () => () => {} }));
const { checkoutFlow, panelPaid, scanStateOf, settleOptions } = await import('../src/client/features/frontline/tableDeskPay');
type ScanState = import('../src/client/features/frontline/tableDeskPay').ScanState;

const session = (id: number, amount: number, guestLabel = '') => ({ id, sessionNo: `KT${id}`, guests: 2, guestLabel, memberName: null, amount, lineCount: 1, pendingDishes: 0, mergedInto: null });
const tile = (id: number, name: string, sid: number, shared: { id: number; guestLabel: string; amount: number }[] = []): Tile =>
  ({ id, name, area: '休闲水吧区', state: 'available', session: session(sid, 8800, '李总'), shared: shared.map((x) => ({ ...x, sessionNo: `KT${x.id}`, guests: 2 })) }) as unknown as Tile;
const a05 = tile(5, 'A05', 50, [
  { id: 51, guestLabel: '靠窗两位', amount: 5000 },
  { id: 52, guestLabel: '', amount: 0 },
]);
const b01 = tile(6, 'B01', 60);

const asked: { prompt: string; options: { label: string; sub?: string; value: string }[] }[] = [];
const said: string[] = [];
const nope: string[] = [];
const panels: number[] = [];
const paid: string[][] = [];
let answers: (string | null)[] = [];
let scan: ScanState = 'on';
const ctx = (tables: Tile[]) =>
  ({
    can: (p: string) => p === 'frontdesk.checkout',
    shift: { required: false, ready: true, checkMessage: null },
    blocked: () => false,
    parked: [],
    tables,
    menu: { rules: { clearAfterCheckout: true } },
    scan: () => scan,
    kit: { askFor: async (a: { prompt: string; options?: { label: string; value: string }[] }) => (asked.push({ prompt: a.prompt, options: a.options ?? [] }), answers.shift() ?? null) },
    openPanel: (sid: number) => void panels.push(sid),
    submitCheckout: async () => ({ checkoutNo: 'C9', totalAmount: 8800 }),
    paid: (_d: unknown, names: string[]) => void paid.push(names),
    say: (title: string, body?: string) => void said.push(`${title}｜${body ?? ''}`),
    no: (title: string, body?: string) => void nope.push(`${title}｜${body ?? ''}`),
  }) as unknown as FlowCtx;
const preview = (sid: number, tableName: string) => ({
  sessions: [{ sessionId: sid, tableName, amount: 8800, charge: { serviceFee: 0, serviceFeeBp: 0, roomFee: 0, roomTypeName: null, minSpend: 0, minSpendShortfall: 0 } }],
  totalAmount: 8800,
  minSpendShortfall: 0,
  members: [],
  dishes: [],
  storeCoupons: [],
});

beforeEach(() => {
  for (const x of [asked, said, nope, panels, paid]) x.length = 0;
  answers = [];
  scan = 'on';
  get.mockResolvedValue(preview(60, 'B01'));
});

test('扫码支付没开通：排最后、写明原因，默认落在能收的那一种', async ({ step }) => {
  await step('通道状态和收银台一个口径', () => {
    const on = { enabled: true, mode: 'mock', usable: true } as unknown as PayTerminalStatus;
    expect(scanStateOf({ data: on, isLoading: false, isError: false })).toBe('on');
    expect(scanStateOf({ data: { ...on, enabled: false }, isLoading: false, isError: false })).toBe('off');
    expect(scanStateOf({ data: undefined, isLoading: true, isError: false })).toBe('loading');
    expect(scanStateOf({ data: undefined, isLoading: false, isError: true })).toBe('error');
  });
  await step('开着的不变：第 1 项扫码支付，进柚子的结账面板', async () => {
    expect(settleOptions(8800, [], 0, 'on').map((o) => o.label)).toEqual(['扫码支付', '人民币现金', 'POS机', '用券', '组合收款 / 优惠 / 免单']);
    answers = ['scan'];
    await checkoutFlow(ctx([b01]), b01);
    expect(panels).toEqual([60]);
    expect(nope).toEqual([]);
  });
  await step('没开、还在查、没查到：第 1 项是人民币现金，扫码支付排最后写原因（和收银台同一句）', () => {
    for (const s of ['off', 'loading', 'error'] as const) {
      const list = settleOptions(8800, [], 0, s);
      expect(list[0]!.value).toBe('cash');
      expect(list.at(-1)).toEqual({ label: '扫码支付（现在不能用）', sub: payMethodsOf(s).scanOff, value: 'scan' });
      expect(list.find((o) => o.value === 'panel')!.sub).toContain('微信、支付宝到账后也在这里登记');
    }
  });
  await step('没开还是选了它：只说明原因、留在这一问，不打开面板；接着选现金照收', async () => {
    panels.length = 0;
    asked.length = 0;
    scan = 'off';
    answers = ['scan', 'cash'];
    await checkoutFlow(ctx([b01]), b01);
    expect(panels).toEqual([]);
    expect(nope).toEqual([`「扫码支付」现在不能用，换一种收｜${payMethodsOf('off').scanOff}`]);
    expect(asked).toHaveLength(2);
    expect(said.at(-1)).toContain('B01 已结账 ¥88.00（人民币现金）');
  });
});

test('拼台一拨结完、别的还没结：写清还有几拨，不叫他按 F9', async ({ step }) => {
  await step('结了主单：写还有哪两拨、都结完再清台', () => {
    const text = afterSettled([a05, b01], [50], true);
    expect(text).toBe('A05 拼台还有 2 拨没结（靠窗两位 ¥50.00、KT52 ¥0.00）：都结完、收拾好再按 F9 清台。');
    expect(afterSettled([a05], [51, 52], true)).toContain('A05 拼台还有 1 拨没结（李总 ¥88.00）');
  });
  await step('都结完了、不是拼台的：照旧写转待清台；店里关了「先待清台」的写空出来', () => {
    expect(afterSettled([a05], [50, 51, 52], true)).toBe('桌子转「待清台」，收拾好按 F9 清台。');
    expect(afterSettled([b01], [60], undefined)).toBe('桌子转「待清台」，收拾好按 F9 清台。');
    expect(afterSettled([b01], [60], false)).toBe('桌台空出来了。');
    expect(afterSettled([a05], [50], false)).toContain('都结完，桌台才空出来');
  });
  await step('合并结账：结完的那桌写待清台，拼台没结完的那桌另写；挂账的单不占桌，不写', () => {
    expect(afterSettled([a05, b01], [50, 60], true)).toBe('B01 转「待清台」，收拾好按 F9 清台。A05 拼台还有 2 拨没结（靠窗两位 ¥50.00、KT52 ¥0.00）：都结完、收拾好再按 F9 清台。');
    expect(afterSettled([a05, b01], [99], true)).toBe('');
  });
  await step('桌台页自己收的、在柚子的结账面板里收的，两处都这样写；面板里结拼台的另一张也认得是哪桌', async () => {
    get.mockResolvedValue(preview(50, 'A05'));
    answers = ['cash'];
    await checkoutFlow(ctx([a05]), a05);
    expect(said.at(-1)).toContain('A05 拼台还有 2 拨没结');
    expect(said.at(-1)).not.toContain('桌子转');
    panelPaid(ctx([a05]), { checkoutNo: 'C10', totalAmount: 5000, bills: [{ tableSessionId: 51, tableName: 'A05' }] } as unknown as CheckoutDetail);
    expect(said.at(-1)).toContain('A05 已结账 ¥50.00（柚子的结账面板）｜单号 C10。A05 拼台还有 2 拨没结（李总 ¥88.00、KT52 ¥0.00）');
    expect(paid.at(-1)).toEqual(['A05']);
  });
});
