/**
 * 前端线第三波 · 桌台新版 F8「更多」：按这桌（这张单）现在的样子列能做的，最多 9 项（数字键 1–9）。
 * 8.3.25 照旧版补了（docs/FRONTLINE_TABLES.md 第 7 节）：合并结账、这道菜的标记（等叫 / 加急 / 打包、整单等叫）、返台补低消、
 * 看小票（点菜单）、换到同桌另一张单（拼台）、待清台的桌的结账单（补打、反结账）；没选桌时列挂账中的单、结账记录。
 */
import { DINING_OUTLET_LABELS, type PendingDish } from '@shared/dining';
import { voidBlockedText } from '@shared/frontdesk-v8117';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { formatDateTime, formatTime } from '../../lib/utils';
import { askPart } from './orderDeskRoomSet';
import { markOptions, sameTableBills } from './tableDeskBills';
import { cancelFlow, canOrder, fixFlow, histFlow, ORDER_PERM, shareFlow, voidFlow, type FlowCtx, type ViewLine } from './tableDeskFlows';
import { mainTagOf, noCheckoutHint, type Tile } from './tableDeskModel';
import { checkoutFlow, mergeCheckoutFlow, parkFlow, returnFlow, roomCloseFlow, roomReopenFlow } from './tableDeskPay';

type Opt = { label: string; sub?: string; value: string; run: () => unknown };

const REOPEN_SUB = '客人还要加菜：回到用餐中（包房还没开给下一拨客人时；原因必填）';

async function choose(c: FlowCtx, title: string, prompt: string, opts: Opt[]) {
  const v = await c.kit.askFor({ title, prompt, options: opts.slice(0, 9).map(({ label, sub, value }) => ({ label, sub, value })) });
  const o = opts.find((x) => x.value === v);
  if (o) await o.run();
}
const builder = () => {
  const opts: Opt[] = [];
  const add = (label: string, sub: string, run: () => unknown) => opts.push({ label, sub, value: String(opts.length), run });
  return { opts, add };
};

/** 这道菜的标记：等叫 / 起菜、加急、打包，整单等叫（照旧版明细每一行的按钮，POST /api/dining/items/flags，只是标记、不动金额） */
async function marksFlow(c: FlowCtx, t: Tile, x: ViewLine | undefined, pending: readonly PendingDish[]) {
  const p = x?.line.status === 'active' ? x.p : undefined;
  const opts = markOptions(p, pending, x?.waiting);
  if (!opts.length) return c.no('没有能改的标记', '已经出餐、上了的菜不能改');
  const v = await c.kit.askFor({
    title: `${p && x ? `${x.line.name} ×${x.line.quantity}` : t.name} · 标记`,
    prompt: '只是标记，不动金额；厨房屏上跟着变',
    options: opts.map((o, i) => ({ label: o.label, sub: o.sub, value: String(i) })),
  });
  const o = v === null ? undefined : opts[Number(v)];
  if (!o) return;
  if (o.parts && p) return partMarkFlow(c, t, p);
  const ok = await c.run(() => api.post('/api/dining/items/flags', { ids: o.ids, ...o.patch }), `${o.label}没改成`, t.id);
  if (ok !== null) c.say(o.done, `${t.name} · 只是标记，不动金额`, t.id);
}

/** 套餐里的一道等叫 / 起菜（包房套餐拆分等叫，2026-12-12 RS4；POST /api/dining/parts/flags） */
async function partMarkFlow(c: FlowCtx, t: Tile, p: PendingDish) {
  const pick = await askPart(c.kit.askFor, p.name, p);
  if (typeof pick === 'string') return c.no(pick);
  if (!pick) return;
  const ok = await c.run(() => api.post('/api/dining/parts/flags', { ids: [pick.id], hold: !pick.hold }), `${pick.name}${pick.hold ? '没起成菜' : '等叫没标上'}`, t.id);
  if (ok !== null) c.say(`${p.name} 里的 ${pick.name} ${pick.hold ? '已起菜' : '等叫'}`, `${t.name} · 只是标记，不动金额`, t.id);
}

/** 拼台：同一张桌上换到另一张单 */
async function billsFlow(c: FlowCtx, host: Tile, cur: number) {
  const bills = sameTableBills(host);
  const v = await c.kit.askFor({
    title: `${host.name} · 拼台 · ${bills.length} 张单`,
    prompt: '换到哪一张（各点各的、各结各的）',
    options: bills.map((b) => ({ label: `${b.label}${b.id === cur ? '（现在这张）' : ''}`, sub: `${b.sessionNo} · ${formatYuan(b.amount)}`, value: String(b.id) })),
  });
  const b = bills.find((x) => String(x.id) === v);
  if (b) c.pickBill(host.id, b.main ? null : { kind: 'shared', sessionId: b.id });
}

