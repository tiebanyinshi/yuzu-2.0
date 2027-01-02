/**
 * 收银台改版 ⑤b（店主 2026-12-07 CX30–CX37，docs/CASHIER_REVAMP.md 第 11 节）：外出在收银台。
 *
 *   · CX30 发卡台的「外出 / 返回」跳到这里（`?v=来访&do=away`）：打开那张手牌就直接进锁牌外出那一问，锁着的就是解锁那一问；
 *   · CX31 外出清单：人数，有超时的变红；每行能打开手牌、点「回来」解锁。外出改版第二版（AW8）起常驻左栏「风险」旁的「外出」，要处理的排前面
 *     （CashierDeskAwayList.tsx 的 AwaySideList），右上角的按钮与盖住中栏的清单去掉；中栏只在看「外出记录」（AW11，按营业日、能导出）时打开；
 *   · CX32 几个人一起外出：时长选一次；预付「滴一张付一张」——各张此刻的应付加起来一次收，按张各记一笔；
 *   · 外出改版第一版（店主 2026-12-13 AW2–AW7，docs/CASHIER_REVAMP.md 第 16 节）：打开手牌按 F2 就是外出——一行写「不限时 · 手牌放前台 · 应收 ¥x」，
 *     回车进收款区收预付（「收钱方式跟收银一样就行」：扫码、现金找零、POS 机、微信、支付宝，几种合着收），收齐了锁牌；数字键改放哪，
 *     或「不收预付，只锁牌」。店主 2026-12-14（AW18）：「限时 1–4 小时」「改成不限时」几个选项去掉，F2 锁的都是不限时。照 CX78 按勾选：勾上几张按 F2 一次锁、一次收（AW6，「几人一起外出」一张张滴牌的问法去掉了）。
 *     锁着的按 F2 → 回车解锁（AW7）。会员储值也在收款区里收（AW4，细节 AW19 待确认）：会员卡只付会员自己那张手牌的，别人的换别的方式付；
 *   · CX34 限时外出到点不自动解锁：每分钟的任务通知值班经理一次；AW9 起和浴票超时一样标红、写清原因（parts.tsx，原来变橙）；
 *   · CX35 锁的时候问手牌放在哪（保管位置），锁完打一张保管条（/print/away/…）；
 *   · CX37 超时提醒按浴票：值班经理（前台更正）能「取消本次提醒」，写原因，下一张浴票开始时照旧提醒。
 *   · 外出改版第三版（店主 2026-12-13 AW12–AW16，docs/CASHIER_REVAMP.md 第 18 节）：锁着牌外出、满一张浴票没回来的标红「外出满 24 小时 · 待处理」，
 *     左栏那一行人手三选一——锁单（有结账权限的；锁单就算处理了这一张，门票照常计时，下一张浴票再提醒）、结单（打开手牌直接进收款）、
 *     取消提醒（值班经理写原因，同 CX37）。
 * 状态在这里（左栏外出开没开、外出记录看哪一天、取消提醒的「结果待确认」）；CashierDeskPage 只接线。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { AWAY_KEEP_AT_DEFAULT, AWAY_KEEP_AT_MAX, awayDueMinutes, awayTicketLabel, type AwayHistory, type AwayHistoryItem, type AwayList, type AwayListItem } from '@shared/away-lock';
import type { BoardTag, VisitBatchItem, VisitDetail } from '@shared/frontdesk';
import { BATH_TICKET_HOURS, overstayOf } from '@shared/frontdesk-risk';
import { HANDLE_PERMISSION } from '@shared/guest-pending';
import { formatYuan } from '@shared/money';
import type { WalletAuth } from '@shared/wallet-proof';
import { api } from '../../lib/api';
import type { useCan } from '../../lib/session';
import type { useToast } from '../../components/Toast';
import { pendingFor, useFrontdeskOp, type FrontdeskPendingOp } from '../frontdesk/pending';
import type { PaymentBody, PayMember, WalletHint } from '../frontdesk/payments';
import { formatDate, formatDateTime, formatTime } from '../../lib/utils';
import { batchedVisit, fk, stayMinutes, stayText, useVisitsBatch } from '../frontdesk/queries';
import { FRONTLINE_PATHS } from './frontlinePaths';
import type { Ask, Mate } from './cashierDeskModel';
import { withPins } from './deskMember';
import { awayPaymentsOf, tendersText } from './cashierDeskTeamLeave';
import { useVisitOp } from './visitOps';
import { autoFocusField } from '../../lib/keysMode';

/** 详情重取可能比下一次 F2 慢。服务端确认后先清同一把锁，保留后来更新的账单和新锁。 */
export function applyAwayUnlock(qc: QueryClient, visitId: number, lockId: number, result: VisitDetail) {
  if (result.id !== visitId || result.status !== 'open' || result.awayLock !== null || result.awaySince !== null) return;
  const key = fk.visit(visitId);
  // 直接放：只清这一把锁，别的照屏上的；调它的两处都接着重取这张牌
  qc.setQueryData<VisitDetail>(key, (current) => {
    // 在同组换牌时，屏上可能只有批量查询的占位详情。此时用解锁回包补齐这张牌。
    const shown = current ?? (qc.getQueryCache().find({ queryKey: key, exact: true })?.isActive() ? batchedVisit(qc, visitId) : undefined);
    if (shown?.id !== visitId || shown.status !== 'open' || shown.awayLock?.id !== lockId) return undefined;
    return current ? { ...current, awayLock: null, awaySince: null } : result;
  });
}

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;

/** 地址上带这个（`do=away`）：打开那张手牌就进锁牌外出那一问（CX30，发卡台跳过来） */
const AWAY_DO = 'away';
export const awayDeskLink = (visitId: number) => `${FRONTLINE_PATHS.cashier}?v=${visitId}&do=${AWAY_DO}`;

