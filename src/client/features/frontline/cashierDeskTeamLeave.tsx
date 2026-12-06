// 收银台「本人买单（团队先离场）」（8.3.39，店主 2026-12-03《发卡台与收银台优化 PRD》I09 / Package 5；docs/CASHIER_V8326.md 第 31 节）：
//   · 团队的手牌按「单独结账」或命令「本人买单（团队先离场）」：先问本人先离场还是本人全部自己结清（后者照旧单独结账）；
//   · 本人先离场：取服务端的分账（主手牌付多少、自付多少、还要收多少预付）→ 要收的先收一笔（部分自付的成员收「预付当前消费」，
//     主手牌先走收「团队主牌预付」；只收现金类：储值扣的结账时退回原卡、不抵）→ 再确认离场（带操作编号，没收到结果的照前台的「结果待确认」处理）；
//   · 离场以后这张手牌门票计到此刻、账单锁住，手牌照旧在团里；页头「团队待结」列出有人先离场、还没一起结账的团，点一下打开在店的那一张。
//   · 1205-11（店主 2026-12-05）：团队里不是主手牌的成员直接按结账（回车、「结账」按钮、命令「结账」）就是「挂主离场」——套餐里的挂在主手牌上、
//     只收超出套餐的（收成「预付当前消费」，没有就不收钱）；离场以后手牌收回（服务端换到「原牌号离」的占位牌上），实体手牌马上能再发，
//     离场那位锁着的账照旧跟主手牌一起结。另给「本人全部自己结清」（团里没人先离场时，RC12）与「团队一起买单」。

import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BoardTag, VisitDetail } from '@shared/frontdesk';
import { GROUP_PAY_MODE_LABELS, type TeamPendingItem, type TeamSplit } from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { MAX_TAG_DEPOSIT, PREPAY_REASON, TAG_DEPOSIT_KIND_LABELS, TAG_DEPOSIT_METHOD_LABELS, TAG_DEPOSIT_METHODS, type TagDepositMethod } from '@shared/tag-deposit';
import { useToast } from '../../components/Toast';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useSession } from '../../lib/session';
import { useFrontdeskOp } from '../frontdesk/pending';
import type { Ask, Mate } from './cashierDeskModel';

type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;
type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
const TITLE = '本人买单（团队先离场）';

/** 分账说给收银员听的一段（问的时候显示） */
function teamSplitText(s: TeamSplit): string {
  const head = `团队「${s.teamName}」（${s.bookingNo}）· ${GROUP_PAY_MODE_LABELS[s.payMode]}`;
  if (s.master) {
    // 还没选票种的成员（排查 #11）：门票不在全团应收里，照 CQ15 由最后结账的人补，先提醒一句
    const noTicket = s.noTicketTags?.length ? `；手牌 ${s.noTicketTags.join('、')} 还没选票种，门票不在全团应收里（最后一起结账时补）` : '';
    return `${head}。主手牌先走：全团此刻应收 ${formatYuan(s.teamDue ?? 0)}，已预付 ${formatYuan(s.teamPrepaid ?? 0)}${s.needPrepay > 0 ? `，先收团队主牌预付 ${formatYuan(s.needPrepay)}` : ''}${noTicket}；多退少补等最后一起结账`;
  }
  const self = s.selfAmount > 0 ? `，自付 ${formatYuan(s.selfAmount)}（已预付 ${formatYuan(s.prepaid)}）` : '';
  const need = s.needPrepay > 0 ? `；先收自付的预付 ${formatYuan(s.needPrepay)}` : '';
  return `${head}。手牌 ${s.tagCode}：主手牌 ${s.masterTagCode ?? ''} 付 ${formatYuan(s.masterAmount)}${self}${need}`;
}

