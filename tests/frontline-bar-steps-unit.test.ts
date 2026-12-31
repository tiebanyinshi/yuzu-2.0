// 试营业前排查（2026-12-31，第三遍走店 dining3-6、dining3-7、dining3-8、leisure3-1、relay3-1）：
// 推完一单手快多按的不算到下一单头上；没推上、没收到回话的几句话读得通；出品卡片写人在哪；房里点单写实际收多少；没有手牌的操作怎么称呼。
import { describe, expect, it } from 'vitest';
import { isVoidRequest, pendingName, tagsAnd } from '../src/client/features/frontdesk/pendingName';
import { barTickets, bringTo, cardMark, stepTexts, STEP_VERBS } from '../src/client/features/frontline/barDeskModel';
import { NEXT_GUARD_MS, pressedOver, type StepDone, type StepPress } from '../src/client/features/frontline/deskStepGuard';
import { cellSpot, rowWhere } from '../src/client/features/frontline/kitchenDeskModel';
import { freeText } from '../src/client/features/frontline/placedOrder';
import { roomOrderPaid } from '../src/client/features/frontline/roomDeskMerge';
import { offBill } from '../src/client/features/frontline/roomDeskOrders';
import type { DiningReceiptOrder } from '../src/shared/dining';
import type { KitchenItem } from '../src/shared/dining';
import { queuedItem } from './kitchen-fixtures';

let seq = 0;
const cup = (p: Partial<KitchenItem> & Pick<KitchenItem, 'orderNo'>): KitchenItem =>
  queuedItem({ id: ++seq, guest: '男宾', itemId: 1, name: '拿铁', stationId: 2, stationName: '水吧', createdAt: '2026-12-31T19:00:00+08:00', postedByName: '吧台员', outlet: 'water', ...p });

describe('推完一单手快多按的几下（dining3-6）', () => {
  const press = (p: Partial<StepPress>): StepPress => ({ press: '空格', picked: 'A001', cur: 'A002', is: 'done', at: 1_150, ...p });
  const done: StepDone = { press: '空格', key: 'A001', was: 'done', at: 1_000 };

  it('待取餐连按 4 下、每下隔 150 毫秒：只推第一单，自动换上来的 A002 不动', () => {
    // 屏上三单都是做好了的；照页面的做法跑一遍：推完一单它就不在这一栏了，选着的还是它，屏自动换到下一单
    const ready = ['A001', 'A002', 'A003'];
    const served: string[] = [];
    let last: StepDone | null = null;
    let picked: string | null = null;
    for (const at of [0, 150, 300, 450]) {
      const cur: string | null = picked && ready.includes(picked) ? picked : (ready[0] ?? null);
      if (pressedOver(last, { press: '空格', picked, cur, is: 'done', at }) || !cur) continue;
      picked = cur;
      served.push(cur);
      ready.splice(ready.indexOf(cur), 1);
      last = { press: '空格', key: cur, was: 'done', at };
    }
    expect(served).toEqual(['A001']);
  });
  it('过了时限、换一个键、自己用 ↑↓ 或点选换了单：马上能按', () => {
    expect(pressedOver(done, press({}))).toBe(true);
    expect(pressedOver(done, press({ at: 1_000 + NEXT_GUARD_MS - 1 }))).toBe(true);
    expect(pressedOver(done, press({ at: 1_000 + NEXT_GUARD_MS }))).toBe(false);
    expect(pressedOver(done, press({ press: 'F5' }))).toBe(false);
    expect(pressedOver(done, press({ picked: 'A002' }))).toBe(false);
    expect(pressedOver(done, press({ picked: 'A003', cur: 'A003' }))).toBe(false);
    expect(pressedOver(null, press({}))).toBe(false);
  });
  it('最后一单推完、这一栏空了：多按的不出提示', () => expect(pressedOver(done, press({ cur: null, is: '' }))).toBe(true));
  it('同一单的下一步（开始做 → 做好）照样能接着按；推上了、屏还没换过来的那一下不重发；没推上的能马上再按', () => {
    const started: StepDone = { press: '空格', key: 'A001', was: 'queued', at: 1_000 };
    expect(pressedOver(started, press({ cur: 'A001', is: 'cooking' }))).toBe(false);
    expect(pressedOver(started, press({ cur: 'A001', is: 'queued' }))).toBe(true);
    expect(pressedOver({ ...started, was: null }, press({ cur: 'A001', is: 'queued' }))).toBe(false);
    // 没收到回话、重取看板发现其实推上了（换到了下一单）：多按的照样不算
    expect(pressedOver({ ...started, was: null }, press({ cur: 'A002' }))).toBe(true);
  });
  it('时限在 0.8 到 1 秒之间', () => {
    expect(NEXT_GUARD_MS).toBeGreaterThanOrEqual(800);
    expect(NEXT_GUARD_MS).toBeLessThanOrEqual(1_000);
  });
  it('一张卡现在什么样：杯子到了下一步、先取了几份都认得出变了', () => {
    const k = cup({ orderNo: 'CD-1' });
    const mark = (x: KitchenItem) => cardMark(barTickets({ items: [x] }, 'water')[0]!);
    expect(mark(k)).toBe(mark({ ...k }));
    expect(mark(k)).not.toBe(mark({ ...k, status: 'cooking' }));
    expect(mark({ ...k, status: 'done' })).not.toBe(mark({ ...k, status: 'done', servedQty: 1 }));
  });
});

