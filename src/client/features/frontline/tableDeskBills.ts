/**
 * 8.3.25 桌台新版照旧版补的（docs/FRONTLINE_TABLES.md 第 7 节）：挂账中的单、拼台的另一张单、横幅「去处理」回到哪一桌、
 * 这一页认哪几笔「结果待确认」、单道菜的标记、结账时每桌的服务费 / 房费 / 低消说明、合并结账敲的桌号、券。
 * 纯逻辑（不依赖 React），tests/frontline-tables-merge.test.ts 直接测；接口、请求内容、金额都照旧版（TablesTab.tsx、TableParked.tsx、
 * TableCheckoutDialog.tsx、DishFlags.tsx）。
 */
import type { CheckoutCouponOption } from '@shared/coupons';
import { MAX_TABLES_PER_CHECKOUT, type PendingDish, type TableCheckoutPreview, type TableSessionBrief, type TableSessionDetail } from '@shared/dining';
import { formatYuan } from '@shared/money';
import { serviceFeeText } from '@shared/table-charges';
import type { FrontdeskPendingOp } from '../frontdesk/pending';
import { markIds } from './tableDeskAddons';
import { asTagCode, guestOf, matchTable, type Tile } from './tableDeskModel';

/** 转挂账、还没结的单（GET /api/dining/tables/parked，旧版「挂账中」同一个接口） */
export interface ParkedBill {
  id: number;
  sessionNo: string;
  /** 餐厅第 4 批起带上：原来那张桌（待清台的包房上按 F8 撤销结单用） */
  tableId?: number;
  tableName: string;
  guestLabel: string;
  memberName: string | null;
  amount: number;
  parkedAt: string;
  parkedByName: string;
  reason: string;
  /** 餐厅第 4 批：close 是包房结单（标「已结单」，客人还要加菜按 F8「撤销结单」）；park 是转挂账 */
  parkKind?: 'park' | 'close';
}
export const PARKED_KEY = ['dining', 'tables-parked'] as const;

/** 选中的是哪张单：桌上的主单（null）、同一张桌拼台的另一张（shared）、转挂账的（parked，桌台已经空出来了） */
export type BillPick = { kind: 'shared' | 'parked'; sessionId: number } | null;

/** 明细 → 看板上一桌的样子（有效明细几行、还没上几份、最早一道没出餐的菜几点下的） */
export function briefOf(d: TableSessionDetail): TableSessionBrief {
  const waiting = d.pending.filter((p) => !p.hold && (p.status === 'queued' || p.status === 'cooking')).map((p) => p.createdAt);
  return {
    id: d.id,
    sessionNo: d.sessionNo,
    tableId: d.tableId,
    guests: d.guests,
    guestLabel: d.guestLabel,
    memberId: d.member?.id ?? null,
    memberName: d.member?.name ?? null,
    openedAt: d.openedAt,
    openedByName: d.openedByName,
    amount: d.amount,
    lineCount: d.lines.filter((l) => l.status === 'active').length,
    pendingDishes: d.pending.reduce((n, p) => n + Math.max(0, p.quantity - (p.servedQty ?? 0)), 0),
    mergedInto: d.mergedInto?.sessionId ?? null,
    oldestWaitingAt: waiting.length ? waiting.sort()[0]! : null,
  };
}

/** 明细还没取到时先用的：看板上拼台那一张、挂账列表那一行给的几样 */
export const roughBrief = (r: { id: number; sessionNo: string; guestLabel: string; amount: number }, tableId: number, more: Partial<TableSessionBrief> = {}): TableSessionBrief => ({
  id: r.id,
  sessionNo: r.sessionNo,
  tableId,
  guests: 0,
  guestLabel: r.guestLabel,
  memberId: null,
  memberName: null,
  openedAt: new Date(0).toISOString(),
  openedByName: '',
  amount: r.amount,
  lineCount: r.amount > 0 ? 1 : 0,
  pendingDishes: 0,
  mergedInto: null,
  oldestWaitingAt: null,
  ...more,
});

/**
 * 选中的那张单当成一张桌：主单就是看板上那一桌；拼台的另一张换上它的开台；挂账的照它原来那张桌（区域、座位）但桌台不算它的
 * （d 是这张单的明细，取到了就按明细算）。选的单不在了为 null：拼台的不拿同桌另一拨的单顶上（接着加菜、结账会做到别人账上，
 * 内测复盘 2027-01-01）；它自己成了主单的照跟，整桌都没单了的就是这张空桌
 */
