/**
 * 收银台改版 ⑤b（店主 2026-12-07 CX30–CX37，docs/CASHIER_REVAMP.md 第 11 节）：外出在收银台。
 *
 *   · CX30 发卡台的「外出 / 返回」跳到这里（`?v=来访&do=away`）：打开那张手牌就直接进锁牌外出那一问，锁着的就是解锁那一问；
 *   · CX31 右上角「外出清单」：人数，有超时的变红；点开在中栏列出（CashierDeskAwayList.tsx），每行能打开手牌、点「回来」解锁；
 *   · CX32 几个人一起外出：一张张滴牌，时长选一次；预付「滴一张付一张」——各张此刻的应付加起来一次收，按张各记一笔；
 *   · CX34 限时外出到点不自动解锁：手牌上变橙（parts.tsx），每分钟的任务通知值班经理一次；
 *   · CX35 锁的时候问手牌放在哪（保管位置），锁完打一张保管条（/print/away/…）；
 *   · CX37 超时提醒按浴票：值班经理（前台更正）能「取消本次提醒」，写原因，下一张浴票开始时照旧提醒。
 * 状态在这里（外出清单开没开、取消提醒的「结果待确认」）；CashierDeskPage 只接线。
 */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { AWAY_BATCH_MAX, AWAY_KEEP_AT_DEFAULT, AWAY_KEEP_AT_MAX, AWAY_LOCK_MAX_HOURS, AWAY_LOCK_MINUTE_OPTIONS, awayDueMinutes, type AwayList } from '@shared/away-lock';
import { normalizeTagCode, uniqueTagMatch, type BoardTag, type FrontdeskOpLookup, type VisitDetail } from '@shared/frontdesk';
import { overstayOf } from '@shared/frontdesk-risk';
import { formatYuan } from '@shared/money';
import { MAX_TAG_DEPOSIT, TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_METHODS, type PrepayQuote, type TagDepositMethod } from '@shared/tag-deposit';
import { api, errorMessage } from '../../lib/api';
import type { useCan } from '../../lib/session';
import type { useToast } from '../../components/Toast';
import { useFrontdeskOp } from '../frontdesk/pending';
import { stayMinutes } from '../frontdesk/queries';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { depositBlock, type Ask } from './cashierDeskModel';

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