/** 挂账中的单：选一张看明细（F8 结账、返台） */
async function parkedFlow(c: FlowCtx) {
  const rows = c.parked.slice(0, 9);
  const v = await c.kit.askFor({
    title: `挂账中 · ${c.parked.length} 张`,
    prompt: '选一张看明细；桌台已经空出来了，这张单只能结账、退菜（转挂账的低消没够可以返台，已结单的包房客人还要加菜可以撤销结单）',
    options: rows.map((p) => ({
      label: `${p.parkKind === 'close' ? '已结单 · ' : ''}桌 ${p.tableName} · ${formatYuan(p.amount)}`,
      sub: `${p.memberName ?? (p.guestLabel || '散客')} · ${formatDateTime(p.parkedAt)} ${p.parkedByName}${p.parkKind === 'close' ? '结单' : `：${p.reason}`}`,
      value: String(p.id),
    })),
  });
  const p = rows.find((x) => String(x.id) === v);
  if (p) c.pickBill(null, { kind: 'parked', sessionId: p.id });
}

/** 没选桌时按 F8：挂账中的单、结账记录 */
export async function idleMoreFlow(c: FlowCtx) {
  const { opts, add } = builder();
  if (c.parked.length) add(`挂账中的单 · ${c.parked.length} 张`, '转了挂账、还没结的：选一张看明细、结账、返台', () => parkedFlow(c));
  if (c.can('frontdesk.read')) add('结账记录', '当天的结账单：补打结账单、反结账、退款单', () => c.openRecords(0));
  if (!opts.length) return c.no('先敲桌号回车，或点一张桌');
  await choose(c, '桌台 · 更多', '没选桌：按数字键选；要动某一桌先敲桌号回车', opts);
}