describe('没推上、没收到回话的几句话（dining3-7）', () => {
  const all = (action: keyof typeof STEP_VERBS, again: string) => {
    const t = stepTexts(action, 'A004', '杯', again);
    return [t.refused, t.unsure, t.found(2, 2), t.found(1, 2), t.found(0, 2)];
  };
  it('开始做、做好、取餐、撤回，每一种都读得通', () => {
    expect(all('start', '空格')).toEqual([
      'A004 没记上「开始做」',
      'A004：开始做了没有不确定',
      '刚重新取了一次，已经开始做了（不用再按）',
      '刚重新取了一次，1 杯已经开始做，还有 1 杯没有：再按一次空格',
      '刚重新取了一次，还没开始做：再按一次空格',
    ]);
    expect(all('done', 'F5')).toEqual([
      'A004 没记上「做好」',
      'A004：做好了没有不确定',
      '刚重新取了一次，已经做好了（不用再按）',
      '刚重新取了一次，1 杯已经做好，还有 1 杯没有：再按一次 F5',
      '刚重新取了一次，还没做好：再按一次 F5',
    ]);
    expect(all('serve', '空格')).toEqual([
      'A004 没记上「取餐」',
      'A004：取餐了没有不确定',
      '刚重新取了一次，已经取餐了（不用再按）',
      '刚重新取了一次，1 杯已经取餐，还有 1 杯没有：再按一次空格',
      '刚重新取了一次，还没取餐：再按一次空格',
    ]);
    expect(all('undo', 'F4')).toEqual([
      'A004 没记上「撤回」',
      'A004：撤回了没有不确定',
      '刚重新取了一次，已经撤回了（不用再按）',
      '刚重新取了一次，1 杯已经撤回，还有 1 杯没有：再按一次 F4',
      '刚重新取了一次，还没撤回：再按一次 F4',
    ]);
  });
});

describe('出品卡片写人在哪（dining3-8）', () => {
  const card = (p: Partial<KitchenItem>) => {
    const t = barTickets({ items: [cup({ orderNo: 'CD-9', tagCode: 'A8077', ...p })] }, 'water')[0]!;
    return [t.where, t.deliver, bringTo(t)];
  };
  it('在台位、床位上按手牌点的写「人在 R201」；有桌号、说了送到哪的照旧', () => {
    expect(card({ guestAt: 'R201' })).toEqual(['手牌 A8077', '人在 R201', ' R201（手牌 A8077）']);
    expect(card({ guestAt: null })).toEqual(['手牌 A8077', '', '手牌 A8077']);
    expect(card({})).toEqual(['手牌 A8077', '', '手牌 A8077']);
    expect(card({ deliverTo: 'A3', guestAt: 'R201' })).toEqual(['手牌 A8077', '送 A3 桌', 'A3 桌']);
    expect(card({ deliverRoom: '8201', guestAt: 'R201' })).toEqual(['房 8201', '', '房 8201']);
  });
  it('厨房的「给谁」、传菜口的一格也写', () => {
    const k = cup({ orderNo: 'CD-10', tagCode: 'A8077', guestAt: 'R201' });
    expect(rowWhere({ kind: 'item', k })).toBe('手牌 A8077 · 人在 R201');
    expect(rowWhere({ kind: 'item', k: { ...k, guestAt: null } })).toBe('手牌 A8077');
    expect(cellSpot({ items: [{ ...k, guestAt: null }, k] })).toBe('人在 R201');
    expect(cellSpot({ items: [{ ...k, guestAt: undefined }] })).toBe('');
  });
});

