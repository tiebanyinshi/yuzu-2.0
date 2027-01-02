/**
 * 前端线第三波 · 桌台新版的结账、转挂账、返台补低消（8.3.25 照旧版补齐，docs/FRONTLINE_TABLES.md 第 7 节）：
 *   结账照旧版结账面板（TableCheckoutDialog.tsx）——核对以服务端为准，每桌写服务费 / 房费 / 低消，低消不够的勾「补足低消」一起收
 *   （minSpendTopUp）或转挂账；合并结账几桌一张单；用券（会员的券、敲券码核对，金额照服务端算好的，一单 1 张）；¥0 也能结；
 *   组合收款、优惠、免单、扫码、先开班照旧打开柚子的结账面板。返台照旧版 ReturnTableDialog.tsx（带操作编号、原因必填）。
 *   餐厅第 4 批：包房的「转挂账」叫「结单」（包房变待清台），客人还要加菜「撤销结单」（docs/DINING_BUFFET_ROOM.md 第 5.3 节）。
 * 接口、请求内容、操作编号都和旧版一样，服务端一行没动。
 */
import type { CheckoutDetail, CheckoutMember } from '@shared/checkout';
import { normalizeStoreCouponCode, STORE_COUPON_CODE_PATTERN, type CheckoutCouponOption } from '@shared/coupons';
import { fundsOf, splitWallet } from '@shared/wallet-lots';
import { MAX_TABLES_PER_CHECKOUT, type PendingDish, type TableCheckoutPreview, type TableSessionDetail } from '@shared/dining';
import type { ReturnableSession } from '@shared/dining-v8224';
import { scanPayUsable, type PayTerminalStatus } from '@shared/integrations';
import { formatYuan } from '@shared/money';
import type { WalletAuth } from '@shared/wallet-proof';
import { api, errorMessage } from '../../lib/api';
import { claimDesk } from '../../lib/deskPresence';
import { formatDateTime } from '../../lib/utils';
import { payMethodsOf } from './cashierDeskModel';
import { afterSettled, chargeLines, couponChoices, noBillReason, pickTables, sameTableBills } from './tableDeskBills';
import { askReason, askUntil, cancelFlow, canOrder, type FlowCtx } from './tableDeskFlows';
import type { AskOpt } from './deskKit';
import { withPins } from './deskMember';
import { mainTagOf, noCheckoutHint, PARK_WHY, POS_REF_RE, REOPEN_WHY, RETURN_WHY, type Tile } from './tableDeskModel';

/** pins：储值那几笔客人输的消费密码（CX61）、亮码换的凭证编号，只随这一次请求发出 */
type Paid = { payments: Record<string, unknown>[]; how: string; pins?: Map<number, WalletAuth> };

const isParked = (c: FlowCtx, sid: number) => c.parked.some((p) => p.id === sid);
const noCheckout = (c: FlowCtx, t: Tile) => c.say(`${c.postName}没有结账收款权限`, noCheckoutHint(t.name), t.id, 'error');

/** 现金、POS机、会员储值三样（数字键选） */
const payOptions = (amount: number, members: readonly CheckoutMember[]) => [
  { label: '人民币现金', sub: `收 ${formatYuan(amount)}，多的找零`, value: 'cash' },
  { label: 'POS机', sub: `在 POS 机上刷 ${formatYuan(amount)}，回来输交易参考号`, value: 'pos' },
  ...members.map((m) => ({ label: `会员储值（${m.name}）`, sub: `扣 ${formatYuan(amount)} · 余额 ${formatYuan(m.principalBalance + m.bonusBalance)}`, value: `wallet:${m.id}` })),
];

/** 扫码通道此刻的状态（和收银台一个口径，cashierDeskModel.ts 的 payMethodsOf）：没开、还在查、没查到的都不能扫码收 */
export type ScanState = Parameters<typeof payMethodsOf>[0];
export const scanStateOf = (q: { data: PayTerminalStatus | undefined; isLoading: boolean; isError: boolean }): ScanState =>
  scanPayUsable(q.data) ? 'on' : q.isLoading ? 'loading' : q.isError ? 'error' : 'off';