export function useTeamLeave(o: { v: VisitDetail | null; askFor: AskFor; refreshTeam: (ids: number[]) => void; depositOp: VisitOp; maxCents: number | undefined }) {
  const toast = useToast();
  const qc = useQueryClient();
  const staffName = useSession().staff.displayName;
  const leaveOp = useFrontdeskOp<VisitDetail>({ type: 'team_leave', visitId: o.v?.id ?? null, staffName, pick: (found) => ('visit' in found ? found.visit : null) });
  useEffect(() => {
    if (leaveOp.state.phase === 'error') toast({ tone: 'error', title: '没离场成', body: leaveOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveOp.state]);
  const splitOf = async (x: VisitDetail): Promise<TeamSplit | null | undefined> => {
    try {
      return (await api.get<{ split: TeamSplit | null }>(`/api/frontdesk/visits/${x.id}/team-split`)).split;
    } catch (e) {
      toast({ tone: 'error', title: '团队的分账没取回来', body: errorMessage(e) });
      return undefined;
    }
  };

  /** 收一笔预付（金额默认还差的；只收现金类）。回 true = 收下了 */
  const collect = async (x: VisitDetail, s: TeamSplit): Promise<boolean> => {
    const kindName = TAG_DEPOSIT_KIND_LABELS[s.prepayKind];
    const a = await o.askFor({ title: TITLE, prompt: `${teamSplitText(s)}。收多少？直接回车 = ${formatYuan(s.needPrepay)}`, placeholder: `${kindName}金额`, fallback: centsToInput(s.needPrepay) });
    if (!a) return false;
    const amount = parseYuan(a);
    const max = Math.min(MAX_TAG_DEPOSIT, o.maxCents ?? MAX_TAG_DEPOSIT);
    if (amount === null || amount <= 0 || amount > max) {
      toast({ tone: 'error', title: amount !== null && amount > max ? `一笔最多 ${formatYuan(max)}` : '金额没看懂', body: '只输数字，例如 500' });
      return false;
    }
    const method = (await o.askFor({
      title: TITLE,
      prompt: `${kindName} ${formatYuan(amount)}，怎么收？（储值扣的结账时退回原卡、不抵，这里不用储值）`,
      options: TAG_DEPOSIT_METHODS.filter((k) => k !== 'wallet').map((k) => ({ label: TAG_DEPOSIT_METHOD_LABELS[k], value: k })),
    })) as TagDepositMethod | null;
    if (!method || method === 'wallet' || !TAG_DEPOSIT_METHODS.includes(method)) return false;
    const done = await o.depositOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/deposits`,
      body: { clientKey: key, amount, method, reason: s.master ? kindName : PREPAY_REASON, ref: '', kind: s.prepayKind, payerNote: '' },
      tagCodes: [x.tag.code],
      summary: `${kindName} ${formatYuan(amount)}（${TAG_DEPOSIT_METHOD_LABELS[method]}）`,
      amount,
    }));
    if (done) toast({ tone: 'success', title: `${kindName} ${formatYuan(amount)} 收下了`, body: '最后一起结账时照押金抵扣' });
    return !!done;
  };

  /**
   * 本人买单：团队的手牌先问「本人先离场 / 本人全部自己结清」（solo = 照旧单独结账）；不是团队的直接 solo（没给 solo 的说一句）
   */
  const start = async (x: VisitDetail, solo?: () => void) => {
    const s = await splitOf(x);
    if (s === undefined) return;
    if (!s) {
      if (solo) return solo();
      return toast({ tone: 'info', title: `${x.tag.code} 不在团队里`, body: '照常结账' });
    }
    // 团里有人先离场了：只能整团一起结（服务端 TEAM_SETTLE_TOGETHER，Codex 安全审查 0fc9eca），不给「自己结清」
    if (s.leftAt) return toast({ tone: 'info', title: `${x.tag.code} 已经离场了`, body: '等团队一起结账：打开团里还在的手牌，同组一起勾上结' });
    // 团里有人先离场了，或这张就是主手牌（团员挂主的消费算在它上面，2026-12-04 收银需求 12）：不给「本人全部自己结清」
    const together = s.members.some((m) => m.left) || (s.master && s.members.some((m) => !m.master && !m.left));
    if (solo) {
      const r = await o.askFor({
        title: TITLE,
        prompt: together ? `${teamSplitText(s)}。${s.master ? '主手牌要先走的办离场（收全团的预付），或和团里一起结账' : '团里已有人先离场，要走先办离场，或团队一起结账'}` : teamSplitText(s),
        options: [
          { label: '本人先离场', sub: s.payMode === 'all_master' || s.master ? '记在团里，最后一起结账' : '自付的部分先收成预付，其余记在主手牌上', value: 'leave' },
          ...(together ? [] : [{ label: '本人全部自己结清', sub: '照单独结账：这张手牌的账自己付', value: 'solo' }]),
        ],
      });
      if (r === 'solo') return solo();
      if (r !== 'leave') return;
    }
    await finish(x, s, true);
  };

  /** 离场的后半段：要收的预付先收（够了才走）→（confirm 时再问一句）→ 办离场（带操作编号，结果待确认照前台的做法） */
  const finish = async (x: VisitDetail, first: TeamSplit, confirm: boolean) => {
    let s: TeamSplit | null | undefined = first;
    if (s.blockers.length) return toast({ tone: 'error', title: '现在不能离场', body: s.blockers[0] });
    if (s.needPrepay > 0) {
      if (!(await collect(x, s))) return;
      s = await splitOf(x);
      if (!s) return;
      if (s.needPrepay > 0) return toast({ tone: 'error', title: `还差 ${formatYuan(s.needPrepay)} 的预付`, body: '再收一笔，或团队一起买单' });
    }
    const after = s.master ? '手牌留在团里等最后一起结账' : '手牌收回、可以再发给别的客人，账挂在团里跟主手牌一起结';
    if (confirm) {
      const ok = await o.askFor({ title: TITLE, prompt: `${teamSplitText(s)}。离场以后门票计到此刻、账单锁住，${after}`, options: [{ label: '确认离场', value: 'go' }] });
      if (ok !== 'go') return;
    }
    const team = s.teamName;
    const done = await leaveOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/team-leave`,
      body: { clientKey: key },
      tagCodes: [x.tag.code],
      summary: `团队「${team}」手牌 ${x.tag.code} 先离场`,
      amount: null,
    }));
    if (!done) return;
    o.refreshTeam([x.id]);
    void qc.invalidateQueries({ queryKey: ['team-leaves'] });
    toast({ tone: 'success', title: `手牌 ${x.tag.code} 已离场`, body: s.master ? '团里其他人走的时候一起结账' : `手牌收回可以再发；主手牌 ${s.masterTagCode ?? ''} 走的时候一起结账` });
  };

  /** 选过「本人全部自己结清」「团队一起买单」以后：同一张牌、同样的勾选再按结账就直接收款，不再问 */
  const passed = useRef('');
  /**
   * 结账（1205-11：回车、「结账」按钮、命令「结账」）：团队里不是主手牌、还没离场、团里还有别人在的成员，默认「挂主离场」——
   * 只收超出套餐的（没有就不收钱），手牌收回。主手牌、不是团队的、已经离场的、团里最后一位还在的照常结账（pay）；没有同行组的不用问服务端。
   * payIds 是这次勾了结的，mateIds 是同组在店的全部，skip 改「这次不结」的几张
   */
  const checkout = async (x: VisitDetail, c: { pay: () => void; payIds: readonly number[]; mateIds: readonly number[]; skip: (ids: number[]) => void }) => {
    const pick = (ids: readonly number[]) => `${x.id}:${ids.join(',')}`;
    if (!x.group || !c.payIds.includes(x.id) || passed.current === pick(c.payIds)) return c.pay();
    const s = await splitOf(x);
    if (s === undefined) return;
    if (!s || s.master || s.leftAt || !s.members.some((m) => !m.left && m.visitId !== x.id)) return c.pay();
    // 团里有人先离场了：只能整团一起结，不给「本人全部自己结清」（同 start，Codex 安全审查 0fc9eca）
    const solo = !s.members.some((m) => m.left);
    const r = await o.askFor({
      title: '结账（团队成员挂主离场）',
      prompt: `${teamSplitText(s)}。回车「挂主离场」：${s.needPrepay > 0 ? `只收超出套餐的 ${formatYuan(s.needPrepay)}` : '不用收钱'}，其余记在主手牌上一起结；手牌收回，可以再发给别的客人`,
      options: [
        { label: '挂主离场', sub: s.needPrepay > 0 ? `先收超出套餐的 ${formatYuan(s.needPrepay)}，再离场` : '套餐里的都挂在主手牌上，直接离场', value: 'leave' },
        ...(solo ? [{ label: '本人全部自己结清', sub: '照单独结账：这张手牌的账自己付', value: 'solo' }] : []),
        { label: '团队一起买单', sub: '团里在店的手牌一起结', value: 'together' },
      ],
    });
    if (r === 'leave') return finish(x, s, false);
    if (r !== 'solo' && r !== 'together') return;
    passed.current = pick(r === 'solo' ? [x.id] : c.mateIds);
    c.skip(r === 'solo' ? c.mateIds.filter((id) => id !== x.id) : []);
    toast({ tone: 'info', title: r === 'solo' ? `只结手牌 ${x.tag.code}` : '团里在店的一起结', body: '再按一次回车收款' });
  };
  return { start, checkout, pending: [{ name: '团队成员离场', op: leaveOp }] };
}