/**
 * 发卡台客人卡「外出 / 返回」（CX30）：外出、返回都去收银台（锁牌外出 / 解锁）；
 * 只有升级前只标了外出、没锁牌的那几位（awaySince 有、没锁着）在发卡台点返回，清掉外出标记
 */
export function issueDeskAwayAct(x: Pick<VisitDetail, 'awaySince' | 'awayLock'>): 'cashier' | 'legacy_return' {
  return x.awaySince && !x.awayLock ? 'legacy_return' : 'cashier';
}

/** 锁多久的说法：「不限时」「1 小时」「1 小时半」「30 分钟」 */
export const awayMinutesLabel = (m: number | null) => (m === null ? '不限时' : m % 60 === 0 ? `${m / 60} 小时` : m > 60 ? `${Math.floor(m / 60)} 小时半` : `${m} 分钟`);

/** 外出改版（AW3、AW6）：这次要锁的几张、各张此刻应收（页面看到的，服务端锁里重算核对）、锁多久、手牌放哪 */
export interface AwayPlan {
  items: { visitId: number; tagCode: string; amount: number }[];
  total: number;
  /** 分钟；null = 不限时 */
  minutes: number | null;
  keepAt: string;
}
export const awayCodes = (p: Pick<AwayPlan, 'items'>) => p.items.map((i) => i.tagCode);
/** 「不限时 · 手牌放前台」 */
export const awayPlanLine = (p: Pick<AwayPlan, 'minutes' | 'keepAt'>) => `${awayMinutesLabel(p.minutes)} · 手牌放${p.keepAt}`;
const whoOf = (codes: readonly string[]) => (codes.length > 1 ? `${codes.length} 张手牌（${codes.join('、')}）` : `手牌 ${codes[0] ?? ''}`);

/**
 * AW6：F2 锁哪几张——照 CX78 按勾选（勾上的、没办团员先离场的）；一张都没勾就是开着的这张
 */
export function awayTargetsOf(v: { id: number; tag: { code: string } }, mates: readonly Mate[], payIds: readonly number[]): { visitId: number; tagCode: string }[] {
  const picked = mates.filter((m) => payIds.includes(m.visitId) && !m.teamLeft);
  return picked.length ? picked.map((m) => ({ visitId: m.visitId, tagCode: m.tagCode })) : [{ visitId: v.id, tagCode: v.tag.code }];
}

/** AW3、AW19：外出收预付在收款区里灰着的两种（港元、挂账）写的原因 */
const AWAY_OFF_TEXT = '外出收预付收扫码、现金、会员卡、POS 机、微信、支付宝；港元、挂账结账时再用';
export const AWAY_PAY_OFF = { hkd: AWAY_OFF_TEXT, account: AWAY_OFF_TEXT };
/** AW19：收款明细里选会员时写的规矩 */
export const AWAY_WALLET_HINT: WalletHint = { none: '这几张手牌上没有会员。', rule: '会员卡只付会员自己那张手牌的，别人的换别的方式付' };

/**
 * AW19：外出收预付能刷的卡——这几张手牌上的会员，最多付他自己那张的应收（payCap）。余额、各批取手牌详情里卡里此刻真剩下的：
 * 结账核对给的余额把押着的储值预付加了回去（结账时会退），外出时不退，照它算第二次外出就对不上。额度同理取 quotaHeld。
 * 手牌详情没取齐为 null（不能当成没有会员）
 */
export function awayMembersOf(plan: Pick<AwayPlan, 'items'> | null, visits: readonly VisitBatchItem[] | undefined): PayMember[] | null {
  if (!plan) return null;
  const out: PayMember[] = [];
  for (const i of plan.items) {
    const v = visits?.find((x) => x.id === i.visitId);
    if (!v) return null;
    if (!v.member) continue;
    const { id, memberNo, name, status, principalBalance, bonusBalance, lots = null } = v.member;
    out.push({ id, memberNo, name, status, principalBalance, bonusBalance, lots, spendQuota: v.memberAvailable?.quotaHeld ?? null, payCap: i.amount });
  }
  return out;
}

/** 外出收预付时收款区的「应收」：只这几张此刻的应收，不带会员价、券、抹零、服务费（这些结账时再算） */
export function awayPayRows(plan: AwayPlan | null) {
  return plan ? { total: plan.total, coupons: null, memberDiscount: null, countCard: null, roundOff: null, serviceFee: null, extra: 0 } : {};
}

/**
 * 服务端回 PREPAY_CHANGED（锁里重算的各张应收与页面看到的对不上）时带回的 details.dues，换成新的 plan；
 * 认不出、或换了哪几张的回 null（那就退出收款重新按 F2）
 */
export function awayPlanWithDues(plan: AwayPlan, details: Record<string, unknown> | undefined): AwayPlan | null {
  const dues = details?.dues;
  if (!Array.isArray(dues)) return null;
  const byId = new Map<number, number>();
  for (const d of dues as unknown[]) {
    const x = d as { visitId?: unknown; amount?: unknown };
    if (typeof x.visitId !== 'number' || typeof x.amount !== 'number' || !Number.isInteger(x.amount) || x.amount < 0) return null;
    byId.set(x.visitId, x.amount);
  }
  if (byId.size !== plan.items.length || plan.items.some((i) => !byId.has(i.visitId))) return null;
  const items = plan.items.map((i) => ({ ...i, amount: byId.get(i.visitId) ?? 0 }));
  return { ...plan, items, total: items.reduce((n, i) => n + i.amount, 0) };
}