describe('房里点单写实际收多少（leisure3-1）', () => {
  it('水吧赠了一瓶：写收的那一瓶的钱、几杯是赠的；没赠的只写金额；果吧免费照旧', () => {
    expect(roomOrderPaid({ outlet: 'water', due: 1000, freeQty: 1 }, 'A8117', 2000)).toBe('¥10.00 挂在手牌 A8117，其中 1 杯是赠的');
    expect(roomOrderPaid({ outlet: 'water', due: 0, freeQty: 1 }, 'A8117', 1000)).toBe('免费（¥0.00） 挂在手牌 A8117，是赠的');
    expect(roomOrderPaid({ outlet: 'water', due: 2000, freeQty: 0 }, 'A8117', 2000)).toBe('¥20.00 挂在手牌 A8117');
    expect(roomOrderPaid({ outlet: 'fruit', due: 0, freeQty: 1 }, 'A8117', 3800)).toBe('免费（¥0.00） 挂在手牌 A8117');
  });

  it('点单页下完单、房里撤一样：有赠的、免费的写明实际记了多少（din5-2，试营业前排查 2026-12-31）', () => {
    const line = (outlet: string, quantity: number, unitPrice: number, amount: number, state = 'waiting') => ({ outlet, quantity, unitPrice, amount, state }) as DiningReceiptOrder['lines'][number];
    const say = (...lines: DiningReceiptOrder['lines']) => freeText({ lines });
    // 康美部从房间点两瓶水、赠一瓶：原来只写「已下单」，客人问价要报 ¥10
    expect(say(line('water', 1, 0, 0), line('water', 1, 1000, 1000))).toBe('记账 ¥10.00，赠的、免费的没算钱');
    // 老单一行两杯只赠一杯的也认得出来；整单都免的直说不收钱
    expect(say(line('water', 2, 1000, 1000))).toBe('记账 ¥10.00，赠的、免费的没算钱');
    expect(say(line('fruit', 1, 0, 0))).toBe('赠的、免费的，不收钱');
    // 都照价收的、餐厅 0 元的加料、没认出是哪一单的不写；退掉的不看
    expect(say(line('water', 1, 1000, 1000))).toBe('');
    expect(say(line('restaurant', 1, 4800, 4800), line('restaurant', 1, 0, 0))).toBe('');
    expect(say(line('water', 1, 0, 0, 'voided'), line('water', 1, 1000, 1000))).toBe('');
    expect(freeText(null)).toBe('');
    expect(offBill({ due: 1000 }, 'A8117')).toBe('¥10.00 从手牌 A8117 的账上减掉');
    expect(offBill({ due: 0 }, 'A8117')).toBe('这一样没收钱，手牌 A8117 的账不变');
  });
  it('没拿到这一单的（查回来只知道生效了）：写明是菜单价，不当成实收', () => {
    expect(roomOrderPaid(null, 'A8117', 2000)).toBe('菜单价 ¥20.00，挂在手牌 A8117（有免费的不收，实际收多少看账单）');
    expect(roomOrderPaid(null, 'A8117', 0)).toBe('免费（¥0.00） 挂在手牌 A8117');
  });
});

describe('结果待确认的一笔怎么称呼（relay3-1）', () => {
  it('有手牌的写手牌；没有手牌的（退款、反结账申请）写这一笔的摘要，不缺主语', () => {
    expect(`已查回：${pendingName({ tagCodes: ['A8061', 'A8062'], summary: '挂账 足疗' }, '挂账')}已生效`).toBe('已查回：A8061、A8062 的挂账已生效');
    expect(`已查回：${pendingName({ tagCodes: [], summary: '退款申请 · 结账单 CO-1' }, '收银申请')}已生效`).toBe('已查回：「退款申请 · 结账单 CO-1」已生效');
    expect(pendingName({ tagCodes: [], summary: '' }, '收银申请')).toBe('「收银申请」');
  });
  it('收银申请分得出是退款还是反结账：各自打开自己那一块（rel4-1）', () => {
    expect(isVoidRequest({ type: 'cashier_request', body: { kind: 'void', checkoutId: 1, reason: '收款方式记错' } })).toBe(true);
    expect(isVoidRequest({ type: 'cashier_request', body: { kind: 'refund', checkoutId: 1 } })).toBe(false);
    expect(isVoidRequest({ type: 'checkout_refund', body: { kind: 'void' } })).toBe(false); // 直接开退款单
    expect(isVoidRequest({ type: 'cashier_request', body: null })).toBe(false); // 老记录没有原请求
    expect(isVoidRequest(undefined)).toBe(false);
  });
  it('手牌和摘要连着写：没有手牌的前面不留空的「 · 」', () => {
    expect(tagsAnd(['A8061'], '挂账 足疗')).toBe('A8061 · 挂账 足疗');
    expect(tagsAnd([], '退款 · 结账单 CO-1')).toBe('退款 · 结账单 CO-1');
  });
});
