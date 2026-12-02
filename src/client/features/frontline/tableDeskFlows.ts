/**
 * 前端线第三波：桌台新版里几段长的就地问流程（退菜、赠送、结账、F8 更多里的撤台、转挂账、拼台、维修、恢复、历史、点菜单）。
 * 页面（TableDeskPage）给上下文，这里只管问一句、调柚子现成的接口、在「刚刚」写结果；页面到了 1400 行的上限，这一段单独放。
 * 规矩照柚子：退菜分级（小额直接退、经理当场授权）、撤台与维修的原因、预计恢复时间必填；结账收款行和手牌结账同一套。
 */
import type { CheckoutDetail, CheckoutMember } from '@shared/checkout';
import { splitDeduction, type DeductionRule } from '@shared/deduction';
import { DINING_OUTLET_LABELS, type DiningMenu, type PendingDish, type TableCheckoutPreview, type TableSessionDetail } from '@shared/dining';
import { MAX_TABLE_ACTION_REASON, TABLE_HISTORY_LABELS, VOID_BLAME_LABELS, VOID_BLAMES, type TableHistory, type VoidBlame } from '@shared/dining-v8115';
import { voidBlockedText, voidOutletsOf } from '@shared/frontdesk-v8117';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import type { Permission } from '@shared/permissions';
import { api, ApiError, errorMessage } from '../../lib/api';
import { formatDateTime, formatTime } from '../../lib/utils';
import type { useAsk } from './deskKit';
import type { StrictSpec } from './tableDeskAsk';
import {
  CANCEL_WHY,
  FIX_WHY,
  GIFT_WHY,
  isGiftLine,
  notOut,
  PARK_WHY,
  parseUntil,
  payModeOf,
  POS_REF_RE,
  reasonProblem,
  untilChoices,
  VOID_WHY,
  voidTier,
  type Line,
  type StrictMode,
  type Tile,
} from './tableDeskModel';

/** 明细里的一道菜（含并进来的桌的菜：tableName 是原来那桌） */
export interface ViewLine {
  line: Line;
  p: PendingDish | undefined;
  sessionId: number;
  tableName: string;
  water: boolean;
  /** 挂在这道菜上、还没退的加料（退主菜时照柚子默认一起退） */
  addons: Line[];
}

export interface FlowCtx {
  kit: ReturnType<typeof useAsk>;
  /** 原因、预计恢复时间、桌台备注这几问（tableDeskAsk.tsx：空着回车不默认选第 1 项） */
  askStrict: (a: StrictSpec) => Promise<string | null>;
  can: (p: Permission) => boolean;
  staffId: number;
  postName: string;
  menu: DiningMenu | undefined;
  deductionRule: DeductionRule;
  shift: { required: boolean; ready: boolean };
  tables: readonly Tile[];
  say: (title: string, body: string | undefined, tableId: number | null, tone?: 'ok' | 'warn' | 'error') => void;
  no: (title: string, body?: string) => void;
  /** 有一笔「结果待确认」没处理完：提示并返回 true */
  blocked: () => boolean;
  /** 不带操作编号的写操作：失败在「刚刚」写原因，返回 null */
  run: <T>(fn: () => Promise<T>, fail: string, tableId: number | null) => Promise<T | null>;
  refresh: () => void;
  submitState: (tableId: number, url: string, body: Record<string, unknown>, summary: string) => Promise<unknown>;
  submitOpen: (tableId: number, body: Record<string, unknown>, summary: string) => Promise<TableSessionDetail | null>;
  submitCheckout: (sessionId: number, body: Record<string, unknown>, summary: string, amount: number) => Promise<CheckoutDetail | null>;
  /** 请经理当场授权（柚子的 AuthorizeDialog，这一页唯一的对话框）：授权了给授权编号，取消为 null */
  askAuth: (request: LineVoidGrantRequest, lines: string[]) => Promise<string | null>;
  /** 打开柚子的桌台结账面板（组合收款、优惠、免单、扫码、先开班） */
  openPanel: (sessionId: number) => void;
}

const canOrder = (c: FlowCtx) => c.can('dining.order') && c.can('frontdesk.operate');
const ORDER_PERM = '要「餐饮点单」与「前台挂账」权限';