/**
 * Codex 审查 #534 P1：要锁的这几张上还有没结果的外出（断网、超时，或正在发）时回那一张的牌号，不能再进收款区——
 * 不然客人又扫一次码、钱又收一次，提交时才被「结果待确认」拦下（AGENTS.md「结果待确认」：先查回或确认作废）
 */
export function awayPendingOf(pending: readonly FrontdeskPendingOp[], targets: readonly { visitId: number; tagCode: string }[]): string | null {
  return targets.find((t) => pendingFor([...pending], 'tag_away_lock', t.visitId))?.tagCode ?? null;
}

/** 外出收完以后结账区那一块（下一位 / Esc 清掉） */
export interface AwayDone {
  codes: string[];
  visitIds: number[];
  /** 这次收的预付（不收预付的是 0） */
  paid: number;
  /** 其中从会员卡扣了多少（AW19） */
  card: number;
  change: number;
  minutes: number | null;
  keepAt: string;
}

/** 锁好以后结账区写的两句：收了多少预付、预付最后怎么办（会员卡付的不抵：结账时退回原卡，再按那时的应收收，AW19） */
export function awayDoneText(d: Pick<AwayDone, 'paid' | 'card' | 'change'>): { paid: string; later: string } {
  if (d.paid <= 0) return { paid: '没收预付', later: '' };
  const [all, some] = [d.card === d.paid, d.card > 0 && d.card < d.paid];
  return {
    paid: `已收预付${all ? ' · 从会员卡扣' : some ? `（其中会员卡 ${formatYuan(d.card)}）` : ''}${d.change > 0 ? ` · 找零 ${formatYuan(d.change)}` : ''}`,
    later: all ? '；结账时先退回会员卡，再按那时的应收收' : some ? '；会员卡付的结账时先退回卡里再收，别的结账时抵' : '，预付结账时抵',
  };
}

/**
 * 外出改版（AW5、AW6）：F2 那一问——一行写这几张、时长、放哪、应收；回车（第一项）进收款区收预付（会员卡也在那里收，AW19），数字键选不收预付、改放哪。
 * 时长都是不限时（AW18 去掉了限时几档）。改了放哪再问一次。返回选的是哪种与定好的放哪；Esc 回 null
 */
export async function askAwayPlan(askFor: AskFor, o: { items: AwayPlan['items'] }): Promise<{ how: 'pay' | 'none'; plan: AwayPlan } | null> {
  const total = o.items.reduce((n, i) => n + i.amount, 0);
  const codes = o.items.map((i) => i.tagCode);
  const minutes = null;
  let keepAt: string = AWAY_KEEP_AT_DEFAULT;
  for (;;) {
    const due =
      total <= 0 ? '此刻没有要收的' : o.items.length > 1 ? `应收合计 ${formatYuan(total)}（${o.items.map((i) => `${i.tagCode} ${formatYuan(i.amount)}`).join('、')}）` : `应收 ${formatYuan(total)}`;
    const r = await askFor({
      title: '外出',
      prompt: `${whoOf(codes)}：${awayPlanLine({ minutes, keepAt })} · ${due}。锁着期间不能挂账，门票照常计时`,
      options: [
        total > 0
          ? { label: `收预付 ${formatYuan(total)}`, sub: '进收款区：扫码、现金、会员卡、POS 机、微信、支付宝，收齐了锁牌', value: 'pay' }
          : { label: '锁牌', sub: '此刻没有要收的，只锁牌', value: 'none' },
        ...(total > 0 ? [{ label: '不收预付，只锁牌', sub: '进日报「外出没收预付」', value: 'none' }] : []),
        { label: '改手牌放哪', sub: `现在放${keepAt}（打在保管条上）`, value: 'keep' },
      ],
    });
    if (!r) return null;
    if (r === 'pay' || r === 'none') return { how: r, plan: { items: o.items, total, minutes, keepAt } };
    if (r === 'keep') {
      const k = await askKeepAt(askFor, '外出', `${whoOf(codes)} `);
      if (k !== null) keepAt = k;
      continue;
    }
    return null;
  }
}

/** 问手牌放在哪（CX35）：直接回车 = 「前台」；回 null = 取消 */
export async function askKeepAt(askFor: AskFor, title: string, who: string): Promise<string | null> {
  const r = await askFor({ title, prompt: `${who}放在哪？（打在保管条上）直接回车 = ${AWAY_KEEP_AT_DEFAULT}`, placeholder: '例如 前台抽屉 3', fallback: AWAY_KEEP_AT_DEFAULT });
  if (r === null) return null;
  return (r.trim() || AWAY_KEEP_AT_DEFAULT).slice(0, AWAY_KEEP_AT_MAX);
}

/** 打保管条（80mm，CX35）：几张一起外出的打在一张上；弹窗被浏览器拦下回 false */
export function openAwaySlip(visitIds: readonly number[]): boolean {
  return !!window.open(`/print/away/${visitIds.join(',')}?auto=1`, '_blank', 'popup,width=420,height=760');
}

/** 锁完问一句要不要打保管条 */
export async function offerAwaySlip(askFor: AskFor, toast: ReturnType<typeof useToast>, title: string, visitIds: readonly number[]) {
  const r = await askFor({ title, prompt: '打一张保管条？', options: [{ label: '打保管条', sub: '80mm：牌号、放在哪、锁多久、预付，客人回来凭条取牌', value: 'print' }] });
  if (r === 'print' && !openAwaySlip(visitIds)) toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口' });
}

/** 外出满一张浴票、这一张还没处理（AW12）：满几小时、第几张；不满 24 小时或这一张处理过（取消提醒、外出时锁单）为 null */
export function awayTicketDue(r: { checkedInAt: string; overtimeDismissedHours?: number }, now: number) {
  const over = overstayOf(stayMinutes(r.checkedInAt, now), r.overtimeDismissedHours);
  return over && !over.dismissed ? over : null;
}

