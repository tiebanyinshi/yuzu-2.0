/**
 * 前端线第三波：桌台新版里几段长的就地问流程（退菜、赠送、F8 更多里的撤台、拼台、维修、历史）。
 * 页面（TableDeskPage）给上下文，这里只管问一句、调柚子现成的接口、在「刚刚」写结果；页面行数有上限，这一段单独放。
 * 规矩照柚子：退菜分级（小额直接退、经理当场授权）、赠送一律要经理点头（JD4）、撤台与维修的原因、预计恢复时间必填。
 * 结账、转挂账、返台补低消在 tableDeskPay.ts，F8 更多列哪几样在 tableDeskMore.ts（8.3.25 照旧版补的，docs/FRONTLINE_TABLES.md 第 7 节）。
 */
import type { CheckoutDetail } from '@shared/checkout';
import type { DeductionRule } from '@shared/deduction';
import { DINING_OUTLET_LABELS, type DiningMenu, type PendingDish, type TableSessionDetail } from '@shared/dining';
import { MAX_TABLE_ACTION_REASON, TABLE_HISTORY_LABELS, VOID_BLAME_LABELS, VOID_BLAMES, type TableHistory, type VoidBlame } from '@shared/dining-v8115';
import { voidBlockedText } from '@shared/frontdesk-v8117';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import type { Permission } from '@shared/permissions';
import type { WalletAuth } from '@shared/wallet-proof';
import { api, ApiError, errorMessage } from '../../lib/api';
import { serverNowMs } from '../../lib/serverClock';
import { displayTimeZone, formatDateTime } from '../../lib/utils';
import type { useAsk } from './deskKit';
import type { StrictSpec } from './tableDeskAsk';
import type { BillPick, ParkedBill } from './tableDeskBills';
import type { ScanState } from './tableDeskPay';
import { CANCEL_WHY, FIX_WHY, GIFT_WHY, isGiftLine, notOut, parseUntil, reasonProblem, untilChoices, VOID_WHY, voidTier, type Line, type StrictMode, type Tile } from './tableDeskModel';

/** 明细里的一道菜（含并进来的桌的菜：tableName 是原来那桌） */
export interface ViewLine {
  line: Line;
  p: PendingDish | undefined;
  sessionId: number;
  tableName: string;
  /** 平板刷手牌开的台：这一行记在客人手牌的账单上，退菜走手牌账单的接口 */
  onTag: boolean;
  water: boolean;
  /** 挂在这道菜上、还没退的加料（退主菜时照柚子默认一起退） */
  addons: Line[];
  /** 名下还没上的加料：各有一张出品单，划菜、起菜、标记跟着主菜走（tableDeskAddons.ts，试营业前排查，2026-12-31） */
  waiting: PendingDish[];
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
  shift: { required: boolean; ready: boolean; checkMessage: string | null };
  tables: readonly Tile[];
  say: (title: string, body: string | undefined, tableId: number | null, tone?: 'ok' | 'warn' | 'error') => void;
  no: (title: string, body?: string) => void;
  /** 有一笔「结果待确认」没处理完：提示并返回 true */
  blocked: () => boolean;
  /** 不带操作编号的写操作：失败在「刚刚」写原因，返回 null */
  run: <T>(fn: () => Promise<T>, fail: string, tableId: number | null) => Promise<T | null>;
  refresh: () => void;
  /** ended：这一下结束的是哪次开台（包房结单） */
  submitState: (tableId: number, url: string, body: Record<string, unknown>, summary: string, ended?: number) => Promise<unknown>;
  submitOpen: (tableId: number, body: Record<string, unknown>, summary: string) => Promise<TableSessionDetail | null>;
  /** 桌台结账（带操作编号）：tagCodes 是一起结的几桌「桌 A01」 */
  /** transient：只在发的时候并进请求的（消费密码，收银台改版 CX61），不存进待确认记录 */
  submitCheckout: (sessionId: number, body: Record<string, unknown>, summary: string, amount: number, tagCodes: string[], transient?: (body: unknown) => unknown) => Promise<CheckoutDetail | null>;
  /** 收银台改版 CX61：用储值之前问消费密码（没设的回 undefined，不输、锁着的回 null；deskMember.tsx 的 usePinPrompt） */
  askPin?: (memberId: number) => Promise<WalletAuth | null | undefined>;
  /** 返台补低消（带操作编号，8.3.25）：那次开台、原来那张桌；要退现金的带上从哪个钱箱（班次）退 */
  submitReturn: (sessionId: number, tableName: string, reason: string, refundShiftId?: number) => Promise<TableSessionDetail | null>;
  /** 请经理当场授权（柚子的 AuthorizeDialog，这一页唯一的对话框）：授权了给授权编号，取消为 null */
  askAuth: (request: LineVoidGrantRequest, lines: string[]) => Promise<string | null>;
  /** 扫码通道此刻开没开（和收银台一个口径）；问着的时候变了也读得到 */
  scan: () => ScanState;
  /** 打开柚子的桌台结账面板（组合收款、优惠、免单、扫码、先开班） */
  openPanel: (sessionId: number) => void;
  /** 8.3.25：转挂账、还没结的单 */
  parked: readonly ParkedBill[];
  /** 打开柚子的结账记录（补打、反结账）：focusId 直接打开那一张，0 为当天的列表 */
  openRecords: (focusId: number) => void;
  /** 结完账记下每桌最近的一张结账单（F8「结账单」补打、反结账直接打开它）；没记下的为 null */
  paid: (d: CheckoutDetail, tableNames: string[]) => void;
  lastPaid: (tableId: number) => number | null;
  /** 在右栏看这张单的点菜单小票 */
  showReceipt: (sessionId: number) => void;
  /** 选中那一桌（tableId）的那张单：拼台的另一张、挂账的（挂账的 tableId 为 null）；written：写完回来选的，提交以后员工已经选了别的桌就不拉回来 */
  pickBill: (tableId: number | null, bill: BillPick, written?: boolean) => void;
}