/** 页头「团队待结」：有人先离场、还没一起结账的团；点一下打开还在店的那一张（都走了的打开主手牌） */
export function TeamLeavesBanner({ onOpen }: { onOpen: (visitId: number) => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['team-leaves'], queryFn: () => api.get<{ teams: TeamPendingItem[] }>('/api/frontdesk/team-leaves') });
  useLivePoll(() => qc.invalidateQueries({ queryKey: ['team-leaves'] }), [qc], { intervalMs: 30_000 });
  const teams = list.data?.teams ?? [];
  if (!teams.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-line bg-card px-3 py-2 text-[13px]" data-testid="team-leaves-banner">
      <span className="font-bold text-ink">团队待结</span>
      {teams.map((t) => {
        const id = t.firstStayingVisitId ?? t.masterVisitId;
        return (
          <button
            key={t.groupId}
            type="button"
            disabled={id === null}
            onClick={() => id !== null && onOpen(id)}
            className="rounded-full border border-line px-2.5 py-0.5 text-ink-2 hover:border-yuzu hover:text-ink"
            data-testid={`team-leaves-${t.bookingNo}`}
          >
            {t.teamName} · 已走 <b className="num">{t.leftCount}</b> / 在团 <b className="num">{t.openCount}</b>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 结账中滴了别组的一张牌、要加进这次结账时（收银台排查 2026-12-05）：那张牌所在的团已经有人先离场的话，
 * 服务端要求这个团在店的几张一起结（TEAM_SETTLE_TOGETHER），只加一张结账时才被拒。这里先判断：
 * 是这种团就把这个团在店的几张一起加进来；不是就照旧只加这一张。leftGroupIds 是「团队待结」里的团（与页头共用一份缓存）
 */
export function tagsToAdd<T extends { visit: { groupId: number | null } | null }>(tag: T, inStore: readonly T[], leftGroupIds: ReadonlySet<number>): T[] {
  const g = tag.visit?.groupId ?? null;
  if (g === null || !leftGroupIds.has(g)) return [tag];
  const team = inStore.filter((t) => t.visit?.groupId === g);
  return team.includes(tag) ? team : [tag, ...team];
}

/** 「团队待结」里的团（有人先离场、还没一起结账）的同行组编号 */
export function useLeftTeamGroups(): ReadonlySet<number> {
  const list = useQuery({ queryKey: ['team-leaves'], queryFn: () => api.get<{ teams: TeamPendingItem[] }>('/api/frontdesk/team-leaves') });
  return new Set((list.data?.teams ?? []).map((t) => t.groupId));
}

/** 结账中滴进来别组的牌：加进这次结账的几行（tagsToAdd 定加哪几张，已在这次结账里的不重复加）与提示 */
export function addPlan(
  tag: BoardTag,
  inStore: readonly BoardTag[],
  leftGroupIds: ReadonlySet<number>,
  mates: readonly { visitId: number }[],
): { rows: Mate[]; notice: { tone: 'success'; title: string; body: string } } {
  const add = tagsToAdd(tag, inStore, leftGroupIds).filter((x) => x.visit && !mates.some((m) => m.visitId === x.visit!.id));
  const rows = add.map((x) => ({
    visitId: x.visit!.id,
    tagCode: x.code,
    label: x.visit!.memberName ?? (x.visit!.guestLabel || '散客'),
    amountCents: x.visit!.amountCents,
    lineCount: x.visit!.lineCount,
    merged: true,
  }));
  const body = add.length > 1 ? '这个团已经有人先离场，在店的几张要一起结' : '只这一单一起结，不改同行分组；不要了在左栏取消勾选，或按两次 Esc 放下整组';
  return { rows, notice: { tone: 'success', title: `手牌 ${add.map((x) => x.code).join('、')} 加入这次结账`, body } };
}