/** 外出没回来、在店又满一张浴票没处理的说法（AW12；前台体验 11 起写「在店满 24 小时 · 外出未归 · 待处理」，见 shared/away-lock） */
export { awayTicketLabel };

/** 时刻的写法：今天的只写「10:52」，不是今天的带月日「12/14 10:52」（在店几十个小时的只写钟点看不出是哪天） */
export const dayTime = (iso: string, now: number) => (formatDate(iso) === formatDate(new Date(now).toISOString()) ? formatTime(iso) : formatDateTime(iso));

/**
 * 外出的两种时长与提醒条件（前台体验 11，店主 2026-12-15）：左栏外出清单与手牌详情用同一套说法。
 *   · away：外出从哪一刻起、已经外出多久（从锁牌算）
 *   · stay：入场时刻、在店多久（从入场算，外出不停表——门票照常计时，CQ2）
 *   · rule：什么时候提醒——限时的过了「锁到」的时刻；在店每满 24 小时（一张浴票）人还没回来提醒一次，写明下一次是哪一刻、满几小时
 */
export function awayTimesOf(r: { checkedInAt: string; lockedAt: string; lockUntil: string | null }, now: number): { away: string; stay: string; rule: string } {
  const nextHours = (Math.floor(stayMinutes(r.checkedInAt, now) / (BATH_TICKET_HOURS * 60)) + 1) * BATH_TICKET_HOURS;
  const nextAt = new Date(new Date(r.checkedInAt).getTime() + nextHours * 3_600_000).toISOString();
  return {
    away: `外出 ${dayTime(r.lockedAt, now)} 起 · 已外出 ${stayText(r.lockedAt, now)}`,
    stay: `入场 ${dayTime(r.checkedInAt, now)} · 在店 ${stayText(r.checkedInAt, now)}（外出也算）`,
    rule: `提醒：${r.lockUntil ? `过了锁到的 ${dayTime(r.lockUntil, now)} 没回来；` : ''}在店每满 ${BATH_TICKET_HOURS} 小时还没回来提醒一次，下次 ${dayTime(nextAt, now)}（满 ${nextHours} 小时）`,
  };
}

/** 一位外出的客人有没有超时（按钮变红）：限时的到点了（CX34），或到了新的一张浴票、这一张的提醒没取消（CX37） */
export function awayOverdue(v: { checkedInAt: string; awayLockUntil?: string | null; overtimeDismissedHours?: number }, now: number): boolean {
  if (awayDueMinutes(v.awayLockUntil ?? null, now) !== null) return true;
  const o = overstayOf(stayMinutes(v.checkedInAt, now), v.overtimeDismissedHours);
  return !!o && !o.dismissed;
}

/**
 * 左栏外出一行要处理的原因（AW8、AW9：都标红、写清原因）：限时的到点了几分钟（通知过值班经理的写上），到了新的一张浴票、提醒没取消的
 */
export function awayAlerts(r: Pick<AwayListItem, 'lockUntil' | 'dueNotifiedAt' | 'checkedInAt' | 'overtimeDismissedHours'>, now: number): string[] {
  const due = awayDueMinutes(r.lockUntil, now);
  const over = awayTicketDue(r, now);
  return [...(due !== null ? [`外出到点 ${due} 分钟${r.dueNotifiedAt ? '，已通知值班经理' : ''}`] : []), ...(over ? [awayTicketLabel(over.hours)] : [])];
}

/** 左栏外出的先后（AW8）：要处理的排前面，其余照锁牌先后 */
export function awaySideRows(items: readonly AwayListItem[], now: number): { item: AwayListItem; alerts: string[] }[] {
  return items
    .map((item) => ({ item, alerts: awayAlerts(item, now) }))
    .sort((a, b) => Number(b.alerts.length > 0) - Number(a.alerts.length > 0) || Date.parse(a.item.lockedAt) - Date.parse(b.item.lockedAt) || a.item.lockId - b.item.lockId);
}

/** 外出记录一天的几个数：几次、收了几次预付合计多少、没收的几次、还锁着的几次 */
export function awayRecordsTotals(items: readonly AwayHistoryItem[]) {
  const paid = items.filter((r) => r.deposit);
  return {
    count: items.length,
    paidCount: paid.length,
    paidCents: paid.reduce((sum, r) => sum + r.deposit!.amount, 0),
    unpaidCount: items.length - paid.length,
    openCount: items.filter((r) => r.end === 'open').length,
  };
}

/** 外出清单按钮上的数（CX31）：此刻锁着的几位、其中超时的几位（照手牌板算，手牌板每 10 秒取一次） */
export function awaySummary(tags: readonly BoardTag[], now: number): { count: number; overdue: number } {
  let count = 0;
  let overdue = 0;
  for (const t of tags) {
    const v = t.visit;
    if (!v || !(v.awayLocked || v.awayLockUntil)) continue;
    count += 1;
    if (awayOverdue(v, now)) overdue += 1;
  }
  return { count, overdue };
}

/**
 * 外出改版 AW3：收款区里的「外出收预付」——F2 那一问选收预付进来（start），退出收款就清掉；
 * 收的时候应收变了（门票跳档、刚挂了一笔），服务端回 PREPAY_CHANGED 带各张新的应收：按新的数接着收，已登记的几笔留着展开给收银员核对
 */