/**
 * 选收款方式那一问的几项。扫码通道开着时「扫码支付」在第 1 项；没开时排到最后、写明原因，第 1 项（空着回车就选它）换成能收的人民币现金
 * （试营业前排查，2026-12-31：原来没开也排第 1 项，照着选进去才发现扫不了）
 */
export function settleOptions(total: number, members: readonly CheckoutMember[], usableCoupons: number, scan: ScanState): AskOpt[] {
  const off = payMethodsOf(scan).scanOff;
  const rest: AskOpt[] = [
    ...payOptions(total, members),
    { label: '用券', sub: `${usableCoupons ? `这几桌的会员有 ${usableCoupons} 张能用` : '敲券码核对'}；券不够的再选别的方式`, value: 'coupon' },
    { label: '组合收款 / 优惠 / 免单', sub: `打开柚子的结账面板（优惠要经理当场授权${off ? '；微信、支付宝到账后也在这里登记' : ''}）`, value: 'panel' },
  ];
  return off ? [...rest, { label: '扫码支付（现在不能用）', sub: off, value: 'scan' }] : [{ label: '扫码支付', sub: '在柚子的结账面板里扫付款码', value: 'scan' }, ...rest];
}

/** 收这一笔：人民币现金、POS机（问参考号）、会员储值（照柚子按扣款规则分本金、赠送金，看当天的储值额度）；不收了为 null */
async function payBy(c: FlowCtx, pick: string, amount: number, members: readonly CheckoutMember[], t: Tile): Promise<Paid | null> {
  if (pick === 'cash') return { payments: [{ method: 'cash', amount, ref: '' }], how: '人民币现金' };
  if (pick === 'pos') {
    const ref = await askUntil(c, { title: `POS机 · ${formatYuan(amount)}`, prompt: '在 POS 机上刷好以后，照小票输交易参考号（6–20 位）', placeholder: '交易参考号' }, (v) =>
      POS_REF_RE.test(v.trim()) ? null : '交易参考号要 6–20 位，照 POS 小票上的输',
    );
    if (ref === null) return null;
    // 参考号栏只放参考号本身（CX73 起服务端按 4–32 位字母数字核对，带「POS机」字样结不了账；收银台那边早就这样）
    return { payments: [{ method: 'bank_card', amount, ref: ref.trim().toUpperCase() }], how: `POS机（参考号 ${ref.trim()}）` };
  }
  const m = members.find((x) => `wallet:${x.id}` === pick);
  if (!m) return null;
  const split = splitWallet(amount, fundsOf(m), c.deductionRule);
  if (!split.ok) return (c.say(`${m.name} 储值不够`, `还差 ${formatYuan(split.shortfall)}：换一种方式，或用组合收款`, t.id, 'error'), null);
  if (m.spendQuota && amount > m.spendQuota.remaining) {
    return (c.say(`超过 ${m.name} 今天的储值额度`, `剩余 ${formatYuan(m.spendQuota.remaining)}：其余请用别的方式付（组合收款）`, t.id, 'error'), null);
  }
  // 收银台改版 CX61：设了消费密码的会员请客人输密码（掩码）；亮会员码结账 LM3：开着的先请客人亮码、刷卡
  const auth = c.askPin ? await c.askPin(m.id) : undefined;
  if (auth === null) return null;
  return {
    payments: [{ method: 'wallet', memberId: m.id, amount, expectedSplit: { principal: split.principal, bonus: split.bonus } }],
    how: `会员储值（${m.name}）`,
    ...(auth ? { pins: new Map([[m.id, auth]]) } : {}),
  };
}