export function billTile(base: Tile | null, pick: BillPick, parked: readonly ParkedBill[], tables: readonly Tile[], d: TableSessionDetail | null): Tile | null {
  if (!pick) return base;
  const fresh = d && d.id === pick.sessionId ? briefOf(d) : null;
  if (pick.kind === 'shared') {
    const row = base?.shared?.find((x) => x.id === pick.sessionId);
    if (!base || !row) return base?.session && base.session.id !== pick.sessionId ? null : base;
    return { ...base, session: fresh ?? roughBrief(row, base.id, { guests: row.guests }) };
  }
  const row = parked.find((x) => x.id === pick.sessionId);
  if (!row) return null;
  const at = tables.find((t) => (fresh ? t.id === fresh.tableId : t.name === row.tableName));
  const table: Tile = at ?? {
    id: fresh?.tableId ?? 0,
    name: row.tableName,
    area: d?.area ?? '',
    seats: 0,
    sortOrder: 0,
    active: false,
    state: 'available',
    maintenanceReason: null,
    maintenanceUntil: null,
    stateSince: null,
    session: null,
  };
  return { ...table, shared: [], session: fresh ?? roughBrief(row, table.id, { memberName: row.memberName }) };
}

/**
 * 看板变了以后选中的还是不是那一张单（内测复盘，2027-01-01）：was 是选着主单时它是哪次开台（没有为 null）。
 * 返回接着选哪张（主单为 null；换了位置的跟着它走）；它结了、撤了、转走了、桌上坐着另一拨，为 'gone'：谁也不选，要人再选一次
 */
export function keepBill(t: Tile, pick: BillPick, was: number | null): BillPick | 'gone' {
  const sid = pick?.sessionId ?? was;
  if (sid === null || !t.session || t.session.id === sid) return null;
  if (!t.shared?.some((x) => x.id === sid)) return 'gone';
  return pick ?? { kind: 'shared', sessionId: sid };
}

/** 同一张桌上的几张单（拼台）：主单在前；只有一张的不用切 */
export function sameTableBills(t: Tile | null): { id: number; label: string; amount: number; sessionNo: string; main: boolean }[] {
  if (!t?.session) return [];
  return [
    { id: t.session.id, label: guestOf(t.session), amount: t.session.amount, sessionNo: t.session.sessionNo, main: true },
    ...(t.shared ?? []).map((x) => ({ id: x.id, label: x.guestLabel || x.sessionNo, amount: x.amount, sessionNo: x.sessionNo, main: false })),
  ];
}

/**
 * 结完账这几张桌接下来怎么办（settled 是这次结掉的几次开台）。拼台的桌还有别的单没结：客人还坐着，按 F9 清台会被拒，
 * 写清还有几拨、哪几拨（试营业前排查，2026-12-31：原来照样写「收拾好按 F9 清台」）；都结完的才叫他收拾。挂账的单不占桌，不写
 */
export function afterSettled(tables: readonly Tile[], settled: readonly number[], clearAfterCheckout: boolean | undefined): string {
  const here = tables.map((t) => ({ name: t.name, bills: sameTableBills(t) })).filter((t) => t.bills.some((b) => settled.includes(b.id)));
  const rest = here.map((t) => ({ name: t.name, left: t.bills.filter((b) => !settled.includes(b.id)) })).filter((t) => t.left.length > 0);
  const clean = clearAfterCheckout !== false;
  const still = rest
    .map((t) => `${t.name} 拼台还有 ${t.left.length} 拨没结（${t.left.map((b) => `${b.label} ${formatYuan(b.amount)}`).join('、')}）：都结完${clean ? '、收拾好再按 F9 清台' : '，桌台才空出来'}。`)
    .join('');
  if (here.length === rest.length) return still;
  const done = rest.length
    ? here
        .filter((t) => !rest.some((r) => r.name === t.name))
        .map((t) => t.name)
        .join('、')
    : '';
  return `${clean ? `${done ? `${done} ` : '桌子'}转「待清台」，收拾好按 F9 清台。` : `${done ? `${done} ` : '桌台'}空出来了。`}${still}`;
}