export function useAwayPayPlan(o: {
  paying: boolean;
  setPaying: (x: boolean) => void;
  awayOp: VisitOp;
  toast: ReturnType<typeof useToast>;
  /** 清掉上一笔的收款状态（同开始结账） */
  reset: () => void;
  /** 应收变了：不再收齐就提交（autoSubmit）、展开已登记的几笔（setShowRows） */
  autoSubmit: { current: boolean };
  setShowRows: (x: boolean) => void;
  inputRef: { current: HTMLInputElement | null };
}) {
  const [plan, setPlan] = useState<AwayPlan | null>(null);
  useEffect(() => {
    if (!o.paying) setPlan(null);
  }, [o.paying]);
  // AW19：能刷的卡。跟着手牌详情重取（充了值、被拒了就是新的余额），应收变了最多付多少也跟着变
  const visits = useVisitsBatch(plan ? plan.items.map((i) => i.visitId) : [], plan !== null, { focusId: plan?.items[0]?.visitId ?? null });
  const members = useMemo(() => awayMembersOf(plan, visits.data), [plan, visits.data]);
  const st = o.awayOp.state;
  useEffect(() => {
    if (!plan || st.phase !== 'error' || st.code !== 'PREPAY_CHANGED') return;
    const next = awayPlanWithDues(plan, st.details);
    if (!next) return;
    setPlan(next);
    o.autoSubmit.current = false;
    o.setShowRows(true);
    o.toast({ tone: 'error', title: '应收变了', body: `按新的数接着收：${formatYuan(next.total)}（原来 ${formatYuan(plan.total)}）；多登记的那笔先删掉` });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st]);
  return {
    plan,
    /** 能刷的会员卡（AW19）；手牌详情还没取到为 null */
    members,
    /** 扫码记在要锁的这几张上；不是外出收预付为 null */
    visitIds: plan ? plan.items.map((i) => i.visitId) : null,
    /** F2 那一问选「收预付」：进收款区收这几张此刻的应收（不看结账的拦法），收齐了锁牌 */
    start: (p: AwayPlan) => {
      if (o.paying) return o.toast({ tone: 'info', title: '正在收款', body: '先 Esc 退出这一笔，再按 F2 外出' });
      if (o.awayOp.locked) return o.toast({ tone: 'error', title: '上一笔外出还没有结果', body: '先在顶上「结果待确认」里查回或确认作废，再按 F2；不要再收客人的钱' });
      o.reset();
      setPlan(p);
      o.setPaying(true);
      window.setTimeout(() => autoFocusField(o.inputRef.current), 30);
    },
  };
}

export const AWAY_LIST_KEY = ['frontdesk', 'away-locks'] as const;

/**
 * 发卡台带来的外出（`do=away`，CX30）此刻该做什么。原来手牌一打开就问，两种情形都问不出来、请求也用掉了（试营业前排查，2026-12-31）：
 * 冷打开时班次还没查完，被「正在查班次」挡掉；开过收银台的，账马上就有，打开的这张却要下一拍才勾上，刚发出去的询价被当成「换了勾选」作废。
 * 现在都落定了才问：wait 接着等；ask 问；closed 已经结过账；drop 等的时候打开了别的手牌，不问到别人头上
 */
export function awayWantStep(o: {
  /** 发卡台带来的是哪张来访；没有是 null */
  want: number | null;
  selectedId: number | null;
  v: Pick<VisitDetail, 'id' | 'awayLock'> | null;
  open: boolean;
  /** 打开的这张算滴过了（默认勾上，cashierDeskTeam.ts 的 useScannedTags） */
  ticked: boolean;
  shiftLoading: boolean;
  asking: boolean;
}): 'none' | 'wait' | 'ask' | 'closed' | 'drop' {
  if (o.want === null) return 'none';
  if (o.selectedId !== o.want) return 'drop';
  if (!o.v || o.v.id !== o.want) return 'wait';
  if (!o.open) return 'closed';
  if (!o.ticked || o.asking) return 'wait';
  return o.shiftLoading && !o.v.awayLock ? 'wait' : 'ask'; // 锁着的（客人回来）只解锁、不收钱，不等班次
}

/** 外出询价与收款互斥，取消时使当前请求失效。发卡台带来的外出还没问出来时也算（want） */
export function useAwayRequest(o: { selectedId: number | null; teamKey: string; payIds: number[]; open: boolean; paying: boolean; asking: boolean; toast: ReturnType<typeof useToast> }) {
  // F2 查应收还没弹出问题时，回车、F12 和结账按钮不能抢先收款。换牌、换勾选、离开页面都丢掉旧答复。
  const active = useRef<symbol | null>(null);
  const selection = o.payIds.join(',');
  useLayoutEffect(
    () => () => {
      active.current = null;
    },
    [o.selectedId, o.teamKey, selection, o.open, o.paying],
  );
  /** 按 Esc 取消的那一次；此刻开着的手牌（离开页面是 null）：作废的那一次要不要说一声看这两样 */
  const canceled = useRef<symbol | null>(null);
  const opened = useRef<number | null>(null);
  useLayoutEffect(() => {
    opened.current = o.selectedId;
    return () => {
      opened.current = null;
    };
  }, [o.selectedId]);
  // 发卡台带来的 do=away（CX30）：记下是哪一张，地址上的 do 马上去掉（只问一次）；真问出来、或说清楚为什么办不了才算用掉
  const [params, setParams] = useSearchParams();
  const doAway = params.get('do') === AWAY_DO;
  const [want, setWant] = useState<number | null>(null);
  useEffect(() => {
    if (!doAway) return;
    setWant(Number(params.get('v')) || null);
    const next = new URLSearchParams(params);
    next.delete('do');
    setParams(next, { replace: true });
  }, [doAway]);
  const wanting = doAway || (want !== null && want === o.selectedId);
  return {
    want,
    clearWant: () => setWant(null),
    pending: () => active.current !== null || wanting,
    cancel() {
      if (o.asking || (!active.current && !wanting)) return false;
      canceled.current = active.current;
      active.current = null;
      setWant(null);
      return true;
    },
    async run(visit: VisitDetail, request: (visit: VisitDetail, current: () => boolean, changed: () => void) => Promise<void>) {
      if (active.current || o.asking) return;
      const token = Symbol();
      active.current = token;
      // 还是这张牌，同行或勾选却刚变了：这一次作废，说一声再按（原来一声不吭）。换了手牌、按了 Esc 的不用说
      const changed = () => {
        if (canceled.current !== token && opened.current === visit.id) o.toast({ tone: 'info', title: `手牌 ${visit.tag.code} 的同行或勾选刚变了`, body: '外出没办，再按一次 F2' });
      };
      try {
        await request(visit, () => active.current === token, changed);
      } finally {
        if (active.current === token) active.current = null;
      }
    },
  };
}

