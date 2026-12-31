/**
 * 代付离场在收银台（店主 2026-12-16，docs/CASHIER_REVAMP.md 第 20 节）。A 由 B 代付（F7）以后：
 *   · 只勾 A 按 F12：A 不付钱先离场，账记到 B、B 结账时一起付；A 的手牌当场收回（换到「A离」占位牌），可以发给下一位。
 *     走哪条看 payByLeaveIdsOf；核对与拦截照服务端（GET /api/frontdesk/pay-by-leave-plan），提交带操作编号 visit_pay_by_leave，
 *     结果待确认照常查回；不出结账单、不收钱；
 *   · B 先走、A 还在店：A 默认一起结；左栏取消 A 的勾时结账区拦住，给三个「去办」——一起结、A 买单不离场（B 这次替 A 付到现在，记成
 *     A 的预付）、撤销 A 的代付（撤销以后要替 A 先付一笔，到 A 上按 F8，金额不设上限）；
 *   · B 打开时，已代付离场、不在这组里的那几张自动加进这次结账（不能取消勾），B 结账一定带上它们。
 * 页面只接这个钩子的几样：block、route、submit、view、done（CashierDeskPage.tsx），结账区画法在 CashierDeskFooter.tsx。
 */
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { VisitDetail } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { useToast } from '../../components/Toast';
import { useLivePoll } from '../../lib/livePoll';
import { useSession } from '../../lib/session';
import { fetchPayByLeavePlan, useVisitsBatch } from '../frontdesk/queries';
import type { Mate } from './cashierDeskModel';
import type { LeaveDone } from './cashierDeskTeamLeave';
import { useVisitOp } from './visitOps';

/** 结账区「去办」的一个按钮 */
export interface DeskFix {
  key: string;
  text: string;
  run: () => void;
}

/** 结账区画代付离场用的（还没提交时）；不走代付离场为 null */
export interface PayByLeaveView {
  codes: string[];
  payerCodes: string[];
  /** 记到付钱那张的合计（这几张此刻应收扣掉自己押着的）；还在算是 null */
  amount: number | null;
}

/**
 * 这次勾的走不走代付离场：勾的都是由别人代付的、付钱的那张没勾、也没有买单不离场的——返回这几张；
 * 一张都不是返回 null（照常结账）；混着别的手牌或买单不离场的返回 'mixed'（要分开办）
 */
export function payByLeaveIdsOf(payIds: readonly number[], stayIds: readonly number[], payerOf: (id: number) => number | null): number[] | 'mixed' | null {
  const alone = payIds.filter((id) => {
    const p = payerOf(id);
    return p !== null && !payIds.includes(p);
  });
  if (!alone.length) return null;
  return alone.length === payIds.length && stayIds.length === 0 ? alone : 'mixed';
}

/**
 * 付钱的那张这次离场，由它代付的还在店、这次既没一起结也没买单不离场的（结账会被服务端拒绝）：返回第一对的拦截与「去办」；没有是 null。
 * 已代付离场的只能一起结（只给「勾上」）
 */
export function followerBlockOf(
  o: { payIds: readonly number[]; stayIds: readonly number[]; payees: readonly { payeeId: number; payeeCode: string; payerId: number; payerCode: string; left: boolean }[] },
  act: { tick: (id: number) => void; stay: (id: number) => void; revoke: (id: number) => void },
): { block: string; fixes: DeskFix[] } | null {
  const x = o.payees.find((p) => o.payIds.includes(p.payerId) && !o.payIds.includes(p.payeeId) && !o.stayIds.includes(p.payeeId));
  if (!x) return null;
  const tick = { key: 'payby-tick', text: `把 ${x.payeeCode} 也勾上`, run: () => act.tick(x.payeeId) };
  if (x.left) return { block: `${x.payeeCode} 已经代付离场，账要和 ${x.payerCode} 一起结：把 ${x.payeeCode} 一起勾上`, fixes: [tick] };
  return {
    block: `${x.payeeCode} 由 ${x.payerCode} 代付：${x.payerCode} 离场，${x.payeeCode} 要一起结、买单不离场（${x.payerCode} 这次替它付到现在），或先撤销代付`,
    fixes: [
      tick,
      { key: 'payby-stay', text: `${x.payeeCode} 买单不离场`, run: () => act.stay(x.payeeId) },
      { key: 'payby-revoke', text: `撤销 ${x.payeeCode} 的代付`, run: () => act.revoke(x.payeeId) },
    ],
  };
}