/** 一次开台是哪张桌（看板上的主单、拼台的另一张、挂账的）：「结果待确认」写「桌 A01」 */
export function sessionTableName(tables: readonly Tile[], parked: readonly ParkedBill[], sid: number): string | null {
  return tables.find((t) => t.session?.id === sid || t.shared?.some((x) => x.id === sid))?.name ?? parked.find((p) => p.id === sid)?.tableName ?? null;
}

// ───────────── 结果待确认：这一页认哪几笔、横幅「去处理」回到哪 ─────────────

/** 桌台页处理的五类（D5：横幅带 ?resume= 进来，新版都认得；桌台点单回点单页） */
export const TABLE_RESUME_TYPES = ['table_open', 'table_checkout', 'table_state', 'table_merge', 'table_return'] as const;
export type TableResumeType = (typeof TABLE_RESUME_TYPES)[number];
/** 横幅「去处理」带来的：哪一类、桌台（开台、改状态）、开台（结账、并台、返台） */
export type ResumeHint = { type: TableResumeType; t: number | null; s: number | null };

export function resumeHintOf(params: URLSearchParams): ResumeHint | null {
  const type = params.get('resume');
  if (!type || !(TABLE_RESUME_TYPES as readonly string[]).includes(type)) return null;
  return { type: type as TableResumeType, t: Number(params.get('t')) || null, s: Number(params.get('s')) || null };
}

const byTable = (type: string) => type === 'table_open' || type === 'table_state';
/** 这一笔是不是横幅说的那一笔（同一类、同一张桌 / 同一次开台） */
export const matchesHint = (p: FrontdeskPendingOp, h: ResumeHint) => p.type === h.type && (byTable(h.type) ? h.t !== null && p.tableId === h.t : h.s !== null && !!p.sessionIds?.includes(h.s));

/**
 * 这一页先处理哪一笔没收到结果的：横幅「去处理」点的那一笔（桌不在看板上也认，例如已结账的单返台）；
 * 不然是看板上的桌、拼台的单、挂账的单上的开台、清台 / 维修 / 恢复、并台 / 拆台、结账、返台（按桌号「桌 A01」也认，旧版记的照样认）
 */
export function pendingOnPage(all: readonly FrontdeskPendingOp[], tables: readonly Tile[], parked: readonly ParkedBill[], hint: ResumeHint | null): FrontdeskPendingOp | null {
  const hinted = hint ? all.find((p) => matchesHint(p, hint)) : undefined;
  if (hinted) return hinted;
  const ids = new Set(tables.map((t) => t.id));
  const names = new Set(tables.map((t) => `桌 ${t.name}`));
  const sids = new Set([...tables.flatMap((t) => (t.session ? [t.session.id, ...(t.shared ?? []).map((x) => x.id)] : [])), ...parked.map((p) => p.id)]);
  return (
    all.find((p) =>
      byTable(p.type)
        ? p.tableId != null && ids.has(p.tableId)
        : (p.type === 'table_merge' || p.type === 'table_checkout' || p.type === 'table_return') && (!!p.sessionIds?.some((id) => sids.has(id)) || p.tagCodes.some((c) => names.has(c))),
    ) ?? null
  );
}

/** 横幅「去处理」进来选中哪一桌、哪张单（找不到为 null：照样打开右下的处理，只是不选桌） */
export function resumeTarget(h: ResumeHint, tables: readonly Tile[], parked: readonly ParkedBill[], all: readonly FrontdeskPendingOp[]): { tableId: number | null; bill: BillPick } | null {
  if (byTable(h.type)) return h.t && tables.some((x) => x.id === h.t) ? { tableId: h.t, bill: null } : null;
  if (!h.s) return null;
  const open = billTarget(h.s, tables, parked);
  if (open) return open;
  // 已结账的单返台（那张桌待清台、看板上没有这次开台）：按待确认记的「桌 A01」找
  const op = all.find((p) => matchesHint(p, h));
  const named = op ? tables.find((x) => op.tagCodes.includes(`桌 ${x.name}`)) : undefined;
  return named ? { tableId: named.id, bill: null } : null;
}