/** 外出清单与外出那几条命令（CX30–CX32、CX37；AW8 左栏外出、AW11 外出记录） */
export function useCashierDeskAway(o: {
  v: VisitDetail | null;
  open: boolean;
  tags: BoardTag[];
  now: number;
  /** 手牌板这一次取回来的时刻：清单开着时跟着它重取，不另开定时取 */
  boardAt: number;
  askFor: AskFor;
  toast: ReturnType<typeof useToast>;
  can: ReturnType<typeof useCan>;
  staffName: string;
  refreshTeam: (ids: number[]) => void;
  awayOp: VisitOp;
  cmdAway: (x: VisitDetail) => Promise<void>;
  /** 发卡台带来的外出（useAwayRequest 的 want）、打开的这张勾上了没有、班次查完了没有、正不正在问别的：都落定了才问（awayWantStep） */
  want: { id: number | null; selectedId: number | null; ticked: boolean; shiftLoading: boolean; asking: boolean; clear: () => void };
  select: (id: number | null) => void;
  /** 左栏「风险」与「外出」只开一个（AW8） */
  setRiskOnly: (on: boolean) => void;
}) {
  const { askFor, toast } = o;
  const qc = useQueryClient();
  // 左栏外出（AW8）：开着时取外出清单，跟着手牌板重取，不另开定时取
  const [sideOpen, setSideOpen] = useState(false);
  const list = useQuery({ queryKey: AWAY_LIST_KEY, queryFn: () => api.get<AwayList>('/api/frontdesk/away-locks'), enabled: sideOpen, staleTime: 5_000 });
  useEffect(() => {
    if (sideOpen) void qc.invalidateQueries({ queryKey: AWAY_LIST_KEY });
  }, [sideOpen, o.boardAt]);
  // 外出记录（AW11）：在中栏打开；空串 = 本营业日（服务端按门店的营业日算）
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [recordsDate, setRecordsDate] = useState('');
  const records = useQuery({
    queryKey: [...AWAY_LIST_KEY, 'history', recordsDate],
    queryFn: () => api.get<AwayHistory>(`/api/frontdesk/away-locks/history${recordsDate ? `?date=${recordsDate}` : ''}`),
    enabled: recordsOpen,
  });
  const toggleSide = () => {
    const next = !sideOpen;
    setSideOpen(next);
    if (!next) return;
    o.setRiskOnly(false);
    if (o.v) o.select(null);
  };
  const dismissOp = useVisitOp('overtime_dismiss', o.v?.id ?? null, o.staffName);
  // 外出清单里点「回来」（不先打开那张手牌）：编号记着是哪张（visitIds），打开那张手牌时它的「解锁」也认这一笔
  const listBackOp = useVisitOp('tag_away_unlock', null, o.staffName);
  // 左栏外出里的「锁单」「取消提醒」（AW13、AW16，不先打开那张手牌）：同上，编号记着是哪张
  const listLockOp = useVisitOp('bill_lock', null, o.staffName);
  const listDismissOp = useVisitOp('overtime_dismiss', null, o.staffName);
  const summary = awaySummary(o.tags, o.now);
  // 打开了别的手牌（滴牌、点清单里的「打开」）：左栏回到这一组，外出记录收起、中栏回到明细
  useEffect(() => {
    setSideOpen(false);
    setRecordsOpen(false);
  }, [o.v?.id]);
  const after = (ids: number[]) => {
    o.refreshTeam(ids);
    void qc.invalidateQueries({ queryKey: AWAY_LIST_KEY });
  };

  const [params, setParams] = useSearchParams();
  // 发卡台带来的 do=away（CX30）：这张手牌打开、都落定了就进锁牌外出（锁着的进解锁）那一问，只问一次
  const wantStep = awayWantStep({ ...o.want, want: o.want.id, v: o.v, open: o.open });
  useEffect(() => {
    if (wantStep === 'none' || wantStep === 'wait') return;
    o.want.clear();
    if (wantStep === 'ask' && o.v) void o.cmdAway(o.v);
    else if (wantStep === 'closed' && o.v) toast({ tone: 'info', title: `${o.v.tag.code} 已经结过账了`, body: '不用再办外出' });
  }, [wantStep]);

  /** 外出清单「回来」（CX31）：解锁（接口同锁牌外出那一问里的解锁） */
  const back = async (x: Pick<AwayListItem, 'visitId' | 'tagCode' | 'lockId'>) => {
    const r = await askFor({ title: '外出清单', prompt: `手牌 ${x.tagCode} 的客人回来了？`, options: [{ label: '解锁', sub: '可以接着消费；收过的预付结账时自动算', value: 'unlock' }] });
    if (r !== 'unlock') return;
    const done = await listBackOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.visitId}/away-unlock`,
      body: { clientKey: key },
      tagCodes: [x.tagCode],
      summary: `手牌 ${x.tagCode} 解锁（客人回来）`,
      amount: null,
      visitIds: [x.visitId],
    }));
    if (!done) return;
    applyAwayUnlock(qc, x.visitId, x.lockId, done);
    after([x.visitId]);
    toast({ tone: 'success', title: `手牌 ${x.tagCode} 已解锁` });
  };

  /**
   * 取消本次超时提醒（CX37）：前厅部负责人及以上（店主 2026-12-27 GP4，和「客人待处理」的「已处理」同一条权限）写原因；取消的是此刻这一张浴票，下一张开始时照旧提醒。
   * 打开的这张手牌（命令「取消超时提醒」）或左栏外出里的那一行（AW16）都走这里
   */
  const dismiss = async (x: { id: number; tagCode: string; checkedInAt: string; overtimeDismissedHours?: number }) => {
    if (!o.can(HANDLE_PERMISSION)) return toast({ tone: 'error', title: '要前厅部负责人取消', body: '取消超时提醒归前厅部负责人及以上' });
    const over = overstayOf(stayMinutes(x.checkedInAt, o.now), x.overtimeDismissedHours);
    if (!over) return toast({ tone: 'info', title: `手牌 ${x.tagCode} 在店还没满 24 小时`, body: '没有要取消的超时提醒' });
    if (over.dismissed) return toast({ tone: 'info', title: `第 ${over.ticketNo} 张浴票的提醒已经处理过了`, body: '下一张浴票开始时照旧提醒' });
    const reason = await askFor({
      title: '取消超时提醒',
      prompt: `手牌 ${x.tagCode} 第 ${over.ticketNo} 张浴票（满 ${over.hours} 小时）的提醒：为什么取消？（至少 2 个字，进日报）`,
      placeholder: '例如 客人已续住，明早结',
      tooShort: '原因至少写 2 个字',
    });
    if (!reason) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    const op = x.id === o.v?.id ? dismissOp : listDismissOp;
    const done = await op.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/overtime-dismiss`,
      body: { clientKey: key, hours: over.hours, reason: reason.trim() },
      tagCodes: [x.tagCode],
      visitIds: [x.id],
      summary: `取消第 ${over.ticketNo} 张浴票的超时提醒（${reason.trim()}）`,
      amount: null,
    }));
    if (!done) return;
    after([x.id]);
    toast({ tone: 'success', title: `手牌 ${x.tagCode} 第 ${over.ticketNo} 张浴票的提醒取消了`, body: '下一张浴票开始时照旧提醒' });
  };

  /**
   * 左栏外出「锁单」（AW13、AW16，店主「锁单先不改」）：外出满一张浴票没回来的，照结账锁单锁住（有结账权限的；锁着不能再挂账，门票照常计时），
   * 锁单就算处理了这一张的提醒（服务端写「锁单：外出满 N 小时未归」，进日报）；下一张浴票开始时照旧提醒
   */
  const lockBill = async (x: AwayListItem) => {
    const over = awayTicketDue(x, o.now);
    if (!over) return toast({ tone: 'info', title: `手牌 ${x.tagCode} 这一张浴票的提醒已经处理过了`, body: '下一张浴票开始时照旧提醒' });
    if (!o.can('frontdesk.checkout')) return toast({ tone: 'error', title: '锁单要有结账权限' });
    const next = over.hours + 24;
    const r = await askFor({
      title: awayTicketLabel(over.hours),
      prompt: `手牌 ${x.tagCode} 的客人在店满 ${over.hours} 小时（从入场算）、外出还没回来：锁单？`,
      options: [{ label: '锁单', sub: `锁着不能再挂账；门票照常计时；满 ${next} 小时再提醒。客人回来照旧写原因解锁、按 F2 解锁牌`, value: 'lock' }],
    });
    if (r !== 'lock') return;
    const reason = `外出满 ${over.hours} 小时未归`;
    const done = await listLockOp.submit((key) => ({
      url: '/api/frontdesk/visits/bill-lock',
      body: { clientKey: key, visitIds: [x.visitId], reason },
      tagCodes: [x.tagCode],
      visitIds: [x.visitId],
      summary: `结账锁单 ${x.tagCode}（${reason}）`,
      amount: null,
    }));
    if (!done) return;
    after([x.visitId]);
    toast({ tone: 'success', title: `已锁单 ${x.tagCode}`, body: `满 ${over.hours} 小时这一张处理了；满 ${next} 小时再提醒` });
  };

  /** 左栏外出「结单」（AW13）：打开这张手牌直接进收款（与发卡台的「买单」同一个入口），照常结账，预付抵扣、结完自动解锁 */
  const settle = (x: AwayListItem) => {
    if (!o.can('frontdesk.checkout')) return toast({ tone: 'error', title: '结单要有结账权限' });
    setSideOpen(false);
    const next = new URLSearchParams(params);
    next.set('v', String(x.visitId));
    next.set('resume', 'checkout');
    setParams(next, { replace: true });
  };

  /** 命令栏里的两条（外出清单、取消超时提醒）；不是这两条、或要取消提醒却没有打开着的账，回 false。「外出记录」XD8 起并进外出清单：左栏清单里点「外出记录」 */
  const run = (id: string): boolean => {
    if (id === 'awayList') {
      toggleSide();
      return true;
    }
    const x = o.v && o.open ? o.v : null;
    if (id !== 'overtime' || !x) return false; // 没打开、账还在取、已经结的由页面统一说（CashierDeskPage 的 runCmd）
    void dismiss({ id: x.id, tagCode: x.tag.code, checkedInAt: x.checkedInAt, overtimeDismissedHours: x.overtimeDismissedHours });
    return true;
  };

  // ── 外出改版（AW2–AW7）：F2 那一问以后的两条路——不收预付只锁牌、收款区收齐了锁牌 ──
  const [done, setDone] = useState<AwayDone | null>(null);
  const finish = async (plan: AwayPlan, paid: number, card: number, change: number) => {
    const ids = plan.items.map((i) => i.visitId);
    const codes = awayCodes(plan);
    after(ids);
    setDone({ codes, visitIds: ids, paid, card, change, minutes: plan.minutes, keepAt: plan.keepAt });
    // CX35：锁完问打不打保管条（回车就打）
    await offerAwaySlip(askFor, toast, '外出', ids);
  };
  const body = (key: string, plan: AwayPlan, payments: unknown[] | null) => ({
    clientKey: key,
    minutes: plan.minutes,
    keepAt: plan.keepAt,
    items: plan.items.map((i) => ({ visitId: i.visitId, amount: payments ? i.amount : 0 })),
    ...(payments ? { payments } : {}),
  });

  /** AW2：不收预付，只锁牌（一张、几张一样；进日报「外出没收预付」） */
  const lockOnly = async (plan: AwayPlan) => {
    const codes = awayCodes(plan);
    const res = await o.awayOp.submit((key) => ({
      url: '/api/frontdesk/away-locks/batch',
      body: body(key, plan, null),
      tagCodes: codes,
      summary: `${codes.join('、')} 外出锁牌 ${awayMinutesLabel(plan.minutes)}，没收预付，手牌放在${plan.keepAt}`,
      amount: null,
      visitIds: [...new Set([...plan.items.map((i) => i.visitId), ...(o.v ? [o.v.id] : [])])],
    }));
    if (res) await finish(plan, 0, 0, 0);
  };

  /**
   * AW3：收款区收齐了锁牌（一个操作编号、一个事务：服务端按张拆成各张的「预付当前消费」，扫码的记成被这次外出用掉）。
   * 页面看到的各张应收带给服务端核对，变了回 PREPAY_CHANGED（onDuesChanged 按新的数接着收）。刷会员卡的先请客人输消费密码（AW19）。收好了返回 true
   */
  const pay = async (
    plan: AwayPlan,
    rows: readonly PaymentBody[],
    c: { change: number; overScan: number; askPins: (payments: readonly unknown[]) => Promise<Map<number, WalletAuth> | null> },
  ): Promise<boolean> => {
    if (o.awayOp.busy) return false; // 正在提交：连按回车不再发一次
    if (o.awayOp.locked) return (toast({ tone: 'error', title: '上一笔外出还没有结果', body: '先在顶上「结果待确认」里查回，不要再收钱' }), false);
    const payments = awayPaymentsOf(rows, c.overScan);
    if (typeof payments === 'string') return (toast({ tone: 'error', title: '这样收不了', body: payments }), false);
    // 密码设了才问、当场凭证开着才要（亮会员码结账 LM3）；只随这一次发出，不存进待确认记录（同团员结账）
    const pins = await c.askPins(payments);
    if (!pins) return (toast({ tone: 'info', title: '储值没核对好，先不锁', body: '换别的收款方式，或请客人亮会员码、输消费密码再收' }), false);
    const codes = awayCodes(plan);
    const paid = payments.reduce((n, p) => n + p.amount, 0);
    const res = await o.awayOp.submit((key) => ({
      url: '/api/frontdesk/away-locks/batch',
      body: body(key, plan, payments),
      tagCodes: codes,
      summary: `${codes.join('、')} 外出锁牌 ${awayMinutesLabel(plan.minutes)}，收预付 ${formatYuan(paid)}（${tendersText(payments)}），手牌放在${plan.keepAt}`,
      amount: paid,
      transient: withPins(pins),
      // 按勾选办的不一定是焦点那张，几张上都认这一笔
      visitIds: [...new Set([...plan.items.map((i) => i.visitId), ...(o.v ? [o.v.id] : [])])],
    }));
    if (!res) return false;
    void finish(
      plan,
      paid,
      payments.reduce((n, p) => (p.method === 'wallet' ? n + p.amount : n), 0),
      c.change,
    );
    return true;
  };

  return {
    sideOpen,
    toggleSide,
    /** 左栏的「风险」：开风险就收起外出 */
    showRisk: (on: boolean) => {
      o.setRiskOnly(on);
      if (on) setSideOpen(false);
    },
    /** Esc：左栏回到在店手牌 */
    closeSide: () => {
      o.setRiskOnly(false);
      setSideOpen(false);
    },
    list,
    recordsOpen,
    setRecordsOpen,
    recordsDate,
    setRecordsDate,
    records,
    summary,
    run,
    back,
    /** 左栏外出满一张浴票的三选一（AW13–AW16）：锁单、结单、取消提醒 */
    lockBill,
    settle,
    dismissItem: (x: AwayListItem) => void dismiss({ id: x.visitId, tagCode: x.tagCode, checkedInAt: x.checkedInAt, overtimeDismissedHours: x.overtimeDismissedHours }),
    lockOnly,
    pay,
    /** 外出刚办完（结账区写锁了哪几张、收了多少、放在哪）；下一位、Esc 清掉 */
    done,
    clearDone: () => setDone(null),
    open: (visitId: number) => {
      setSideOpen(false);
      o.select(visitId);
    },
    pending: [
      { name: '取消超时提醒', op: dismissOp },
      { name: '外出清单里的解锁', op: listBackOp },
      { name: '外出清单里的锁单', op: listLockOp },
      { name: '外出清单里的取消超时提醒', op: listDismissOp },
    ],
  };
}

export type CashierDeskAway = ReturnType<typeof useCashierDeskAway>;