/** F8 更多：按这桌（这张单）现在的样子列能做的 */
export async function moreFlow(
  c: FlowCtx,
  t: Tile,
  ctx: {
    cur: ViewLine | undefined;
    /** 这张单的明细里还没上的菜（整单等叫用） */
    pending: readonly PendingDish[];
    mainName: string | null;
    subs: Tile[];
    tablesOff: boolean;
    /** 看板上那张桌（拼台时列同桌的几张单）；挂账的单为 null */
    host: Tile | null;
    split: (main: Tile, sub: Tile) => Promise<void>;
    restore: () => Promise<void>;
    /** F9 清台（自助桌在 F8 里也列一条，餐厅第 3 批） */
    clear: () => Promise<void>;
  },
) {
  const s = t.session;
  const order = canOrder(c);
  const parkedRow = s ? c.parked.find((p) => p.id === s.id) : undefined;
  const parked = !!parkedRow;
  /** 餐厅第 4 批：包房结单的单（挂账中标「已结单」） */
  const closed = parkedRow?.parkKind === 'close';
  const { opts, add } = builder();
  // 餐厅第 3 批：自助桌不结账、不转挂账，吃完清台
  const buffet = s?.kind === 'buffet';
  // 平板手牌开的台（店主 2026-12-15）：菜记在客人手牌上、离店一起结，这里不结账、不撤台（撤台按纠错时限，别人开的台收银撤不了），吃完清台
  const tagged = s?.kind === 'tag';
  if (s && !s.mergedInto && buffet) {
    if (order) add('清台', '自助桌不结账：吃完清台，桌子直接空出来（同 F9）', () => ctx.clear());
  } else if (s && !s.mergedInto && tagged) {
    if (order) add('清台', '平板开的台：菜记在客人手牌上、离店时在前台一起结，这里不结账；吃完清台，桌子直接空出来（同 F9）', () => ctx.clear());
  } else if (s && !s.mergedInto) {
    if (c.can('frontdesk.checkout')) {
      add(
        '结账',
        closed
          ? '已结单的包房：在这里收钱（低消没够的结账时补足）'
          : parked
            ? '转挂账的单：在这里收钱'
            : mainTagOf(s.guestLabel)
              ? '餐费记在桌上，不在手牌的账里：在这里收钱'
              : '这一桌不用手牌，在这里收钱',
        () => checkoutFlow(c, t),
      );
      add('合并结账', '和别的桌一张结账单（敲桌号，一次最多 10 桌）', () => mergeCheckoutFlow(c, t));
    } else add('结账（没有权限）', noCheckoutHint(t.name), () => c.say(`${c.postName}没有结账收款权限`, noCheckoutHint(t.name), t.id, 'error'));
  }
  // 手牌账单上的菜没有「赠送」（平板开的台）：要送在收银台给这一行打折
  if (s && !tagged && ctx.cur && ctx.cur.line.status === 'active' && ctx.cur.line.discount?.finalAmount !== 0) {
    // 赠送按出品口核对（同退菜，服务端 assertLineVoidPermission）：没有那个出品口权限的写明原因
    const slot = c.menu?.dishes.find((d) => d.id === ctx.cur!.line.itemId);
    const where = slot && voidBlockedText(slot, c.can) ? DINING_OUTLET_LABELS[slot.outlet] : null;
    if (where) add('赠送选中的这道（没有权限）', `${c.postName}没有${where}的权限，请${where}的同事或值班经理来办`, () => voidFlow(c, ctx.cur, true));
    else add('赠送选中的这道', `${ctx.cur.line.name}：菜照出、不收钱${c.can('frontdesk.correct') ? '' : '；要值班经理及以上当场授权'}`, () => voidFlow(c, ctx.cur, true));
  }
  if (s && c.can('dining.order') && markOptions(ctx.cur?.line.status === 'active' ? ctx.cur.p : undefined, ctx.pending).length)
    add('这道菜的标记', '等叫 / 起菜、加急、打包；整单等叫（只是标记，不动金额）', () => marksFlow(c, t, ctx.cur, ctx.pending));
  if (closed && order) add('撤销结单', REOPEN_SUB, () => roomReopenFlow(c, t, s!.id));
  if (parked && !closed && c.can('dining.returnTable')) add('返台补低消', '低消没够：回到原来的桌继续点（那张桌要空着，原因必填）', () => returnFlow(c, t));
  if (s && !parked && order) {
    const main = s.mergedInto ? c.tables.find((x) => x.session?.id === s.mergedInto) : undefined;
    if (main) add('拆台', `从 ${main.name} 分出来，各结各的`, () => ctx.split(main, t));
    else if (ctx.subs.length === 1) add(`拆台：${ctx.subs[0]!.name}`, `把 ${ctx.subs[0]!.name} 分回去，各结各的`, () => ctx.split(t, ctx.subs[0]!));
    else if (ctx.subs.length > 1)
      add('拆台', `并着 ${ctx.subs.map((x) => x.name).join('、')}：选一桌分回去`, () =>
        choose(
          c,
          `拆台 · ${t.name} 并着 ${ctx.subs.length} 桌`,
          '选一桌分回去，各结各的',
          ctx.subs.map((x, i) => ({ label: x.name, sub: `${x.session!.guests} 位 · ${formatYuan(x.session!.amount)}`, value: String(i), run: () => ctx.split(t, x) })),
        ),
      );
    if (!s.mergedInto && !ctx.subs.length && !tagged) {
      if (s.lineCount === 0) add('撤台', '开错台、还没点菜时用（原因必填）', () => cancelFlow(c, t));
      // 餐厅第 4 批（ZB28）：包房（后台挂了房型的桌）的转挂账叫「结单」，结单以后包房待清台
      else if (!buffet && t.roomTypeId) add('结单', '用完餐：包房变待清台，账单到收银台结（有没上的菜先上或退掉）', () => roomCloseFlow(c, t, ctx.pending));
      else if (!buffet) add('转挂账', '低消没结清、之后跟进的：单子挂起，桌台空出来', () => parkFlow(c, t));
    }
    if (!ctx.tablesOff) add('拼台', '另一拨客人坐这张桌，另开一张单', () => shareFlow(c, t));
  }
  const bills = sameTableBills(ctx.host);
  if (s && !parked && ctx.host && bills.length > 1) add('换到同桌另一张单', `这张桌拼台：${bills.length} 张单，各点各的、各结各的`, () => billsFlow(c, ctx.host!, s.id));
  if (s) add('看小票', '点菜单小票：每道菜上了没有（在右栏，Esc 关掉）', () => c.showReceipt(s.id));
  // 餐厅第 4 批：结了单、还没开给下一拨客人的包房（待清台或清过台），在包房上直接撤销结单（最近结的那一张）
  const closedHere = !s ? c.parked.filter((p) => p.parkKind === 'close' && p.tableId === t.id).at(-1) : undefined;
  if (closedHere && order && t.state !== 'maintenance') add(`撤销结单（${closedHere.sessionNo}）`, REOPEN_SUB, () => roomReopenFlow(c, t, closedHere.id));
  if (!s && t.state === 'dirty') {
    if (c.can('dining.returnTable') && c.can('frontdesk.checkoutVoid')) add('返台补低消', '刚结了账、补了低消的：反结账那张结账单，这桌回到用餐中', () => returnFlow(c, t));
    if (c.can('frontdesk.read')) {
      const last = c.lastPaid(t.id);
      add('结账单（补打、反结账）', last ? '打开这桌刚结的那张结账单' : '打开结账记录，按单号找', () => c.openRecords(last ?? 0));
    }
  }
  if (!s && order && t.state !== 'maintenance') add('设为维修', '写原因和预计恢复时间，维修中不能开台', () => fixFlow(c, t));
  if (!s && order && t.state === 'maintenance') add('恢复使用', `${t.maintenanceReason ?? ''} · 预计 ${t.maintenanceUntil ? formatDateTime(t.maintenanceUntil) : '不清楚'}`, () => ctx.restore());
  add('桌台历史', '这张桌的开台、转台、并台、清台、维修', () => histFlow(c, t));
  if (!order && opts.length < 3) c.no(`只能看：开台、点单、退菜、转台这些${ORDER_PERM}`);
  const state = closed
    ? '已结单'
    : parked
      ? '挂账中'
      : s
        ? ctx.mainName
          ? `并入 ${ctx.mainName}`
          : `${s.guests} 位 · ${formatTime(s.openedAt)} 开台`
        : t.state === 'maintenance'
          ? '维修中'
          : t.state === 'dirty'
            ? '待清台'
            : '空闲';
  await choose(c, `${t.name} · ${state} · 更多`, '按数字键选', opts);
}