/** 付钱的那张打开时，已代付离场、不在这次结账里的几张（自动加进来，跟它一起结） */
export function leftPayeeRows(details: readonly Pick<VisitDetail, 'id' | 'paysFor'>[], mates: readonly Mate[]): Mate[] {
  const have = new Set(mates.map((m) => m.visitId));
  const out: Mate[] = [];
  for (const d of details) {
    for (const f of d.paysFor ?? []) {
      if (!f.left || have.has(f.visitId)) continue;
      have.add(f.visitId);
      out.push({ visitId: f.visitId, tagCode: f.tagCode, label: '代付离场', amountCents: 0, lineCount: 0, merged: true, teamLeft: true });
    }
  }
  return out;
}

export function usePayByLeave(o: {
  v: VisitDetail | null;
  /** 有打开的手牌、还没结清 */
  open: boolean;
  mates: readonly Mate[];
  payIds: readonly number[];
  stayIds: readonly number[];
  teamKey: string;
  setExtra: (f: (x: { key: string; tags: Mate[] }) => { key: string; tags: Mate[] }) => void;
  /** 调用时才取的几样（页面后面才定义的） */
  act: () => { tick: (id: number) => void; stay: (id: number) => void; revoke: (id: number) => void; refresh: (ids: number[]) => void };
}) {
  const { v, open, mates, payIds, stayIds, teamKey, setExtra } = o;
  const toast = useToast();
  const session = useSession();
  const pinnedIds = useMemo(() => new Set(mates.filter((m) => m.merged).map((m) => m.visitId)), [mates]);
  const batch = useVisitsBatch(
    mates.map((m) => m.visitId),
    !!v && open,
    { focusId: v?.id ?? null, lazy: true, pinnedIds },
  );
  // 焦点那张看它自己的详情（定时取、最新），同组的看批量详情；代付关系不管付钱的那张在不在这次结账里都认
  const details = useMemo(() => {
    const list: VisitDetail[] = (batch.data ?? []).filter((d) => d.id !== v?.id);
    return v && open ? [v, ...list] : list;
  }, [batch.data, v, open]);
  const detailOf = (id: number) => details.find((d) => d.id === id);
  const payerOf = (id: number) => detailOf(id)?.payBy?.visitId ?? null;
  const route = payByLeaveIdsOf(payIds, stayIds, payerOf);
  const ids = Array.isArray(route) ? route : [];
  const plan = useQuery({
    queryKey: ['frontdesk', 'pay-by-leave-plan', ids.join(',')],
    queryFn: () => fetchPayByLeavePlan(ids),
    enabled: open && ids.length > 0,
    staleTime: 5_000,
  });
  // 门票按分钟计价：开着的时候每 30 秒重取一次（后台、断网不取）
  const qc = useQueryClient();
  useLivePoll(() => qc.invalidateQueries({ queryKey: ['frontdesk', 'pay-by-leave-plan'] }), [qc], { intervalMs: 30_000 });
  const op = useVisitOp('visit_pay_by_leave', ids[0] ?? v?.id ?? null, session.staff.displayName, '没办成代付离场');
  const [done, setDone] = useState<{ visitId: number | null; done: LeaveDone } | null>(null);

  // 已代付离场、不在这组里的：付钱的那张打开时加进这次结账（加进来以后就不再加）
  const missing = useMemo(() => (open ? leftPayeeRows(details, mates) : []), [details, mates, open]);
  useEffect(() => {
    if (!missing.length || !teamKey) return;
    setExtra((x) => {
      const had = x.key === teamKey ? x.tags : [];
      const rows = missing.filter((r) => !had.some((h) => h.visitId === r.visitId));
      return rows.length ? { key: teamKey, tags: [...had, ...rows] } : x;
    });
  }, [missing, teamKey, setExtra]);

  // 付钱的那张离场、被代付的没跟上
  const payees = details.flatMap((d) => (d.paysFor ?? []).map((f) => ({ payeeId: f.visitId, payeeCode: f.tagCode, payerId: d.id, payerCode: d.tag.code, left: !!f.left })));
  const follower = followerBlockOf({ payIds, stayIds, payees }, { tick: (id) => o.act().tick(id), stay: (id) => void o.act().stay(id), revoke: (id) => o.act().revoke(id) });
  const p = plan.data && plan.data.items.length === ids.length ? plan.data : null;
  const block =
    route === 'mixed'
      ? '代付离场（不付钱先走）要单独办：只勾由别人代付的那几张，别的手牌另外结'
      : ids.length
        ? p
          ? (p.blockers[0] ?? null)
          : plan.isError
            ? '代付离场没核对成：看看网络，稍等再按'
            : '正在核对代付离场，稍等'
        : (follower?.block ?? null);
  const codeOf = (id: number) => mates.find((m) => m.visitId === id)?.tagCode ?? detailOf(id)?.tag.code ?? '';
  const view: PayByLeaveView | null = ids.length
    ? { codes: ids.map(codeOf), payerCodes: p ? [...new Set(p.items.map((i) => i.payerTagCode ?? ''))] : [...new Set(ids.map((id) => detailOf(id)?.payBy?.tagCode ?? ''))], amount: p?.amount ?? null }
    : null;

  /** F12、回车、结账按钮：办代付离场（不收钱） */
  const submit = async () => {
    if (!p || op.busy) return;
    if (op.locked) return toast({ tone: 'error', title: '上一笔代付离场还没有结果', body: '先在顶上「结果待确认」里查回，不要再办' });
    if (block) return toast({ tone: 'error', title: '现在不能代付离场', body: block });
    const codes = p.items.map((i) => i.tagCode);
    const payers = [...new Set(p.items.map((i) => i.payerTagCode ?? ''))].join('、');
    const payerIds = [...new Set(p.items.flatMap((i) => (i.payerVisitId === null ? [] : [i.payerVisitId])))];
    const res = await op.submit((key) => ({
      url: `/api/frontdesk/visits/${ids[0]}/pay-by-leave`,
      body: { clientKey: key, ...(ids.length > 1 ? { with: ids.slice(1) } : {}) },
      tagCodes: codes,
      visitIds: [...new Set([...ids, ...(v ? [v.id] : [])])],
      summary: `手牌 ${codes.join('、')} 代付离场，${formatYuan(p.amount)} 记到 ${payers}`,
      amount: null,
    }));
    if (!res) return;
    setDone({ visitId: v?.id ?? null, done: { codes, paid: 0, change: 0, masterTagCode: payers, masterAmount: p.amount, payBy: true } });
    o.act().refresh([...ids, ...payerIds]);
    toast({ tone: 'success', title: `手牌 ${codes.join('、')} 已收回，可以发给下一位客人`, body: `${formatYuan(p.amount)} 记到 ${payers}，${payers} 结账时一起付` });
  };

  return {
    /** 走代付离场（勾的都是由别人代付的、付钱的那张没勾） */
    route: ids.length > 0,
    block,
    view,
    /** 付钱的那张离场、被代付的没跟上时结账区的「去办」 */
    fixes: ids.length ? [] : (follower?.fixes ?? []),
    submit,
    /** 刚办完（结账区显示牌收回了、记到谁）；换了手牌就不显示 */
    done: done && done.visitId === (v?.id ?? null) ? done.done : null,
    pending: { name: '代付离场', op },
  };
}