/** 用券：这几桌登记的会员的券（数字键选），或敲券码回车核对（同柚子收款区的「输入券码核对」）；不能用的写原因再问 */
async function pickCoupon(c: FlowCtx, pv: TableCheckoutPreview, title: string): Promise<CheckoutCouponOption | null> {
  const list = pv.storeCoupons ?? [];
  let err = '';
  for (;;) {
    const v = await c.kit.askFor({
      title: `${title} · 用券`,
      prompt: `${err ? `${err}。` : ''}${list.length ? '选这几桌会员的券（敲序号再回车），或' : '这几桌的会员没有券：'}敲券码（12 位）回车核对；一单最多 1 张，不能和优惠 / 免单同时用`,
      options: couponChoices(list),
      confirmDigit: true,
      placeholder: '券码，或序号',
    });
    if (v === null) return null;
    const code = normalizeStoreCouponCode(v);
    let found = list.find((x) => x.code === code) ?? null;
    if (!found) {
      if (!STORE_COUPON_CODE_PATTERN.test(code)) {
        err = '券码是 12 位字母数字，照券上的敲';
        continue;
      }
      try {
        const r = await api.post<{ found: boolean; option?: CheckoutCouponOption }>('/api/frontdesk/checkout-coupon', { tableSessionIds: pv.sessions.map((s) => s.sessionId), code });
        found = r.found ? (r.option ?? null) : null;
      } catch (e) {
        err = errorMessage(e);
        continue;
      }
    }
    if (!found) err = '没有这张券，请核对券码';
    else if (!found.usable) err = found.reason ?? '这张券现在不能用';
    else return found;
  }
}

/**
 * 结账（F8 第一项；合并结账带 extra：另外一起结的几桌的开台号）：核对 → 低消不够的问补足 / 转挂账 → 选收款方式 → 收。
 * 没点过菜的先问撤台还是结 ¥0；应收是 ¥0 的不用收钱（照旧版能结 ¥0，桌子空出来）
 */
export async function checkoutFlow(c: FlowCtx, t: Tile, extra: readonly number[] = []) {
  let release = () => {};
  try {
    // 取到核对以后别处看得到「正在给这几桌结账」（防并发 BK12）；收完、不结了、转到结账面板就消失（面板自己登记）
    await settleTables(c, t, extra, (sessionIds) => {
      release = claimDesk({ action: 'settle', sessionIds });
    });
  } finally {
    release();
  }
}