/** 一直问到填对（或 Esc）：check 返回错误时在提示里写上，再问一次；strict 是原因、预计恢复时间那几问（tableDeskAsk.tsx） */
export async function askUntil(c: FlowCtx, a: Parameters<FlowCtx['kit']['askFor']>[0], check: (v: string) => string | null, strict?: StrictMode): Promise<string | null> {
  let err = '';
  for (;;) {
    const prompt = err ? `${err}。${a.prompt}` : a.prompt;
    const v = strict ? await c.askStrict({ ...a, prompt, options: a.options ?? [], mode: strict }) : await c.kit.askFor({ ...a, prompt });
    if (v === null) return null;
    const e = check(v);
    if (!e) return v;
    err = e;
  }
}

/** 问原因（必填）：数字键选快捷原因，或自己敲（至少 2 个字）；空着回车不提交，提示一句（不默认选第 1 项） */
export const askReason = (c: FlowCtx, title: string, prompt: string, words: readonly string[]) =>
  askUntil(c, { title, prompt: `${prompt}：数字键选，或自己敲一句（至少 2 个字）`, options: words.map((w) => ({ label: w, value: w })), placeholder: '原因（必填）' }, reasonProblem, 'reason');

// ───────────── 退菜、赠送 ─────────────

/** Del 退菜（gift：F8 里「赠送选中的这道」）：照柚子选责任、写原因、按金额分级，超过的经理当场授权 */
export async function voidFlow(c: FlowCtx, x: ViewLine | undefined, gift = false) {
  if (!x) return c.no('先选中一道菜', '↑ ↓ 选菜，再按 Del');
  if (c.blocked()) return;
  if (!canOrder(c)) return c.no(`${gift ? '赠送' : '退菜'}${ORDER_PERM}`);
  const { line: l, p } = x;
  if (l.status === 'voided') return c.no(isGiftLine(l) ? `「${l.name}」已经是赠送的了` : `「${l.name}」已经退了`);
  const outlet = c.menu?.dishes.find((d) => d.id === l.itemId)?.outlet;
  const blockedText = voidBlockedText(outlet, voidOutletsOf(c.can));
  if (blockedText && outlet) {
    const where = DINING_OUTLET_LABELS[outlet];
    return c.say(`${c.postName}没有${where}的${gift ? '赠送' : '退菜'}权限`, `「${l.name}」在${where}：请${where}的同事或值班经理来${gift ? '送' : '退'}`, null, 'error');
  }
  const verb = gift ? '赠送' : '退';
  // 退几份：柚子只能整行退（只退其中几份要主线补）
  if (!gift && l.quantity > 1) {
    const v = await askUntil(c, { title: `退 ${l.name} · 共 ${l.quantity} 份`, prompt: `退几份？直接回车退全部 ${l.quantity} 份`, placeholder: String(l.quantity), fallback: '' }, (v) => {
      const k = v.trim() ? Number(v.trim()) : l.quantity;
      return Number.isInteger(k) && k >= 1 && k <= l.quantity ? null : `输 1 到 ${l.quantity}`;
    });
    if (v === null) return;
    if (v.trim() && Number(v.trim()) < l.quantity) {
      const ok = await c.kit.askFor({
        title: `退 ${l.name} · 只退 ${v.trim()} 份`,
        prompt: '只退其中几份暂未开放，现在只能整行退',
        options: [
          { label: `整行退 ${l.quantity} 份`, sub: `${formatYuan(l.amount)} 不收`, value: 'all' },
          { label: '不退', value: 'no' },
        ],
      });
      if (ok !== 'all') return;
    }
  }
  const making = x.water && p?.status === 'cooking';
  const out = !notOut(l, p);
  const title = gift
    ? `赠送 · ${l.name} ×${l.quantity}`
    : making
      ? `撤单 · 制作中 · ${l.name} ×${l.quantity}`
      : out
        ? `退菜 · 已出品 · ${l.name} ×${l.quantity}`
        : `撤掉 ${l.name} ×${l.quantity} · 还没出品`;
  let blame: VoidBlame | undefined;
  if (!gift) {
    const hint = making
      ? '水吧已经在做：选责任岗位（记进退菜记录和台账）。不写原因、不分金额直接撤暂未开放，现在照柚子还要写原因'
      : !out
        ? '还没出品：直接撤、不写原因暂未开放，现在照柚子选责任岗位、写原因；退菜单（撤掉后出一张到档口）暂未开放'
        : '选责任岗位（记进退菜记录和台账，月底按岗位看）';
    const b = await c.kit.askFor({ title, prompt: hint, options: VOID_BLAMES.map((k) => ({ label: VOID_BLAME_LABELS[k], value: k })) });
    if (!b || !(VOID_BLAMES as readonly string[]).includes(b)) return;
    blame = b as VoidBlame;
  }
  const reason = await askReason(c, blame ? `${title} · ${VOID_BLAME_LABELS[blame]}` : title, gift ? '菜照出、这一行不收钱；写原因' : '写原因', gift ? GIFT_WHY : VOID_WHY);
  if (reason === null) return;
  const mine = l.postedById === c.staffId && (Date.now() - new Date(l.postedAt).getTime()) / 60_000 <= (c.menu?.selfVoidMinutes ?? 15);
  const tier = voidTier(c.menu?.rules, l.amount, { correct: c.can('frontdesk.correct'), mine });
  const request: LineVoidGrantRequest = { purpose: 'line_void', scope: { lineId: l.id, amount: l.amount, name: l.name, reason: reason.trim() } };
  const authLines = [`${verb}「${l.name}」× ${l.quantity} · ${formatYuan(l.amount)}`, `${blame ? `责任：${VOID_BLAME_LABELS[blame]} · ` : ''}原因：${reason.trim()}`];
  const askGrant = async (): Promise<string | null> => {
    const how = await c.kit.askFor({
      title: `${title} · ${formatYuan(l.amount)}`,
      prompt: `超过小额上限 ${formatYuan(c.menu?.rules.voidFreeCents ?? 0)}：要值班经理及以上当场授权`,
      options: [
        { label: '经理在场授权', sub: '经理输自己的账号密码（柚子当场授权）', value: 'auth' },
        { label: '提交审批（暂未开放）', sub: '经理不在场时提交、批了通知你', value: 'apv' },
      ],
    });
    if (how === 'apv') {
      c.no('提交审批暂未开放', '请值班经理当场授权');
      return null;
    }
    if (how !== 'auth') return null;
    return c.askAuth(request, authLines);
  };
  let grantId: string | undefined;
  if (tier === 'grant') {
    const g = await askGrant();
    if (!g) return;
    grantId = g;
  }
  const withAddons = x.addons.length > 0;
  const send = (g?: string) =>
    api.post<TableSessionDetail>(`/api/dining/tables/lines/${l.id}/void`, {
      reason: reason.trim(),
      ...(blame ? { blame } : {}),
      ...(withAddons ? { withAddons: true } : {}),
      ...(gift ? { gift: true } : {}),
      ...(g ? { grantId: g } : {}),
    });
  const done = await c.run(
    async () => {
      try {
        await send(grantId);
      } catch (e) {
        // 已经退掉了（上一次的回复丢了、别的终端刚退）：一条明细只能作废一次，照退成了处理
        if (e instanceof ApiError && e.code === 'ALREADY_VOIDED') return true;
        if (!(e instanceof ApiError && e.code === 'VOID_NEEDS_GRANT' && !grantId)) throw e;
        // 服务端说要授权（规则刚改、页面判断的分级不一样）：以服务端为准，转到授权
        const g = await askGrant();
        if (!g) throw new Error('没有授权，没有退');
        grantId = g;
        await send(g);
      }
      return true;
    },
    `「${l.name}」没${gift ? '送' : '退'}成`,
    null,
  );
  if (done === null) return;
  const how = grantId ? '经理当场授权' : tier === 'small' ? `不超过 ${formatYuan(c.menu?.rules.voidFreeCents ?? 0)}，直接${verb}` : tier === 'correct' ? '你的岗位可以直接退' : '你点的、时限内直接退';
  c.say(
    gift ? `已赠送 ${l.name} ×${l.quantity}（菜照出，${formatYuan(l.amount)} 不收）` : `已退 ${l.name} ×${l.quantity}（${formatYuan(l.amount)} 不收）`,
    [
      x.tableName,
      how,
      blame ? `责任 ${VOID_BLAME_LABELS[blame]}` : '',
      `原因：${reason.trim()}`,
      withAddons ? '连同加料一起退' : '',
      !gift && !out && !x.water ? '退菜单暂未开放：厨房屏上显示「已退」' : '',
    ]
      .filter(Boolean)
      .join(' · '),
    c.tables.find((t) => t.name === x.tableName)?.id ?? null,
  );
}

