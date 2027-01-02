// 点单页：这一单送到哪张桌、餐厅的菜要不要先选桌、厨房收不到纸单的提醒（试营业前排查，2026-12-31）的纯逻辑：
//   · 平板刷手牌开的台：选了那张手牌就认得他坐哪桌（原来桌台页叫去点单页、点单页又叫去桌台页，两边互相推）；
//   · 没开台的手牌点餐厅的菜要先选桌（SM17）；餐厅的酒水谁点都不用（店主 2027-01-02 MX14）；送客房、房间点单、只点酒水的岗位（issue #1230）不用；
//   · 厨房屏停用、档口没绑打印机：点单页、厨房出品的注意项写出来，桌台页那一道写「厨房没收到纸单」。
import { expect, vi } from 'vitest';
import { test } from './steps';
import type { DiningGuest, PendingDish, TablesBoard } from '../src/shared/dining';
import type { BillLine } from '../src/shared/frontdesk';
import { kitchenAttentionItems, noPaperText, type KitchenNoPaper } from '../src/shared/kitchen-print';
import { noPaperDishes } from '../src/client/features/dining/NoPaperNotice';
import { parseSaved, savedFor, urlMatches, type CartLine, type SavedCart, type Target } from '../src/client/features/frontline/orderDeskCart';
import { askSeat, isTableDish, lacksSeat, openTableHref, seatOf, tableNamed, whoText } from '../src/client/features/frontline/orderDeskSeat';
import { carriedTag, jumpTarget } from '../src/client/features/frontline/tableDeskBills';
import { lineState, type Tile } from '../src/client/features/frontline/tableDeskModel';

const A05 = { sessionId: 7, name: 'A05', area: '散桌' };
const guest = (g: Partial<DiningGuest> = {}, room?: { key: string; code: string }): Target =>
  ({ kind: 'guest', g: { visitId: 1, tagCode: 'A8061', zone: 'male', guest: '散客', checkedInAt: '', pending: [], roomNo: null, table: null, ...g }, ...(room ? { room } : {}) }) as unknown as Target;
const rules = { tablesOn: true, drinksOnly: false, toRoom: false };

test('这一单送到哪张桌', async ({ step }) => {
  await step('手牌名下有平板开着的台：送到那张桌，不用再选；「点给谁」写上桌号', () => {
    const t = guest({ table: A05 });
    expect(seatOf(t, rules)).toEqual(A05);
    expect(lacksSeat(t, rules)).toBe(false);
    expect(whoText(t, A05)).toBe('手牌 A8061 · 桌 A05');
    expect(whoText(t, null)).toBe('手牌 A8061');
  });
  await step('没开台的手牌点餐厅的菜要先选桌；餐厅的酒水、水吧、果吧的不用', () => {
    expect(seatOf(guest(), rules)).toBeNull();
    expect(lacksSeat(guest(), rules)).toBe(true);
    expect(isTableDish({ outlet: 'restaurant', group: '热菜' })).toBe(true);
    expect(isTableDish({ outlet: 'restaurant' })).toBe(true); // 临时项目没有小分类，算菜
    expect(isTableDish({ outlet: 'restaurant', group: '酒水' })).toBe(false);
    expect(isTableDish({ outlet: 'restaurant', group: '酒水套餐' })).toBe(true);
    expect(isTableDish({ outlet: 'water' })).toBe(false);
    expect(isTableDish(null)).toBe(false);
  });
  await step('点给桌、送到客房、房间点单、只点酒水的岗位、桌台没开：都不用选桌', () => {
    const table: Target = { kind: 'table', sessionId: 9, name: 'A01', guests: 2, label: '' };
    expect(lacksSeat(null, rules)).toBe(false);
    expect(lacksSeat(table, rules)).toBe(false);
    expect(whoText(table, null)).toBe('桌 A01');
    expect(lacksSeat(guest({ roomNo: '301' }), { ...rules, toRoom: true })).toBe(false);
    expect(lacksSeat(guest({ roomNo: '301' }), rules)).toBe(true);
    expect(lacksSeat(guest({}, { key: 'r12', code: 'H605' }), rules)).toBe(false);
    expect(whoText(guest({}, { key: 'r12', code: 'H605' }), null)).toBe('房 H605（手牌 A8061）');
    expect(lacksSeat(guest(), { ...rules, drinksOnly: true })).toBe(false);
    expect(lacksSeat(guest(), { ...rules, tablesOn: false })).toBe(false);
  });
  await step('敲桌号：大小写、少写 0 都认；对得上两张的不猜；没有的为空', () => {
    const tables = ['A05', 'A10', 'V1', 'B01', 'B1'].map((name) => ({ name })) as unknown as TablesBoard['tables'];
    expect(tableNamed('a5', tables)?.name).toBe('A05');
    expect(tableNamed(' v1 ', tables)?.name).toBe('V1');
    expect(tableNamed('A1', tables)).toBeNull();
    expect(tableNamed('b1', tables)?.name).toBe('B1');
    expect(tableNamed('B001', tables)).toBeNull();
  });
});