async function settleTables(c: FlowCtx, t: Tile, extra: readonly number[], onSettle: (sessionIds: number[]) => void) {
  const s = t.session;
  if (!s) return c.no(`${t.name} 没在用餐，不用结账`);
  if (c.blocked()) return;
  if (!c.can('frontdesk.checkout')) return noCheckout(c, t);
  if (s.mergedInto) return c.no(`${t.name} 并入了 ${c.tables.find((x) => x.session?.id === s.mergedInto)?.name ?? '主台'}，在主台一起结账`, '要单独结先 F8 拆台');
  const parked = isParked(c, s.id);
  const hasSubs = c.tables.some((x) => x.session?.mergedInto === s.id);
  let zeroOk = false;
  if (!extra.length && s.lineCount === 0 && !hasSubs) {
    const d = await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${s.id}`).catch(() => null);
    if (d && d.lines.length === 0) {
      const v = await c.kit.askFor({
        title: `结账 · ${t.name} · ${formatYuan(0)}`,
        prompt: '还没点菜：开错台的撤台（这次开台作废、留痕，桌台回到空闲）；客人坐过、要出一张单的结 ¥0（不用收钱）',
        options: [
          ...(canOrder(c) && !parked ? [{ label: '撤台', sub: '开错台、没点菜（原因必填）', value: 'cancel' }] : []),
          { label: `结 ${formatYuan(0)}`, sub: '不用收钱，出一张 ¥0 的结账单，桌子空出来', value: 'zero' },
          { label: '先不结', value: 'no' },
        ],
      });
      if (v === 'cancel') return cancelFlow(c, t);
      if (v !== 'zero') return;
      zeroOk = true;
    }
  }
  const ids = [s.id, ...extra.filter((id) => id !== s.id)];
  let pv: TableCheckoutPreview;
  try {
    pv = await api.get<TableCheckoutPreview>(`/api/dining/tables/checkout-preview?ids=${ids.join(',')}`);
  } catch (e) {
    return c.say(`${t.name} 没取到结账核对`, errorMessage(e), t.id, 'error');
  }
  if (pv.sessions.length > MAX_TABLES_PER_CHECKOUT) return c.no(`一次最多结 ${MAX_TABLES_PER_CHECKOUT} 桌`, '并台的一组会一起带上，少选几桌再结');
  onSettle(pv.sessions.map((x) => x.sessionId));
  const names = pv.sessions.map((x) => x.tableName).join(' + ');
  const title = `结账 · ${names}`;
  const charges = chargeLines(pv).join('\n');
  if (c.shift.required && !c.shift.ready) {
    const v = await c.kit.askFor({
      title,
      prompt: c.shift.checkMessage ? `${c.shift.checkMessage}，请在结账面板核对班次` : '结账前要先开班：在柚子的结账面板里开班，再收款',
      options: [
        { label: '打开柚子的结账面板', value: 'panel' },
        { label: '先不结', value: 'no' },
      ],
    });
    if (v === 'panel') c.openPanel(s.id);
    return;
  }
  // 低消不够（照旧版「补足低消」那一格）：确认补足的记一行低消补足一起收；不补的转挂账，桌台空出来
  const short = pv.minSpendShortfall;
  let topUp = false;
  if (short > 0) {
    const park = pv.sessions.length === 1 && canOrder(c) && !parked && !hasSubs;
    const v = await c.kit.askFor({
      title: `${title} · 没到低消，差 ${formatYuan(short)}`,
      prompt: `${charges}\n餐饮确认补足的选「补足低消」，记一行低消补足一起收；不补的${park ? '转挂账（桌台空出来，之后在「挂账中」结、返台）' : '先不结'}`,
      options: [
        { label: '补足低消一起收', sub: `应收 ${formatYuan(pv.totalAmount)} + 补足 ${formatYuan(short)} = ${formatYuan(pv.totalAmount + short)}`, value: 'topup' },
        ...(park ? [{ label: '转挂账', sub: '账单先不结，桌台空出来给下一桌', value: 'park' }] : []),
        { label: '打开柚子的结账面板', sub: '组合收款、优惠、免单', value: 'panel' },
        { label: '先不结', value: 'no' },
      ],
    });
    if (v === 'park') return parkFlow(c, t);
    if (v === 'panel') return c.openPanel(s.id);
    if (v !== 'topup') return;
    topUp = true;
  }
  const total = pv.totalAmount + (topUp ? short : 0);
  let paid: Paid = { payments: [], how: '' };
  if (total === 0 && !zeroOk) {
    const v = await c.kit.askFor({
      title: `${title} · ${formatYuan(0)}`,
      prompt: `${charges}\n菜都退了（或都是赠送的），应收 ¥0：不用收钱，结了桌子空出来`,
      options: [
        { label: `结 ${formatYuan(0)}`, value: 'zero' },
        { label: '先不结', value: 'no' },
      ],
    });
    if (v !== 'zero') return;
  }
  if (total > 0) {
    const members = c.can('consume.create') ? pv.members.filter((m) => m.status === 'active') : [];
    const pend = pv.dishes;
    const usable = (pv.storeCoupons ?? []).filter((x) => x.usable).length;
    const ask = () => ({
      title: `${title} · ${formatYuan(total)}`,
      prompt: [
        charges + (topUp ? `\n含低消补足 ${formatYuan(short)}` : ''),
        `${mainTagOf(s.guestLabel) ? '餐费记在桌上，不在手牌的账里：在这里结。' : ''}${pend.length ? `还有 ${pend.length} 道没上（${pend.map((d) => d.name).join('、')}），只提醒不拦。` : ''}选收款方式；几种一起收、优惠、免单选「组合收款 / 优惠 / 免单」`,
      ].join('\n'),
      options: settleOptions(total, members, usable, c.scan()),
    });
    let pick = await c.kit.askFor(ask());
    // 扫码通道没开：说明原因、留在这一问里换一种，不打开面板
    for (let off = payMethodsOf(c.scan()).scanOff; pick === 'scan' && off; off = payMethodsOf(c.scan()).scanOff) {
      c.no('「扫码支付」现在不能用，换一种收', off);
      pick = await c.kit.askFor(ask());
    }
    if (!pick) return;
    if (pick === 'scan' || pick === 'panel') return c.openPanel(s.id);
    if (pick === 'coupon') {
      const cp = await pickCoupon(c, pv, title);
      if (!cp) return;
      if (cp.amount > total) return c.no(`这张券抵 ${formatYuan(cp.amount)}，比应收还多`, '在柚子的结账面板里用');
      const coupon = { method: 'store_coupon', code: cp.code, amount: cp.amount };
      const rest = total - cp.amount;
      const couponHow = `券「${cp.templateName}」抵 ${formatYuan(cp.amount)}`;
      if (rest === 0) paid = { payments: [coupon], how: couponHow };
      else {
        const v = await c.kit.askFor({
          title: `${title} · ${couponHow}，还差 ${formatYuan(rest)}`,
          prompt: '余下的用哪种方式收；要组合收款打开柚子的结账面板（券在面板里重新选）',
          options: [...payOptions(rest, members), { label: '打开柚子的结账面板', sub: c.scan() === 'on' ? '组合收款、扫码' : '组合收款；微信、支付宝到账后登记', value: 'panel' }],
        });
        if (!v) return;
        if (v === 'panel') return c.openPanel(s.id);
        const r = await payBy(c, v, rest, members, t);
        if (!r) return;
        paid = { payments: [coupon, ...r.payments], how: `${couponHow} + ${r.how} ${formatYuan(rest)}`, ...(r.pins ? { pins: r.pins } : {}) };
      }
    } else {
      const r = await payBy(c, pick, total, members, t);
      if (!r) return;
      paid = r;
    }
  }
  const how = paid.how || '不用收钱';
  const d = await c.submitCheckout(
    s.id,
    { sessionIds: pv.sessions.map((x) => x.sessionId), expectedTotal: total, payments: paid.payments, note: '', ...(topUp ? { minSpendTopUp: true } : {}) },
    `桌台结账 ${names}（${how}）`,
    total,
    pv.sessions.map((x) => `桌 ${x.tableName}`),
    paid.pins ? withPins(paid.pins) : undefined,
  );
  if (!d) return;
  c.paid(
    d,
    pv.sessions.map((x) => x.tableName),
  );
  c.say(
    `${names} 已结账 ${formatYuan(d.totalAmount)}（${how}）`,
    `单号 ${d.checkoutNo}${topUp ? `，含低消补足 ${formatYuan(short)}` : ''}。${afterSettled(
      c.tables,
      pv.sessions.map((x) => x.sessionId),
      c.menu?.rules.clearAfterCheckout,
    )}补打结账单、反结账：选这桌按 F8「结账单」，或页头「结账记录」`,
    t.id,
  );
}

/** 在柚子的结账面板里结完了：记下这几桌的结账单（F8「结账单」直接打开它），「刚刚」照这一页自己结的那样写 */
export function panelPaid(c: FlowCtx, d: CheckoutDetail) {
  const ids = d.bills.flatMap((b) => b.tableSessionId ?? []);
  const here = c.tables.filter((t) => sameTableBills(t).some((b) => ids.includes(b.id)));
  c.paid(
    d,
    here.map((t) => t.name),
  );
  const names = [...new Set(d.bills.flatMap((b) => b.tableName ?? []))].join(' + ') || '这一桌';
  c.say(`${names} 已结账 ${formatYuan(d.totalAmount)}（柚子的结账面板）`, `单号 ${d.checkoutNo}。${afterSettled(c.tables, ids, c.menu?.rules.clearAfterCheckout)}`, here[0]?.id ?? null);
}

/** 合并结账：问另外一起结的几桌（敲桌号），几桌一张结账单（照旧版结账面板「合并其他桌一起结」） */
export async function mergeCheckoutFlow(c: FlowCtx, t: Tile) {
  if (!t.session || c.blocked()) return;
  if (!c.can('frontdesk.checkout')) return noCheckout(c, t);
  const others = c.tables.filter((x) => x.session && x.id !== t.id && !noBillReason(x));
  if (!others.length) return c.no('没有别的桌可以一起结', '一起结的桌要在用餐');
  let ids: number[] = [];
  const v = await askUntil(
    c,
    {
      title: `合并结账 · ${t.name} 和哪几桌一起结`,
      prompt: `敲另外几桌的桌号，空格隔开（例如 ${others
        .slice(0, 2)
        .map((x) => x.name)
        .join(' ')}）；一次最多 ${MAX_TABLES_PER_CHECKOUT} 桌，并台的一组一起带上`,
      placeholder: '桌号，空格隔开',
    },
    (x) => {
      const r = pickTables(x, c.tables, t);
      ids = r.ids;
      return r.problem;
    },
  );
  if (v === null) return;
  await checkoutFlow(c, t, ids);
}

/** 转挂账：低消没结清、之后跟进的；单子挂起，桌台空出来（之后在这一页「挂账中」结账、返台） */
export async function parkFlow(c: FlowCtx, t: Tile) {
  const s = t.session!;
  const reason = await askReason(c, `转挂账 · ${t.name}`, '账单先不结，桌台空出来给下一桌；挂账的单在右栏「挂账中」里，之后选它结账或返台', PARK_WHY);
  if (reason === null) return;
  const d = await c.run(() => api.post(`/api/dining/tables/sessions/${s.id}/park`, { reason: reason.trim() }), `${t.name} 没转成挂账`, t.id);
  if (d) c.say(`${t.name} 已转挂账，桌台空出来`, `${reason.trim()}；单子在右栏「挂账中」（或没选桌时按 F8）里结账、返台`, t.id);
}

/**
 * 包房结单（餐厅第 4 批，ZB4、ZB14）：用完餐，账单到收银台结，包房变待清台；还有没上的菜先上或退掉（服务端也拦）。
 * 带操作编号，与清台同一个「结果待确认」
 */
export async function roomCloseFlow(c: FlowCtx, t: Tile, pending: readonly PendingDish[]) {
  if (c.blocked()) return;
  const s = t.session!;
  if (s.pendingDishes > 0) {
    // 看板的「待上」也是减掉已经上了的（试营业前排查，2026-12-31）；明细还没读到、和看板对不上时照样拦结单，不报份数
    const remaining = pending.reduce((sum, dish) => sum + Math.max(0, dish.quantity - (dish.servedQty ?? 0)), 0);
    const warning = remaining === s.pendingDishes ? `还有 ${remaining} 份菜没上` : '还有菜没上';
    return c.no(`${t.name} ${warning}，先不能结单`, '先去上菜；不要了的选中那道按 Del 退掉，再结单');
  }
  const v = await c.kit.askFor({
    title: `结单 · ${t.name} · ${formatYuan(s.amount)}`,
    prompt: '客人用完餐了？结单以后包房变待清台，账单到收银台结（低消没够的结账时补足）；客人还要加菜，先 F8「撤销结单」',
    options: [
      { label: '结单', value: 'yes' },
      { label: '还在吃', value: 'no' },
    ],
  });
  if (v !== 'yes') return;
  const d = await c.submitState(t.id, `/api/dining/tables/sessions/${s.id}/room-close`, {}, '结单', s.id);
  if (d) c.say(`${t.name} 已结单，包房待清台`, '账单在右栏「挂账中」标着「已结单」，选它结账；客人还要加菜，选它按 F8「撤销结单」', t.id);
}

/** 撤销结单（餐厅第 4 批，ZB30）：客人还要加菜，包房还没开给下一拨客人时回到用餐中（待清台的回到可用）；原因必填 */
export async function roomReopenFlow(c: FlowCtx, t: Tile, sessionId: number) {
  if (c.blocked()) return;
  if (!canOrder(c)) return c.no('撤销结单要「餐饮点单」与「前台挂账」权限');
  const room = c.tables.find((x) => x.id === t.id);
  if (!room) return c.no(`包房 ${t.name} 不在看板上（停用了），不能撤销结单`, '这张单照常结账');
  if (room.session) return c.no(`包房 ${t.name} 已经开给下一拨客人了，不能撤销结单`, '这张单照常结账；客人要加菜，另开一张桌点');
  const reason = await askReason(c, `撤销结单 · ${t.name}`, '客人还要加菜：这张单回到用餐中，包房回到可用（不用清台）', REOPEN_WHY);
  if (reason === null) return;
  const why = reason.trim();
  const d = await c.submitState(t.id, `/api/dining/tables/sessions/${sessionId}/room-reopen`, { reason: why }, `撤销结单：${why}`);
  if (!d) return;
  c.pickBill(t.id, null, true);
  c.say(`${t.name} 已撤销结单，回到用餐中`, `可以接着点菜 · 原因：${why}`, t.id);
}

/**
 * 返台补低消（要「返台」权限、写原因；照旧版 ReturnTableDialog.tsx）：转挂账的单回到原来的桌（桌要空着）；
 * 待清台的桌上刚结了账、补了低消的，同一笔里反结账那张结账单（收的钱照反结账退回），这时还要「反结账」权限
 */
type Drawer = NonNullable<ReturnableSession['drawers']>['shifts'][number];
const drawerName = (x: Drawer) => x.drawerName ?? `${x.staffName}的钱箱`;
/**
 * 返台要退现金的：从哪个钱箱退（与反结账一样，店主 2026-10-30 方案 A；原来不问，一律记到经理自己的班次、没开班就办不了）。
 * 只有一个当班的、或者就是自己收的那一班，不用问；没有当班的钱箱、按了 Esc 为 null
 */
async function refundDrawer(c: FlowCtx, t: Tile, s: ReturnableSession): Promise<Drawer | null> {
  const list = s.drawers?.shifts ?? [];
  const first = list.find((x) => x.id === s.drawers?.suggested);
  if (!list.length) return (c.say(`${t.name} 现在没有当班的钱箱`, `要退给客人的现金 ${formatYuan(s.cash)} 得记到当班的交班表里：先开班，再来返台`, t.id, 'error'), null);
  if (list.length === 1 || (first?.original && first.mine)) return first ?? list[0]!;
  const options = [...(first ? [first] : []), ...list.filter((x) => x !== first)].map((x) => ({
    label: drawerName(x),
    sub: `班次 ${x.shiftNo}${x.original ? ' · 原单收款的班次' : ''}${x.mine ? ' · 你的班次' : ''}`,
    value: String(x.id),
  }));
  const v = await c.kit.askFor({ title: '从哪个钱箱退现金', prompt: `返台要反结账，退给客人现金 ${formatYuan(s.cash)}：从哪个钱箱拿，就记进那个班的交班表`, options });
  return list.find((x) => String(x.id) === v) ?? null;
}

export async function returnFlow(c: FlowCtx, t: Tile) {
  if (c.blocked()) return;
  if (!c.can('dining.returnTable')) return c.say(`${c.postName}没有返台权限`, '返台补低消要「返台」权限，请值班经理以上操作', t.id, 'error');
  const parked = t.session && isParked(c, t.session.id) ? t.session : null;
  let sessionId: number;
  let warn = '';
  let checkoutNo = '';
  let drawer: Drawer | null = null;
  let cashNote = '';
  if (parked) sessionId = parked.id;
  else {
    if (t.session || t.state !== 'dirty') return c.no(`${t.name} 不用返台`, '转挂账的单、待清台的桌上刚补了低消结账的才能返台');
    if (!c.can('frontdesk.checkoutVoid')) return c.say(`${c.postName}不能反结账`, '已结账的单返台要先反结账（要「返台」「反结账」两项权限），请值班经理以上操作', t.id, 'error');
    let r: { session: ReturnableSession | null };
    try {
      r = await api.get<{ session: ReturnableSession | null }>(`/api/dining/tables/${t.id}/returnable`);
    } catch (e) {
      return c.say(`${t.name} 没查到能不能返台`, errorMessage(e), t.id, 'error');
    }
    if (!r.session) return c.no(`${t.name} 上一次结账没有补低消，不用返台`, '要改结账在「结账记录」里反结账');
    sessionId = r.session.sessionId;
    checkoutNo = r.session.checkoutNo;
    if (r.session.cash > 0) {
      drawer = await refundDrawer(c, t, r.session);
      if (!drawer) return;
      cashNote = `现金 ${formatYuan(r.session.cash)} 从${drawerName(drawer)}退`;
    }
    warn = `结账单 ${checkoutNo}（${formatDateTime(r.session.checkedOutAt)} 结的，补了低消 ${formatYuan(r.session.topUp)}）会反结账：收的钱按反结账退回（${cashNote || '现金退给客人'}、储值撤销）。`;
  }
  const reason = await askReason(c, `返台补低消 · ${t.name}`, `${warn}回到桌台继续点，补到低消再结账；写原因`, RETURN_WHY);
  if (reason === null) return;
  const d = await c.submitReturn(sessionId, t.name, reason.trim().slice(0, 200), drawer?.id);
  if (!d) return;
  c.pickBill(d.tableId, { kind: 'shared', sessionId: d.id }, true);
  c.say(`${t.name} 已返台`, `${checkoutNo ? `结账单 ${checkoutNo} 已反结账${cashNote ? `，${cashNote}` : ''}；` : ''}回到桌台继续点，补到低消再结账 · 原因：${reason.trim()}`, d.tableId);
}