// ───────────── 结账 ─────────────

/** 结账（F8 里第一项）：核对 → 选收款方式（扫码支付 / 人民币现金 / 星POS / 会员储值）→ 收；组合收款、优惠、免单打开柚子的结账面板 */
export async function checkoutFlow(c: FlowCtx, t: Tile) {
  const s = t.session;
  if (!s) return c.no(`${t.name} 没在用餐，不用结账`);
  if (c.blocked()) return;
  if (!c.can('frontdesk.checkout')) return c.say(`${c.postName}没有结账收款权限`, '要收银员或值班经理来结（结账收款权限）', t.id, 'error');
  if (s.mergedInto) return c.no(`${t.name} 并入了 ${c.tables.find((x) => x.session?.id === s.mergedInto)?.name ?? '主台'}，在主台一起结账`, '要单独结先 F8 拆台');
  // 照 demo：一道菜都没点过的不进收款，提示撤台（点过、菜都退了的照旧能结 ¥0：撤台有时限，过了时限只能结账空出桌子）
  if (s.lineCount === 0 && !c.tables.some((x) => x.session?.mergedInto === s.id)) {
    const d = await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${s.id}`).catch(() => null);
    if (d && d.lines.length === 0) return c.no(`${t.name} 还没点菜，不用结账`, '开错台按 F8 选「撤台」');
  }
  let pv: TableCheckoutPreview;
  try {
    pv = await api.get<TableCheckoutPreview>(`/api/dining/tables/checkout-preview?ids=${s.id}`);
  } catch (e) {
    return c.say(`${t.name} 没取到结账核对`, errorMessage(e), t.id, 'error');
  }
  const names = pv.sessions.map((x) => x.tableName).join(' + ');
  const total = pv.totalAmount;
  if (pv.minSpendShortfall > 0 || (c.shift.required && !c.shift.ready)) {
    const v = await c.kit.askFor({
      title: `结账 · ${names} · ${formatYuan(total)}`,
      prompt: pv.minSpendShortfall > 0 ? `低消还差 ${formatYuan(pv.minSpendShortfall)}：在柚子的结账面板里勾「补足低消」再收` : '结账前要先开班：在柚子的结账面板里开班，再收款',
      options: [
        { label: '打开柚子的结账面板', value: 'panel' },
        { label: '先不结', value: 'no' },
      ],
    });
    if (v === 'panel') c.openPanel(s.id);
    return;
  }
  const members: CheckoutMember[] = c.can('consume.create') ? pv.members.filter((m) => m.status === 'active') : [];
  const pend = pv.dishes;
  const tagNote = payModeOf(t.area) === 'tag' ? '挂手牌在收银台结暂未开放：这一桌照旧在这里结。' : '';
  const pick = await c.kit.askFor({
    title: `结账 · ${names} · ${formatYuan(total)}`,
    prompt: `${tagNote}${pend.length ? `还有 ${pend.length} 道没上（${pend.map((d) => d.name).join('、')}），只提醒不拦。` : ''}选收款方式；组合收款、优惠、免单用最后一项`,
    options: [
      { label: '扫码支付', sub: '在柚子的结账面板里扫付款码', value: 'scan' },
      { label: '人民币现金', sub: `收 ${formatYuan(total)}，多的找零`, value: 'cash' },
      { label: '星POS', sub: `在 POS 机上刷 ${formatYuan(total)}，回来输交易参考号`, value: 'pos' },
      ...members.map((m) => ({ label: `会员储值（${m.name}）`, sub: `扣 ${formatYuan(total)} · 余额 ${formatYuan(m.principalBalance + m.bonusBalance)}`, value: `wallet:${m.id}` })),
      { label: '组合收款 / 优惠 / 免单', sub: '打开柚子的结账面板（优惠要经理当场授权）', value: 'panel' },
    ],
  });
  if (!pick) return;
  if (pick === 'scan' || pick === 'panel') return c.openPanel(s.id);
  let payments: Record<string, unknown>[] = [];
  let how = '';
  if (total > 0) {
    if (pick === 'cash') {
      payments = [{ method: 'cash', amount: total, ref: '' }];
      how = '人民币现金';
    } else if (pick === 'pos') {
      const ref = await askUntil(c, { title: `星POS · ${formatYuan(total)}`, prompt: '在星POS 机上刷好以后，照小票输交易参考号（6–20 位）', placeholder: '交易参考号' }, (v) =>
        POS_REF_RE.test(v.trim()) ? null : '交易参考号要 6–20 位，照 POS 小票上的输',
      );
      if (ref === null) return;
      payments = [{ method: 'bank_card', amount: total, ref: `星POS ${ref.trim()}` }];
      how = `星POS（参考号 ${ref.trim()}）`;
    } else if (pick.startsWith('wallet:')) {
      const m = members.find((x) => `wallet:${x.id}` === pick);
      if (!m) return;
      const split = splitDeduction(total, { principal: m.principalBalance, bonus: m.bonusBalance }, c.deductionRule);
      if (!split.ok) return c.say(`${m.name} 储值不够`, `还差 ${formatYuan(split.shortfall)}：换一种方式，或用组合收款`, t.id, 'error');
      if (m.spendQuota && total > m.spendQuota.remaining) return c.say(`超过 ${m.name} 今天的储值额度`, `剩余 ${formatYuan(m.spendQuota.remaining)}：其余请用别的方式付（组合收款）`, t.id, 'error');
      payments = [{ method: 'wallet', memberId: m.id, amount: total, expectedSplit: { principal: split.principal, bonus: split.bonus } }];
      how = `会员储值（${m.name}）`;
    } else return;
  }
  const d = await c.submitCheckout(s.id, { sessionIds: pv.sessions.map((x) => x.sessionId), expectedTotal: total, payments, note: '' }, `桌台结账 ${names}（${how || '不用收钱'}）`, total);
  if (!d) return;
  c.say(
    `${names} 已结账 ${formatYuan(d.totalAmount)}（${how || '不用收钱'}）`,
    `单号 ${d.checkoutNo}。${c.menu?.rules.clearAfterCheckout === false ? '桌台空出来了' : '桌子转「待清台」，收拾好按 F9 清台'}`,
    t.id,
  );
}

// ───────────── F8 更多里的几样 ─────────────

/** 撤台：开错台、还没点菜；原因必填（数字键选「开错台」） */
async function cancelFlow(c: FlowCtx, t: Tile) {
  const s = t.session!;
  if (s.lineCount > 0) return c.no(`${t.name} 已经点过菜了，不能撤台`, '客人不吃了先退菜（Del），再结账、清台');
  const reason = await askReason(c, `撤台 ${t.name}`, '开错台、没点菜：这次开台作废（留痕），桌台空出来', CANCEL_WHY);
  if (reason === null) return;
  const d = await c.run(() => api.post(`/api/dining/tables/sessions/${s.id}/cancel`, { reason: reason.trim() }), `${t.name} 没撤成`, t.id);
  if (d) c.say(`${t.name} 已撤台，回到空闲`, `原因：${reason.trim()}（记进桌台历史）`, t.id);
}

/** 转挂账：低消没结清、之后跟进的；单子挂起，桌台空出来 */
async function parkFlow(c: FlowCtx, t: Tile) {
  const s = t.session!;
  const reason = await askReason(c, `转挂账 · ${t.name}`, '账单先不结，桌台空出来给下一桌；挂账的单之后在旧版「挂账中」里结', PARK_WHY);
  if (reason === null) return;
  const d = await c.run(() => api.post(`/api/dining/tables/sessions/${s.id}/park`, { reason: reason.trim() }), `${t.name} 没转成挂账`, t.id);
  if (d) c.say(`${t.name} 已转挂账，桌台空出来`, `${reason.trim()}；单子在旧版桌台页「挂账中」里结`, t.id);
}

/** 拼台：另一拨客人坐这张桌，另开一张单（各点各的、各结各的） */
async function shareFlow(c: FlowCtx, t: Tile) {
  const n = await askUntil(c, { title: `拼台 · ${t.name}`, prompt: '另一拨客人几位？输数字；直接回车 2 位', placeholder: '2', fallback: '' }, (v) =>
    !v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 99) ? null : '人数输 1 到 99',
  );
  if (n === null) return;
  const guests = n.trim() ? Number(n.trim()) : 2;
  const label = await c.kit.askFor({ title: `拼台 · ${t.name} · ${guests} 位`, prompt: '这一拨的称呼（例如 靠窗两位，最多 16 个字）；直接回车写「拼台」', placeholder: '称呼', fallback: '' });
  if (label === null) return;
  const d = await c.submitOpen(t.id, { tableId: t.id, guests, guestLabel: label.trim().slice(0, 16), share: true }, `拼台 ${guests} 位`);
  if (d) c.say(`${t.name} 已拼台：另开一张单 ${d.sessionNo}`, `${guests} 位 · ${d.guestLabel}；各点各的、各结各的（在旧版桌台页切换这张单点菜、结账）`, t.id);
}

/** 设为维修：原因、预计恢复时间都必填（快捷项数字键选） */
async function fixFlow(c: FlowCtx, t: Tile) {
  const reason = await askReason(c, `${t.name} · 设为维修`, '维修中不能开台、不能转过来', FIX_WHY);
  if (reason === null) return;
  const now = Date.now();
  const picks = untilChoices(now);
  const v = await askUntil(
    c,
    {
      title: `${t.name} · 维修 · ${reason.trim()}`,
      prompt: `预计什么时候恢复？${picks.length ? `敲序号 ${picks.length === 1 ? '1' : `1–${picks.length}`} 再回车选，或` : ''}敲时间（例如 18:30、明天 9:00、2 小时）`,
      options: picks.map((p) => ({ label: p.label, value: p.at.toISOString() })),
      placeholder: '预计恢复时间（必填）',
    },
    (x) => {
      const at = /^\d{4}-/.test(x) ? new Date(x) : parseUntil(x, Date.now());
      if (!at || Number.isNaN(at.getTime())) return '没看懂预计恢复时间（柚子必填）';
      return at.getTime() <= Date.now() ? '预计恢复时间要晚于现在' : null;
    },
    'until',
  );
  if (v === null) return;
  const at = /^\d{4}-/.test(v) ? new Date(v) : parseUntil(v, Date.now())!;
  const r = await c.submitState(
    t.id,
    `/api/dining/tables/${t.id}/maintenance`,
    { reason: reason.trim().slice(0, MAX_TABLE_ACTION_REASON), expectedBackAt: at.toISOString() },
    `维修：${reason.trim()}`,
  );
  if (r) c.say(`${t.name} 设为维修中`, `${reason.trim()}，预计 ${formatDateTime(at.toISOString())} 恢复；修好了按 F8 选「恢复使用」`, t.id);
}

/** 桌台历史：最近的在上面，数字键选一条写进「刚刚」 */
async function histFlow(c: FlowCtx, t: Tile) {
  let h: TableHistory;
  try {
    h = await api.get<TableHistory>(`/api/dining/tables/${t.id}/history`);
  } catch (e) {
    return c.say(`${t.name} 的历史没取到`, errorMessage(e), t.id, 'error');
  }
  if (!h.entries.length) return c.no(`${t.name} 还没有记录`);
  const rows = h.entries.slice(0, 9);
  const v = await c.kit.askFor({
    title: `${t.name} · 桌台历史 · ${h.entries.length} 条`,
    prompt: '最近的在上面；选一条写进「刚刚」，Esc 关掉',
    options: rows.map((e, i) => ({ label: `${formatDateTime(e.at)} ${TABLE_HISTORY_LABELS[e.kind]}`, sub: `${e.text}${e.operatorName ? ` · ${e.operatorName}` : ''}`, value: String(i) })),
  });
  const e = v === null ? null : rows[Number(v)];
  if (e) c.say(`${t.name} · ${formatDateTime(e.at)} ${TABLE_HISTORY_LABELS[e.kind]}`, `${e.text}${e.sessionNo ? ` · ${e.sessionNo}` : ''} · ${e.operatorName}`, t.id, 'warn');
}

/** F8 更多：按这桌现在的样子列能做的（结账、赠送、拆台、撤台、转挂账、拼台、点菜单、维修、恢复、历史） */
export async function moreFlow(
  c: FlowCtx,
  t: Tile,
  ctx: {
    cur: ViewLine | undefined;
    lines: ViewLine[];
    mainName: string | null;
    subs: Tile[];
    tablesOff: boolean;
    split: (main: Tile, sub: Tile) => Promise<void>;
    restore: () => Promise<void>;
  },
) {
  const s = t.session;
  const order = canOrder(c);
  type Opt = { label: string; sub?: string; value: string; run: () => unknown };
  const opts: Opt[] = [];
  const add = (label: string, sub: string, run: () => unknown) => opts.push({ label, sub, value: String(opts.length), run });
  if (s && !s.mergedInto) {
    if (c.can('frontdesk.checkout')) add('结账', payModeOf(t.area) === 'tag' ? '挂手牌在收银台结暂未开放：现在照旧在这里收钱' : '这一桌不用手牌，在这里收钱', () => checkoutFlow(c, t));
    else add('结账（没有权限）', '要收银员或值班经理来结（结账收款权限）', () => c.say(`${c.postName}没有结账收款权限`, '要收银员或值班经理来结（结账收款权限）', t.id, 'error'));
  }
  if (s && ctx.cur && ctx.cur.line.status === 'active') {
    // 赠送按出品口核对（同退菜，服务端 assertLineVoidPermission）：没有那个出品口权限的写明原因
    const outlet = c.menu?.dishes.find((d) => d.id === ctx.cur!.line.itemId)?.outlet;
    const where = outlet && voidBlockedText(outlet, voidOutletsOf(c.can)) ? DINING_OUTLET_LABELS[outlet] : null;
    if (where) add('赠送选中的这道（没有权限）', `${c.postName}没有${where}的权限，请${where}的同事或值班经理来办`, () => voidFlow(c, ctx.cur, true));
    else add('赠送选中的这道', `${ctx.cur.line.name}：菜照出、不收钱；审批同退菜`, () => voidFlow(c, ctx.cur, true));
  }
  if (s && order && s.mergedInto) {
    const main = c.tables.find((x) => x.session?.id === s.mergedInto);
    if (main) add('拆台', `从 ${main.name} 分出来，各结各的`, () => ctx.split(main, t));
  } else if (s && order && ctx.subs.length) for (const sub of ctx.subs) add(`拆台：${sub.name}`, `把 ${sub.name} 分回去，各结各的`, () => ctx.split(t, sub));
  if (s && order && !s.mergedInto && !ctx.subs.length) add('撤台', '开错台、还没点菜时用（原因必填）', () => cancelFlow(c, t));
  if (s && order && !s.mergedInto && !ctx.subs.length) add('转挂账', '低消没结清、之后跟进的：单子挂起，桌台空出来', () => parkFlow(c, t));
  if (s && order && !ctx.tablesOff) add('拼台', '另一拨客人坐这张桌，另开一张单', () => shareFlow(c, t));
  if (s)
    add('点菜单', '这一桌点过的菜，写进「刚刚」', () => {
      const live = ctx.lines.filter((x) => x.line.status === 'active');
      c.say(
        `${t.name} 点菜单：${live.length} 道`,
        `${live.map((x) => `${x.line.name}×${x.line.quantity}`).join('、') || '还没点菜'}；合计 ${formatYuan(live.reduce((n, x) => n + x.line.amount, 0))}（打印点菜单在旧版桌台页）`,
        t.id,
        'warn',
      );
    });
  if (!s && order && t.state !== 'maintenance') add('设为维修', '写原因和预计恢复时间，维修中不能开台', () => fixFlow(c, t));
  if (!s && order && t.state === 'maintenance') add('恢复使用', `${t.maintenanceReason ?? ''} · 预计 ${t.maintenanceUntil ? formatDateTime(t.maintenanceUntil) : '不清楚'}`, () => ctx.restore());
  add('桌台历史', '这张桌的开台、转台、并台、清台、维修', () => histFlow(c, t));
  if (!order && opts.length < 3) c.no(`只能看：开台、点单、退菜、转台这些${ORDER_PERM}`);
  const state = s ? (ctx.mainName ? `并入 ${ctx.mainName}` : `${s.guests} 位 · ${formatTime(s.openedAt)} 开台`) : t.state === 'maintenance' ? '维修中' : t.state === 'dirty' ? '待清台' : '空闲';
  const v = await c.kit.askFor({ title: `${t.name} · ${state} · 更多`, prompt: '按数字键选', options: opts.slice(0, 9).map(({ label, sub, value }) => ({ label, sub, value })) });
  const o = opts.find((x) => x.value === v);
  if (o) await o.run();
}