/** 没结的单在哪：自己那桌、拼台的另一张、挂账中的；都不在为 null */
function billTarget(sid: number, tables: readonly Tile[], parked: readonly ParkedBill[]): ReturnType<typeof resumeTarget> {
  const main = tables.find((x) => x.session?.id === sid);
  if (main) return { tableId: main.id, bill: null };
  const host = tables.find((x) => x.shared?.some((y) => y.id === sid));
  if (host) return { tableId: host.id, bill: { kind: 'shared', sessionId: sid } };
  return parked.some((p) => p.id === sid) ? { tableId: null, bill: { kind: 'parked', sessionId: sid } } : null;
}

/** 收银台跳过来的 ?bill=开台号、?pick=桌台号 选中哪一桌、哪张单；并进别桌的选主台（在那边一起结） */
export function jumpTarget(params: URLSearchParams, tables: readonly Tile[], parked: readonly ParkedBill[]): ReturnType<typeof resumeTarget> {
  const sid = Number(params.get('bill')) || 0;
  if (!sid) {
    const id = Number(params.get('pick')) || 0;
    return tables.some((x) => x.id === id) ? { tableId: id, bill: null } : null;
  }
  const into = tables.find((x) => x.session?.id === sid)?.session?.mergedInto;
  return billTarget(into ?? sid, tables, parked);
}

/** 点单页「客人坐哪桌」去开台时带来的手牌（?pick=桌台号&tag=手牌）：开这张桌问主牌时先填好 */
export interface CarriedTag {
  tableId: number;
  tag: string;
}
export function carriedTag(params: URLSearchParams, at: ReturnType<typeof resumeTarget>): CarriedTag | null {
  const tag = asTagCode(params.get('tag') ?? '');
  return tag && at?.tableId ? { tableId: at.tableId, tag } : null;
}

// ───────────── 单道菜的标记（照旧版 DishFlags.tsx） ─────────────

export type MarkPatch = { hold?: boolean; urgent?: boolean; takeaway?: boolean };
export interface MarkOption {
  label: string;
  sub: string;
  ids: number[];
  patch: MarkPatch;
  /** 改成了以后「刚刚」写的（照旧版的提示） */
  done: string;
  /** 包房套餐里单独出的一道（2026-12-12，RS4）：选了再问是哪一道，ids 是能标的子项单 */
  parts?: true;
}

/**
 * 选中这道菜能改的标记：还没开始做的能等叫 / 起菜，没出餐的能加急 / 取消加急，都能打包 / 不打包；套餐里单独出的还有没开始做的，
 * 能其中一道等叫 / 起菜；这张单还没开始做的有两道以上时，整单等叫（都在等叫时是整单起菜）。只是标记，不动金额。
 * addons 是挂在这道菜上、还没上的加料：标记跟着主菜一起改（试营业前排查，2026-12-31：原来只改主菜，起了菜加料还在等叫）
 */
export function markOptions(p: PendingDish | undefined, pending: readonly PendingDish[], addons: readonly PendingDish[] = []): MarkOption[] {
  const out: MarkOption[] = [];
  if (p) {
    const mark = (label: string, sub: string, patch: MarkPatch, done: string) => out.push({ label, sub, ids: markIds(p, addons, patch), patch, done: `${p.name} ${done}` });
    if (p.status === 'queued') {
      if (p.hold) mark('起菜', '去掉等叫，厨房开始做', { hold: false }, '已起菜');
      else mark('等叫', '先不做，客人叫了再按 F2 起菜', { hold: true }, '等叫');
    }
    if (p.status !== 'done') mark(p.urgent ? '取消加急' : '加急', '厨房屏上标出来', { urgent: !p.urgent }, p.urgent ? '取消加急' : '加急');
    mark(p.takeaway ? '不打包' : '打包', '出品时装打包盒', { takeaway: !p.takeaway }, p.takeaway ? '不打包' : '打包');
    // 套餐里单独出的那几道（包房套餐的每一道、普通套餐在别的档口的）：一道道等叫 / 起菜
    const waiting = (p.parts ?? []).filter((x) => x.status === 'queued');
    if (waiting.length) out.push({ label: '套餐里的一道：等叫 / 起菜', sub: `单独出的还有 ${waiting.length} 道没开始做，其余照常`, ids: waiting.map((x) => x.id), patch: {}, parts: true, done: '' });
  }
  const queued = pending.filter((x) => x.status === 'queued');
  if (queued.length >= 2) {
    const allHeld = queued.every((x) => x.hold);
    out.push({
      label: allHeld ? '整单起菜' : '整单等叫',
      sub: `这张单还没开始做的 ${queued.length} 道`,
      ids: queued.map((x) => x.id),
      patch: { hold: !allHeld },
      done: allHeld ? '整单起菜' : '整单等叫',
    });
  }
  return out;
}