/** 问锁多久（单张、几张一起都用）：回 undefined = 取消；null = 不限时 */
export async function askAwayMinutes(askFor: AskFor, title: string, who: string): Promise<number | null | undefined> {
  const r = await askFor({
    title,
    prompt: `${who}锁多久？不限时的只能人工解锁或结账时解锁；限时的最多 ${AWAY_LOCK_MAX_HOURS} 小时，到点不自动解锁（手牌变橙、通知值班经理）`,
    options: [
      { label: '不限时外出', sub: '押金可收可不收；门票照常从入场计费，回来或结账时解锁', value: 'unlimited' },
      ...[...AWAY_LOCK_MINUTE_OPTIONS].reverse().map((m) => ({ label: awayMinutesLabel(m), value: String(m) })),
    ],
  });
  if (!r) return undefined;
  if (r === 'unlimited') return null;
  const m = Number(r);
  return AWAY_LOCK_MINUTE_OPTIONS.some((x) => x === m) ? m : undefined;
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

/** 一位外出的客人有没有超时（按钮变红）：限时的到点了（CX34），或到了新的一张浴票、这一张的提醒没取消（CX37） */
export function awayOverdue(v: { checkedInAt: string; awayLockUntil?: string | null; overtimeDismissedHours?: number }, now: number): boolean {
  if (awayDueMinutes(v.awayLockUntil ?? null, now) !== null) return true;
  const o = overstayOf(stayMinutes(v.checkedInAt, now), v.overtimeDismissedHours);
  return !!o && !o.dismissed;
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

export const AWAY_LIST_KEY = ['frontdesk', 'away-locks'] as const;

/** 外出清单与外出那几条命令（CX30–CX32、CX37） */
export function useCashierDeskAway(o: {
  v: VisitDetail | null;
  open: boolean;
  tags: BoardTag[];
  inStore: BoardTag[];
  now: number;
  /** 手牌板这一次取回来的时刻：清单开着时跟着它重取，不另开定时取 */
  boardAt: number;
  maxCents: number | undefined;
  askFor: AskFor;
  toast: ReturnType<typeof useToast>;
  can: ReturnType<typeof useCan>;
  staffName: string;
  shiftReady: { required: boolean; loading: boolean; ready: boolean };
  refreshTeam: (ids: number[]) => void;
  awayOp: VisitOp;
  cmdAway: (x: VisitDetail) => Promise<void>;
  select: (id: number | null) => void;
}) {
  const { askFor, toast } = o;
  const qc = useQueryClient();
  const [listOpen, setListOpen] = useState(false);
  const list = useQuery({ queryKey: AWAY_LIST_KEY, queryFn: () => api.get<AwayList>('/api/frontdesk/away-locks'), enabled: listOpen, staleTime: 5_000 });
  useEffect(() => {
    if (listOpen) void qc.invalidateQueries({ queryKey: AWAY_LIST_KEY });
  }, [listOpen, o.boardAt]);
  const pick = (found: Extract<FrontdeskOpLookup, { found: true }>) => ('visit' in found ? found.visit : null);
  const dismissOp = useFrontdeskOp<VisitDetail>({ type: 'overtime_dismiss', visitId: o.v?.id ?? null, staffName: o.staffName, pick });
  // 外出清单里点「回来」（不先打开那张手牌）：编号记着是哪张（visitIds），打开那张手牌时它的「解锁」也认这一笔
  const listBackOp = useFrontdeskOp<VisitDetail>({ type: 'tag_away_unlock', visitId: null, staffName: o.staffName, pick });
  const summary = awaySummary(o.tags, o.now);
  // 打开了别的手牌（滴牌、点清单里的「打开」）：清单收起，中栏回到明细
  useEffect(() => setListOpen(false), [o.v?.id]);
  const after = (ids: number[]) => {
    o.refreshTeam(ids);
    void qc.invalidateQueries({ queryKey: AWAY_LIST_KEY });
  };

  // 发卡台带来的 do=away（CX30）：这张手牌打开了就进锁牌外出（锁着的进解锁）那一问；地址上的 do 先去掉，只问一次
  const [params, setParams] = useSearchParams();
  const wantAway = params.get('do') === AWAY_DO;
  useEffect(() => {
    if (!wantAway || !o.v || o.v.id !== Number(params.get('v'))) return;
    const next = new URLSearchParams(params);
    next.delete('do');
    setParams(next, { replace: true });
    if (o.open) void o.cmdAway(o.v);
    else toast({ tone: 'info', title: `${o.v.tag.code} 已经结过账了`, body: '不用再办外出' });
  }, [wantAway, o.v?.id]);

  const stop = () => {
    const b = depositBlock(o.can('frontdesk.operate'), o.shiftReady);
    if (b) toast({ tone: 'error', ...b });
    return !!b;
  };

  /** 几个人一起外出（CX32）：滴牌 → 锁多久 → 收不收（各张此刻的应付合计）→ 怎么收 → 放在哪 → 一起锁 → 保管条 */
  const group = async (first: VisitDetail | null) => {
    if (stop()) return;
    const title = '几人一起外出';
    const picked: { id: number; code: string }[] = first && first.status === 'open' && !first.awayLock ? [{ id: first.id, code: first.tag.code }] : [];
    for (;;) {
      const r = await askFor({
        title,
        prompt: picked.length ? `已滴 ${picked.length} 张：${picked.map((p) => p.code).join('、')}。滴下一张（刷卡或敲牌号回车）；都滴完了直接回车` : '一张张滴：刷卡或敲牌号回车；都滴完了直接回车',
        placeholder: '牌号',
        swipe: 'tag',
        fallback: '',
      });
      if (r === null) return;
      if (!r.trim()) break;
      const t = uniqueTagMatch(o.inStore, normalizeTagCode(r));
      if (!t?.visit) toast({ tone: 'error', title: `没找到在店的手牌 ${normalizeTagCode(r)}`, body: '核对牌号再滴一次' });
      else if (t.visit.awayLocked || t.visit.awayLockUntil) toast({ tone: 'info', title: `手牌 ${t.code} 已经锁着了（外出中）`, body: '不用再滴' });
      else if (picked.some((p) => p.id === t.visit!.id)) toast({ tone: 'info', title: `手牌 ${t.code} 已经滴过了` });
      else if (picked.length >= AWAY_BATCH_MAX) toast({ tone: 'error', title: `一次最多 ${AWAY_BATCH_MAX} 张`, body: '先锁这几张，剩下的再来一次' });
      else picked.push({ id: t.visit.id, code: t.code });
    }
    if (picked.length === 0) return;
    if (picked.length === 1) {
      // 只滴了一张：照单张的锁牌外出办（打开那张手牌再问）
      const next = new URLSearchParams(params);
      next.set('v', String(picked[0]!.id));
      next.set('do', AWAY_DO);
      return setParams(next, { replace: true });
    }
    const codes = picked.map((p) => p.code);
    const who = `${picked.length} 张手牌（${codes.join('、')}）`;
    const minutes = await askAwayMinutes(askFor, title, who);
    if (minutes === undefined) return;
    let dues: number[];
    try {
      dues = (await Promise.all(picked.map((p) => api.get<PrepayQuote>(`/api/frontdesk/visits/${p.id}/prepay-quote`)))).map((q) => q.currentDueCents);
    } catch (e) {
      return toast({ tone: 'error', title: '各张此刻的应付没取回来', body: errorMessage(e) });
    }
    const total = dues.reduce((n, d) => n + d, 0);
    const breakdown = picked.map((p, i) => `${p.code} ${formatYuan(dues[i]!)}`).join('、');
    const how = await askFor({
      title,
      prompt: `各张此刻应付：${breakdown}，合计 ${formatYuan(total)}。押金可收可不收，结账时照常收`,
      options: [
        { label: '只锁牌，不收钱', sub: '客人回来照常消费；没结的、之后新增的都在结账时收（进日报）', value: 'none' },
        ...(total > 0 ? [{ label: `一次收合计 ${formatYuan(total)}`, sub: '滴一张付一张：按张各记一笔预付，各张结账时各自抵扣', value: 'collect' }] : []),
      ],
    });
    if (how !== 'none' && how !== 'collect') return;
    let method: TagDepositMethod | null = null;
    if (how === 'collect') {
      const max = Math.min(MAX_TAG_DEPOSIT, o.maxCents ?? MAX_TAG_DEPOSIT);
      const big = picked.find((_, i) => dues[i]! > max);
      if (big) return toast({ tone: 'error', title: `手牌 ${big.code} 一笔超过 ${formatYuan(max)}`, body: '上限在后台「收银台」里设；这张单独收' });
      // 几张一起收不能用储值（储值只扣这张手牌上会员自己的，同 CX58）
      const m = (await askFor({
        title,
        prompt: `一次收 ${formatYuan(total)}（${breakdown}），怎么收？`,
        options: TAG_DEPOSIT_METHODS.filter((k) => k !== 'wallet').map((k) => ({ label: TAG_DEPOSIT_METHOD_LABELS[k], value: k })),
      })) as TagDepositMethod | null;
      if (!m || !TAG_DEPOSIT_METHODS.includes(m)) return;
      method = m;
    }
    const keepAt = await askKeepAt(askFor, title, who);
    if (keepAt === null) return;
    const paid = method ? `一次收 ${formatYuan(total)}（${TAG_DEPOSIT_METHOD_LABELS[method]}），按张记` : '没收预付';
    const ids = picked.map((p) => p.id);
    const done = await o.awayOp.submit((key) => ({
      url: '/api/frontdesk/away-locks/batch',
      body: { clientKey: key, minutes, keepAt, method, ref: '', items: picked.map((p, i) => ({ visitId: p.id, amount: method ? dues[i]! : 0 })) },
      tagCodes: codes,
      summary: `${picked.length} 人一起锁牌外出 ${awayMinutesLabel(minutes)}，${paid}，手牌放在${keepAt}`,
      amount: method ? total : null,
      visitIds: ids,
    }));
    if (!done) return;
    after(ids);
    toast({ tone: 'success', title: `${codes.join('、')} 已一起锁牌外出（${awayMinutesLabel(minutes)}）`, body: `${paid}；手牌放在${keepAt}，锁着期间不能再挂账` });
    await offerAwaySlip(askFor, toast, title, ids);
  };

  /** 外出清单「回来」（CX31）：解锁（接口同锁牌外出那一问里的解锁） */
  const back = async (x: { visitId: number; tagCode: string }) => {
    const r = await askFor({ title: '外出清单', prompt: `手牌 ${x.tagCode} 的客人回来了？`, options: [{ label: '解锁', sub: '可以接着消费；预付的钱留着结账时抵', value: 'unlock' }] });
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
    after([x.visitId]);
    toast({ tone: 'success', title: `手牌 ${x.tagCode} 已解锁` });
  };

  /** 取消本次超时提醒（CX37）：值班经理（前台更正）写原因；取消的是此刻这一张浴票，下一张开始时照旧提醒 */
  const dismiss = async (x: VisitDetail) => {
    if (!o.can('frontdesk.correct')) return toast({ tone: 'error', title: '要值班经理取消', body: '取消超时提醒要「前台更正」权限（值班经理、店总、店主）' });
    const over = overstayOf(stayMinutes(x.checkedInAt, o.now), x.overtimeDismissedHours);
    if (!over) return toast({ tone: 'info', title: `手牌 ${x.tag.code} 在店还没满 24 小时`, body: '没有要取消的超时提醒' });
    if (over.dismissed) return toast({ tone: 'info', title: `第 ${over.ticketNo} 张浴票的提醒已经取消过了`, body: '下一张浴票开始时照旧提醒' });
    const reason = await askFor({
      title: '取消超时提醒',
      prompt: `手牌 ${x.tag.code} 第 ${over.ticketNo} 张浴票（满 ${over.hours} 小时）的提醒：为什么取消？（至少 2 个字，进日报）`,
      placeholder: '例如 客人已续住，明早结',
    });
    if (!reason) return;
    if (reason.trim().length < 2) return toast({ tone: 'error', title: '原因至少写 2 个字' });
    const done = await dismissOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/overtime-dismiss`,
      body: { clientKey: key, hours: over.hours, reason: reason.trim() },
      tagCodes: [x.tag.code],
      summary: `取消第 ${over.ticketNo} 张浴票的超时提醒（${reason.trim()}）`,
      amount: null,
    }));
    if (!done) return;
    after([x.id]);
    toast({ tone: 'success', title: `手牌 ${x.tag.code} 第 ${over.ticketNo} 张浴票的提醒取消了`, body: '下一张浴票开始时照旧提醒' });
  };

  /** 命令栏里的三条（外出清单、几人一起外出、取消超时提醒）；不是这三条回 false */
  const run = (id: string, locked: boolean): boolean => {
    if (id === 'awayList') {
      setListOpen((x) => !x);
      return true;
    }
    if (id !== 'awayGroup' && id !== 'overtime') return false;
    const x = o.v && o.open ? o.v : null;
    if (id === 'awayGroup') {
      if (locked && x) toast({ tone: 'error', title: '先查回，不要再收钱', body: '这一单结账结果待确认：按回车进收款，在「结果待确认」里查回或确认作废' });
      else void group(x);
      return true;
    }
    if (!x) toast({ tone: 'info', title: '先敲牌号打开一张手牌' });
    else void dismiss(x);
    return true;
  };

  return {
    listOpen,
    setListOpen,
    list,
    summary,
    run,
    group,
    back,
    open: (visitId: number) => {
      setListOpen(false);
      o.select(visitId);
    },
    pending: [
      { name: '取消超时提醒', op: dismissOp },
      { name: '外出清单里的解锁', op: listBackOp },
    ],
  };
}

export type CashierDeskAway = ReturnType<typeof useCashierDeskAway>;