export const canOrder = (c: FlowCtx) => c.can('dining.order') && c.can('frontdesk.operate');
export const ORDER_PERM = '要「餐饮点单」与「前台挂账」权限';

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

/**
 * Del 退菜（gift：F8 里「赠送选中的这道」）：照柚子选责任、写原因、按金额分级，超过的经理当场授权。
 * 赠送不分金额、不看是不是自己点的，店员一律要经理当场授权（店主 2027-01-02 JD4，服务端 authorizeLineVoid 同一条规矩）
 */
export async function voidFlow(c: FlowCtx, x: ViewLine | undefined, gift = false) {
  if (!x) return c.no('先选中一道菜', '↑ ↓ 选菜，再按 Del');
  if (c.blocked()) return;
  if (!canOrder(c)) return c.no(`${gift ? '赠送' : '退菜'}${ORDER_PERM}`);
  const { line: l, p } = x;
  if (l.status === 'voided') return c.no(isGiftLine(l) ? `「${l.name}」已经是赠送的了` : `「${l.name}」已经退了`);
  const slot = c.menu?.dishes.find((d) => d.id === l.itemId);
  if (slot && voidBlockedText(slot, c.can)) {
    const where = DINING_OUTLET_LABELS[slot.outlet];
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
  const netAmount = l.discount ? l.discount.finalAmount : l.amount;
  const mine = l.postedById === c.staffId && (Date.now() - new Date(l.postedAt).getTime()) / 60_000 <= (c.menu?.selfVoidMinutes ?? 15);
  const correct = c.can('frontdesk.correct');
  const tier = gift ? (correct ? 'correct' : 'grant') : voidTier(c.menu?.rules, netAmount, { correct, mine });
  const request: LineVoidGrantRequest = { purpose: 'line_void', scope: { lineId: l.id, amount: l.amount, name: l.name, reason: reason.trim(), ...(gift ? { gift: true } : {}) } };
  const authLines = [`${verb}「${l.name}」× ${l.quantity} · ${formatYuan(netAmount)}`, `${blame ? `责任：${VOID_BLAME_LABELS[blame]} · ` : ''}原因：${reason.trim()}`];
  const askGrant = async (): Promise<string | null> => {
    const how = await c.kit.askFor({
      title: `${title} · ${formatYuan(l.amount)}`,
      prompt: gift ? '送菜不分金额，都要值班经理及以上当场授权' : `超过小额上限 ${formatYuan(c.menu?.rules.voidFreeCents ?? 0)}：要值班经理及以上当场授权`,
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
    api.post(x.onTag ? `/api/frontdesk/lines/${l.id}/void` : `/api/dining/tables/lines/${l.id}/void`, {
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
        if (!g) throw new Error(`没有授权，没有${gift ? '送' : '退'}`);
        grantId = g;
        await send(g);
      }
      return true;
    },
    `「${l.name}」没${gift ? '送' : '退'}成`,
    null,
  );
  if (done === null) return;
  const how = grantId
    ? '经理当场授权'
    : tier === 'small'
      ? `不超过 ${formatYuan(c.menu?.rules.voidFreeCents ?? 0)}，直接${verb}`
      : tier === 'correct'
        ? `你的岗位可以直接${gift ? '送' : '退'}`
        : '你点的、时限内直接退';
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

// ───────────── F8 更多里的几样 ─────────────

/** 撤台：开错台、还没点菜；原因必填（数字键选「开错台」） */
export async function cancelFlow(c: FlowCtx, t: Tile) {
  const s = t.session!;
  if (s.lineCount > 0) return c.no(`${t.name} 已经点过菜了，不能撤台`, '客人不吃了先退菜（Del），再结账、清台');
  const reason = await askReason(c, `撤台 ${t.name}`, '开错台、没点菜：这次开台作废（留痕），桌台空出来', CANCEL_WHY);
  if (reason === null) return;
  const d = await c.run(() => api.post(`/api/dining/tables/sessions/${s.id}/cancel`, { reason: reason.trim() }), `${t.name} 没撤成`, t.id);
  if (d) c.say(`${t.name} 已撤台，回到空闲`, `原因：${reason.trim()}（记进桌台历史）`, t.id);
}

/** 拼台：另一拨客人坐这张桌，另开一张单（各点各的、各结各的） */
export async function shareFlow(c: FlowCtx, t: Tile) {
  const n = await askUntil(c, { title: `拼台 · ${t.name}`, prompt: '另一拨客人几位？输数字；直接回车 2 位', placeholder: '2', fallback: '' }, (v) =>
    !v.trim() || (/^\d+$/.test(v.trim()) && Number(v) >= 1 && Number(v) <= 99) ? null : '人数输 1 到 99',
  );
  if (n === null) return;
  const guests = n.trim() ? Number(n.trim()) : 2;
  const label = await c.kit.askFor({ title: `拼台 · ${t.name} · ${guests} 位`, prompt: '这一拨的称呼（例如 靠窗两位，最多 16 个字）；直接回车写「拼台」', placeholder: '称呼', fallback: '' });
  if (label === null) return;
  const d = await c.submitOpen(t.id, { tableId: t.id, guests, guestLabel: label.trim().slice(0, 16), share: true }, `拼台 ${guests} 位`);
  if (!d) return;
  c.pickBill(t.id, { kind: 'shared', sessionId: d.id }, true);
  c.say(`${t.name} 已拼台：另开一张单 ${d.sessionNo}`, `${guests} 位 · ${d.guestLabel}；各点各的、各结各的（现在选中的是这张新单；点详情上面的单，或 F8「换到同桌另一张单」切回去）`, t.id);
}

/** 设为维修：原因、预计恢复时间都必填（快捷项数字键选） */
export async function fixFlow(c: FlowCtx, t: Tile) {
  const reason = await askReason(c, `${t.name} · 设为维修`, '维修中不能开台、不能转过来', FIX_WHY);
  if (reason === null) return;
  // 门店系统的钟、门店时区（服务端按门店系统的钟核对「要晚于现在」）
  const now = serverNowMs();
  const picks = untilChoices(now, displayTimeZone());
  const v = await askUntil(
    c,
    {
      title: `${t.name} · 维修 · ${reason.trim()}`,
      prompt: `预计什么时候恢复？${picks.length ? `敲序号 ${picks.length === 1 ? '1' : `1–${picks.length}`} 再回车选，或` : ''}敲时间（例如 18:30、明天 9:00、2 小时）`,
      options: picks.map((p) => ({ label: p.label, value: p.at.toISOString() })),
      placeholder: '预计恢复时间（必填）',
    },
    (x) => {
      const at = /^\d{4}-/.test(x) ? new Date(x) : parseUntil(x, serverNowMs(), displayTimeZone());
      if (!at || Number.isNaN(at.getTime())) return '没看懂预计恢复时间（柚子必填）';
      return at.getTime() <= serverNowMs() ? '预计恢复时间要晚于现在' : null;
    },
    'until',
  );
  if (v === null) return;
  const at = /^\d{4}-/.test(v) ? new Date(v) : parseUntil(v, serverNowMs(), displayTimeZone())!;
  const r = await c.submitState(
    t.id,
    `/api/dining/tables/${t.id}/maintenance`,
    { reason: reason.trim().slice(0, MAX_TABLE_ACTION_REASON), expectedBackAt: at.toISOString() },
    `维修：${reason.trim()}`,
  );
  if (r) c.say(`${t.name} 设为维修中`, `${reason.trim()}，预计 ${formatDateTime(at.toISOString())} 恢复；修好了按 F8 选「恢复使用」`, t.id);
}

/** 桌台历史：最近的在上面，数字键选一条写进「刚刚」 */
export async function histFlow(c: FlowCtx, t: Tile) {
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