// ───────────── 结账：每桌的服务费、房费、低消；合并结账；券 ─────────────

/** 结账核对里每桌一行：菜钱、服务费 n%（按没赠送、没退的菜算）、房费（房型，只收房费）、低消 / 中消多少、还差多少（照旧版 TableReview） */
export function chargeLines(pv: Pick<TableCheckoutPreview, 'sessions'>): string[] {
  return pv.sessions.map((s) => {
    const c = s.charge;
    const parts = [`菜 ${formatYuan(s.amount)}`];
    if (c.serviceFee > 0) parts.push(`${serviceFeeText(c.serviceFeeBp)}（按没赠送、没退的菜算）${formatYuan(c.serviceFee)}`);
    if (c.roomFee > 0) parts.push(`房费${c.roomTypeName ? `（${c.roomTypeName}，只收房费）` : ''} ${formatYuan(c.roomFee)}`);
    if (c.minSpend > 0)
      parts.push(
        `${c.roomTypeName ? `${c.roomTypeName} · ` : ''}${c.minSpendFrom === 'mid' ? '中消' : '低消'} ${formatYuan(c.minSpend)}${c.shortfall > 0 ? `，还差 ${formatYuan(c.shortfall)}` : '，已达到'}`,
      );
    return `${s.tableName}${s.mergedInto !== null ? '（并台）' : ''}：${parts.join(' · ')}`;
  });
}

/** 不在桌台结账的桌：自助桌不收钱，平板手牌开的台菜在客人手牌上；别的为 null */
export const noBillReason = (t: Tile): string | null => (t.session?.kind === 'buffet' ? '是自助桌，不用结账' : t.session?.kind === 'tag' ? '是平板开的台，菜记在客人手牌上、离店时在前台一起结' : null);

/**
 * 合并结账敲的几张桌（空格、逗号、顿号、加号隔开）：要在用餐，连发起的那桌一次最多 10 桌（各区现在都在桌台结账，不分区）；
 * 并入别桌的附台照选（结账核对会把一组都带上）。返回要一起结的开台号，或第一处不对的
 */
export function pickTables(raw: string, tables: readonly Tile[], self: Tile): { ids: number[]; problem: string | null } {
  const words = raw.split(/[\s,，、+＋]+/).filter(Boolean);
  if (!words.length) return { ids: [], problem: '敲要一起结的桌号' };
  const ids: number[] = [];
  for (const w of words) {
    const t = matchTable(w, tables);
    if (!t) return { ids: [], problem: `没有「${w}」这张桌` };
    if (t.id === self.id || (t.session && t.session.id === self.session?.id)) continue;
    if (!t.session) return { ids: [], problem: `${t.name} 没有在用餐` };
    const why = noBillReason(t);
    if (why) return { ids: [], problem: `${t.name} ${why}` };
    if (!ids.includes(t.session.id)) ids.push(t.session.id);
  }
  if (!ids.length) return { ids: [], problem: `敲另外几桌（不用敲 ${self.name}）` };
  if (ids.length + 1 > MAX_TABLES_PER_CHECKOUT) return { ids: [], problem: `一次最多结 ${MAX_TABLES_PER_CHECKOUT} 桌` };
  return { ids, problem: null };
}

/** 用券那一问的一项：能用的在前；不能用的写原因（照柚子收款区的券） */
export function couponChoices(list: readonly CheckoutCouponOption[]): { label: string; sub: string; value: string }[] {
  return [...list]
    .sort((a, b) => Number(b.usable) - Number(a.usable))
    .map((c) => ({
      label: c.templateName,
      sub: c.usable ? `抵 ${formatYuan(c.amount)} · ${c.memberName ? `会员 ${c.memberName}` : '无记名'} · 到 ${c.validTo}` : `不能用：${c.reason ?? '这张券现在不能用'}`,
      value: c.code,
    }));
}