test('「客人坐哪桌」敲的桌还空着、去桌台页开台：桌号、手牌、菜都带着（试营业前排查，2026-12-31：原来只跳过去，三样都要重敲）', async ({ step }) => {
  const a05 = { id: 5, name: 'A05', state: 'available', session: null } as unknown as TablesBoard['tables'][number];
  const target = { kind: 'guest', g: { visitId: 7, tagCode: 'A8069', via: 'tag', roomNo: null, deliverRoom: null } } as unknown as Extract<Target, { kind: 'guest' }>;
  const toDesk = async (hasCart: boolean, line?: CartLine | null) => {
    const subs: (string | undefined)[] = [];
    const answers = ['a5', 'desk'];
    const kit = {
      askFor: async (a: { options?: { value: string; sub?: string }[] }) => {
        subs.push(a.options?.find((o) => o.value === 'desk')?.sub);
        return answers.shift() ?? null;
      },
    } as unknown as Parameters<typeof askSeat>[0]['kit'];
    return { to: await askSeat({ kit, toast: () => undefined, tables: async () => [a05], target, dish: '沙姜炒鸡', line, hasCart, staffId: 1 }), sub: subs[1] };
  };
  await step('选「去桌台页」：地址带着这张桌、这张手牌，选项上写会带什么过去', async () => {
    const r = await toDesk(true);
    expect(r.to).toEqual({ href: openTableHref(5, 'A8069') });
    expect(r.sub).toBe('选中桌 A05、带上手牌 A8069；这一单先留着，开好台从那一桌点「加菜」回来接着点');
    expect((await toDesk(false)).sub).toBe('选中桌 A05、带上手牌 A8069');
  });
  await step('问的那一道也留着（2027-01-01：原来开好台回来就缺它，第一道就问的整单是空的）；要选做法、称重时价的留不下，写明回来再点', async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('window', { sessionStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) } });
    try {
      const line: CartLine = { key: 'k1', dishId: 31, quantity: 2, note: '' };
      const saved = () => (JSON.parse(mem.get('yuzu.frontline.order.cart') ?? 'null') as SavedCart | null)!;
      expect((await toDesk(false, line)).sub).toBe('选中桌 A05、带上手牌 A8069；「沙姜炒鸡」先留着，开好台从那一桌点「加菜」回来接着点');
      expect(saved()).toMatchObject({ staffId: 1, toTable: 'A05', target: { kind: 'guest', visitId: 7 }, lines: [line] });
      // 单里已经有一杯饮品：接在后面，备注也留着
      const drink: CartLine = { key: 'k0', dishId: 9, quantity: 1, note: '少冰' };
      mem.set('yuzu.frontline.order.cart', JSON.stringify({ ...saved(), at: Date.now(), lines: [drink], orderNote: '快一点', toTable: undefined }));
      expect((await toDesk(true, line)).sub).toBe('选中桌 A05、带上手牌 A8069；「沙姜炒鸡」和这一单都先留着，开好台从那一桌点「加菜」回来接着点');
      expect(saved()).toMatchObject({ toTable: 'A05', orderNote: '快一点', lines: [drink, line] });
      // 回来放进那张桌：读得出、点给那张桌
      const back = savedFor(parseSaved(mem.get('yuzu.frontline.order.cart')!, 1, Date.now())!, new URLSearchParams('table=70'), () => ({ sessionId: 70, name: 'A05' }));
      expect(back).toMatchObject({ target: { kind: 'table', sessionId: 70 }, lines: [drink, line] });
      // 要选做法的
      mem.clear();
      expect((await toDesk(false, null)).sub).toBe('选中桌 A05、带上手牌 A8069；开好台从那一桌点「加菜」回来，「沙姜炒鸡」再点一次');
      expect(mem.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  await step('桌台页认得出：选中 A05，问主牌时先填 A8069；没带手牌、桌台没有了的不填', () => {
    const at = (href: string) => new URL(href, 'http://yuzu.test');
    const url = at(openTableHref(5, 'A8069'));
    expect(url.pathname).toBe('/crm/dining/tables');
    const tables = [a05 as unknown as Tile];
    expect(jumpTarget(url.searchParams, tables, [])).toEqual({ tableId: 5, bill: null });
    expect(carriedTag(url.searchParams, jumpTarget(url.searchParams, tables, []))).toEqual({ tableId: 5, tag: 'A8069' });
    expect(carriedTag(new URLSearchParams('pick=5'), { tableId: 5, bill: null })).toBeNull();
    expect(carriedTag(url.searchParams, jumpTarget(url.searchParams, [], []))).toBeNull();
  });
  await step('开好台从那一桌点「加菜」回来：原来那一单改点给这张桌；从别的桌进来的不放', () => {
    const kept = { staffId: 1, at: 0, target: { kind: 'guest', visitId: 1, tag: 'A8069', room: null, label: '手牌 A8069' }, lines: [], orderNote: '', toRoom: true, toTable: 'A05' } as SavedCart;
    const open = (sid: number) => (sid === 70 ? { sessionId: 70, name: 'A05' } : sid === 80 ? { sessionId: 80, name: 'B01' } : null);
    const back = savedFor(kept, new URLSearchParams('table=70'), open);
    expect(back).toMatchObject({ toRoom: false, target: { kind: 'table', sessionId: 70, label: '桌 A05' } });
    expect(urlMatches(back, new URLSearchParams('table=70'))).toBe(true);
    for (const q of ['table=80', 'table=99', '']) expect(savedFor(kept, new URLSearchParams(q), open)).toBe(kept);
    expect(savedFor({ ...kept, toTable: undefined }, new URLSearchParams('table=70'), open).target.kind).toBe('guest');
  });
});

test('厨房收不到纸单写在哪', async ({ step }) => {
  const info: KitchenNoPaper = { local: false, stations: [{ id: 3, name: '热菜档' }] };
  const dish = (name: string, outlet: 'restaurant' | 'water', stationId: number, stationName: string) => ({ dish: { name, outlet, stationId, stationName } });
  await step('这一单里只点出收不到的那几道；水吧的照吧台屏做，不算', () => {
    const lines = [dish('沙姜炒鸡', 'restaurant', 3, '热菜档'), dish('牛肉面', 'restaurant', 4, '面点档'), dish('柠檬水', 'water', 3, '热菜档'), { dish: null }];
    expect(noPaperDishes(info, lines)).toBe('沙姜炒鸡（热菜档）');
    expect(noPaperDishes(null, lines)).toBeNull();
    expect(noPaperDishes(info, lines.slice(1))).toBeNull();
  });
  await step('写清楚怎么改：没绑打印机的去绑、本机打印的改成网口打印；注意项各一条，不和「本机打印」重复', () => {
    expect(noPaperText(info)).toMatchObject({ title: '厨房收不到纸单：热菜档', body: expect.stringContaining('没绑出单打印机') });
    expect(noPaperText({ ...info, local: true }).body).toContain('改成网口打印');
    const alerts = { localMode: false, printers: [], tickets: [], targets: [] };
    expect(kitchenAttentionItems({ ...alerts, noPaper: info }).map((x) => [x.key, x.kind, x.stations])).toEqual([['no_paper', 'no_printer', ['热菜档']]]);
    expect(kitchenAttentionItems({ ...alerts, localMode: true, noPaper: { ...info, local: true } }).map((x) => [x.key, x.kind])).toEqual([['no_paper', 'local_mode']]);
    expect(kitchenAttentionItems({ ...alerts, noPaper: null })).toEqual([]);
  });
  await step('桌台页那一道：系统记了「已出餐」、其实没有纸单的，写「厨房没收到纸单」；上过几份的照旧', () => {
    const line = { id: 1, status: 'active', amount: 8800 } as unknown as BillLine;
    const p = { status: 'done', quantity: 2, servedQty: 0, createdAt: new Date(0).toISOString(), paper: true, noTicket: true } as unknown as PendingDish;
    expect(lineState(line, p, false, 0, 15)).toEqual({ text: '厨房没收到纸单', tone: 'late' });
    expect(lineState(line, { ...p, noTicket: undefined }, false, 0, 15)).toEqual({ text: '已出餐，待上', tone: 'done' });
    expect(lineState(line, { ...p, servedQty: 1 }, false, 0, 15).text).toBe('已上 1/2');
  });
});
