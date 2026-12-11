// 收银台「本人买单（团队先离场）」（8.3.39，店主 2026-12-03《发卡台与收银台优化 PRD》I09 / Package 5；docs/CASHIER_V8326.md 第 31 节）：
//   · 团队的手牌按「单独结账」或命令「本人买单（团队先离场）」：先问本人先离场还是本人全部自己结清（后者照旧单独结账）；
//   · 离场以后这张手牌门票计到此刻、账单锁住，手牌照旧在团里；页头「团队待结」列出有人先离场、还没一起结账的团，点一下打开在店的那一张。
//   · 1205-11（店主 2026-12-05）：离场以后不是主手牌的手牌收回（服务端换到「原牌号离」的占位牌上），实体手牌马上能再发。
// 收银台改版 ⑥（店主 2026-12-07 CX20–CX25，docs/CASHIER_REVAMP.md 第 12 节）：
//   · CX20 / CX21 团员离场走结账：团员按 F12 / 回车（「结账」按钮、命令「结账」）就是「团员离场」——页面写清转给主手牌多少、自己付多少；
//     有自付的问怎么收，收钱与离场是同一个操作编号、同一个事务（服务端记成这张牌的「预付当前消费」，最后一起结账时抵扣）；
//     没有自付的直接离场（全部挂主的写「全部挂主，直接离场」），门票停表、放牌，不出 ¥0 的单。另给「团队一起买单」与（没人先走时）「本人全部自己结清」；
//   · CX23 负责人（主手牌）先离场：定金按服务端估的数（全团此刻应收，套餐团再比套餐价 × 人数）收，可以往上改、不能往下改；
//     预授权为辅：命令里另给「登记预授权」，页头「团队预授权」横幅做单（必须填完成参考号）、撤销（cashierDeskTeamPreauth.tsx）；
//   · CX24 负责人走后挂主超过定金 + 预授权：问的那一句里写出来、离场以后再提醒一次（服务端同时通知值班经理，每个团一次）。

import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { BoardTag, VisitDetail } from '@shared/frontdesk';
import { exposureText, GROUP_PAY_MODE_LABELS, type TeamPendingItem, type TeamSplit } from '@shared/group-reception';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { MAX_TAG_DEPOSIT, TAG_DEPOSIT_METHOD_LABELS } from '@shared/tag-deposit';
import { PREAUTH_REF_PATTERN, normalizePreauthRef, type TeamPreauth } from '@shared/team-preauth';
import { useToast } from '../../components/Toast';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useSession } from '../../lib/session';
import { useFrontdeskOp } from '../frontdesk/pending';
import type { Ask, Mate } from './cashierDeskModel';

type VisitOp = ReturnType<typeof useFrontdeskOp<VisitDetail>>;
type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
const TITLE = '本人买单（团队先离场）';
/** 离场一起收的钱只收现金类（储值扣的结账时退回原卡、不抵） */
const LEAVE_METHODS = ['cash', 'wechat', 'alipay', 'bank_card'] as const;
type LeaveMethod = (typeof LEAVE_METHODS)[number];

/** CX24：负责人已先走、挂主超过定金 + 预授权时的一句（没超为空） */
const overText = (s: TeamSplit) => (s.exposure && s.exposure.over > 0 ? `。注意：负责人已先离场，${exposureText(s.exposure)}${s.exposure.notified ? '（已通知值班经理）' : ''}，只提醒、不拦` : '');

/** 分账说给收银员听的一段（问的时候显示） */
function teamSplitText(s: TeamSplit): string {
  const head = `团队「${s.teamName}」（${s.bookingNo}）· ${GROUP_PAY_MODE_LABELS[s.payMode]}`;
  if (s.master) {
    // 还没选票种的成员（排查 #11）：门票不在全团应收里，照 CQ15 由最后结账的人补，先提醒一句
    const noTicket = s.noTicketTags?.length ? `；手牌 ${s.noTicketTags.join('、')} 还没选票种，门票不在全团应收里（最后一起结账时补）` : '';
    const e = s.estimate;
    const est = e
      ? `定金估 ${formatYuan(e.amount)}（全团此刻应收 ${formatYuan(e.teamDue)}${e.perPerson ? `，${s.dealPrice != null ? '成交价' : '套餐'} ${formatYuan(e.perPerson)} × ${e.headcount} 人` : ''}）`
      : `全团此刻应收 ${formatYuan(s.teamDue ?? 0)}`;
    const need = s.needPrepay > 0 ? `，至少再收定金 ${formatYuan(s.needPrepay)}（可以多收、不能少收）` : '';
    return `${head}。负责人（主手牌）先走：${est}，已预付 ${formatYuan(s.teamPrepaid ?? 0)}${need}${noTicket}；人走了不能回来、门票停在此刻，多退少补等最后一起结账${overText(s)}`;
  }
  const prepaid = s.prepaid > 0 ? `（已预付 ${formatYuan(s.prepaid)}）` : '';
  const need = s.needPrepay > 0 ? `，现在收 ${formatYuan(s.needPrepay)}` : '';
  const deal = s.dealPrice != null ? `（含团队套餐 1 份 ${formatYuan(s.dealPrice)}）` : '';
  return `${head}。手牌 ${s.tagCode}：本人应付 ${formatYuan(s.selfAmount)}，转给主手牌 ${s.masterTagCode ?? ''} ${formatYuan(s.masterAmount)}${deal}${prepaid}${need}${overText(s)}`;
}

/** CX20 / CX21：团员离场那一项的字 */
const leaveLabel = (s: TeamSplit) => (s.needPrepay > 0 ? `收 ${formatYuan(s.needPrepay)} 后离场` : s.payMode === 'all_master' ? '全部挂主，直接离场' : '没有自付，直接离场');

export function useTeamLeave(o: { v: VisitDetail | null; askFor: AskFor; refreshTeam: (ids: number[]) => void; depositOp: VisitOp; maxCents: number | undefined }) {
  const toast = useToast();
  const qc = useQueryClient();
  const staffName = useSession().staff.displayName;
  const leaveOp = useFrontdeskOp<VisitDetail>({ type: 'team_leave', visitId: o.v?.id ?? null, staffName, pick: (found) => ('visit' in found ? found.visit : null) });
  // CX23：预授权的登记、做单、撤销（对象是团的主手牌，回的也是它；横幅上点的不一定是这时打开的那张，所以不按手牌认）
  const preauthOp = useFrontdeskOp<VisitDetail>({ type: 'team_preauth', visitId: null, staffName, pick: (found) => ('visit' in found ? found.visit : null) });
  useEffect(() => {
    if (leaveOp.state.phase === 'error') toast({ tone: 'error', title: '没离场成', body: leaveOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveOp.state]);
  useEffect(() => {
    if (preauthOp.state.phase === 'error') toast({ tone: 'error', title: '预授权没办成', body: preauthOp.state.message });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preauthOp.state]);
  const splitOf = async (x: VisitDetail): Promise<TeamSplit | null | undefined> => {
    try {
      return (await api.get<{ split: TeamSplit | null }>(`/api/frontdesk/visits/${x.id}/team-split`)).split;
    } catch (e) {
      toast({ tone: 'error', title: '团队的分账没取回来', body: errorMessage(e) });
      return undefined;
    }
  };
  const max = () => Math.min(MAX_TAG_DEPOSIT, o.maxCents ?? MAX_TAG_DEPOSIT);

  /** CX23：登记一笔预授权（定金为主、预授权为辅）：金额、POS 参考号、有效期、担保人 */
  const registerPreauth = async (x: VisitDetail, s: TeamSplit) => {
    const title = '登记预授权';
    const a = await o.askFor({ title, prompt: `团队「${s.teamName}」：POS 上冻结了多少？（预授权不是收进来的钱，钱在最后一起结账时按刷卡记）`, placeholder: '预授权金额' });
    if (!a) return;
    const amount = parseYuan(a);
    if (amount === null || amount <= 0 || amount > MAX_TAG_DEPOSIT) return toast({ tone: 'error', title: '金额没看懂', body: '只输数字，例如 5000' });
    const ref = await o.askFor({ title, prompt: `预授权 ${formatYuan(amount)}：POS 小票上的参考号`, placeholder: '4–32 位字母或数字', swipe: 'off' });
    if (!ref) return;
    const posRef = normalizePreauthRef(ref);
    if (!PREAUTH_REF_PATTERN.test(posRef)) return toast({ tone: 'error', title: '参考号不对', body: 'POS 小票上的参考号：4–32 位字母或数字' });
    const days = await o.askFor({
      title,
      prompt: '有效期（照 POS 小票；到期前 1 天收银台提醒做单或撤销）',
      options: [1, 3, 7, 30].map((d) => ({ label: `${d} 天`, value: String(d) })),
    });
    if (!days) return;
    const who = await o.askFor({ title, prompt: '担保人（持卡人或对接人；担保手续线下办，这里只记名字）', placeholder: '担保人' });
    if (!who?.trim()) return;
    const expiresAt = new Date(Date.now() + Number(days) * 86_400_000).toISOString();
    const done = await preauthOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/team-preauths`,
      body: { clientKey: key, amount, posRef, expiresAt, guarantor: who.trim() },
      tagCodes: [x.tag.code],
      summary: `团队「${s.teamName}」预授权 ${formatYuan(amount)}（POS ${posRef}）`,
      amount,
    }));
    if (!done) return;
    void qc.invalidateQueries({ queryKey: ['team-preauths'] });
    toast({ tone: 'success', title: `预授权 ${formatYuan(amount)} 登记好了`, body: '做单（完成）时要填完成参考号；到期前 1 天收银台提醒' });
  };

  /** CX23：横幅上的做单（必须填完成参考号）、撤销（写原因） */
  const preauthAct = async (p: TeamPreauth, action: 'complete' | 'void') => {
    const title = action === 'complete' ? '预授权做单' : '撤销预授权';
    if (action === 'complete') {
      const a = await o.askFor({
        title,
        prompt: `团队「${p.teamName}」预授权 ${formatYuan(p.amount)}（POS ${p.posRef}）：做单多少？直接回车 = ${formatYuan(p.amount)}`,
        placeholder: '做单金额',
        fallback: centsToInput(p.amount),
      });
      if (!a) return;
      const amount = parseYuan(a);
      if (amount === null || amount <= 0 || amount > p.amount) return toast({ tone: 'error', title: `做单金额在 ¥0.01–${formatYuan(p.amount)} 之间`, body: '不能超过预授权金额' });
      const ref = await o.askFor({ title, prompt: `做单 ${formatYuan(amount)}：POS 小票上的完成参考号（必填）`, placeholder: '4–32 位字母或数字', swipe: 'off' });
      if (!ref) return;
      const completedRef = normalizePreauthRef(ref);
      if (!PREAUTH_REF_PATTERN.test(completedRef)) return toast({ tone: 'error', title: '完成参考号不对', body: 'POS 小票上的参考号：4–32 位字母或数字' });
      const done = await preauthOp.submit((key) => ({
        url: `/api/frontdesk/team-preauths/${p.id}/complete`,
        body: { clientKey: key, completedRef, amount },
        tagCodes: [p.masterTagCode],
        summary: `团队「${p.teamName}」预授权做单 ${formatYuan(amount)}（完成参考号 ${completedRef}）`,
        amount,
      }));
      if (!done) return;
      toast({ tone: 'success', title: `预授权做单 ${formatYuan(amount)}`, body: '钱在团队最后一起结账时按刷卡记（参考号照填）' });
    } else {
      const reason = await o.askFor({
        title,
        prompt: `团队「${p.teamName}」预授权 ${formatYuan(p.amount)}（POS ${p.posRef}）：POS 上撤了以后在这里登记，写原因`,
        placeholder: '撤销原因（至少 2 个字）',
      });
      if (!reason || reason.trim().length < 2) return;
      const done = await preauthOp.submit((key) => ({
        url: `/api/frontdesk/team-preauths/${p.id}/void`,
        body: { clientKey: key, reason: reason.trim() },
        tagCodes: [p.masterTagCode],
        summary: `撤销团队「${p.teamName}」预授权 ${formatYuan(p.amount)}`,
        amount: null,
      }));
      if (!done) return;
      toast({ tone: 'success', title: '预授权撤销了', body: `团队「${p.teamName}」${formatYuan(p.amount)}` });
    }
    void qc.invalidateQueries({ queryKey: ['team-preauths'] });
  };

  /**
   * 本人买单：团队的手牌先问「本人先离场 / 本人全部自己结清」（solo = 照旧单独结账）；不是团队的直接 solo（没给 solo 的说一句）。
   * 主手牌（负责人）另给「登记预授权」（CX23）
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
    if (s.master) {
      const r = await o.askFor({
        title: TITLE,
        prompt: teamSplitText(s),
        options: [
          { label: '负责人先离场', sub: s.needPrepay > 0 ? `先收定金（至少 ${formatYuan(s.needPrepay)}），人走了不能回来` : '定金够了，直接离场；人走了不能回来', value: 'leave' },
          { label: '登记预授权', sub: '定金为主、预授权为辅：记金额、POS 参考号、有效期、担保人', value: 'preauth' },
        ],
      });
      if (r === 'preauth') return registerPreauth(x, s);
      if (r === 'leave') return finish(x, s, s.needPrepay === 0);
      return;
    }
    // 团里有人先离场了：不给「本人全部自己结清」；选了套餐按成交价收的也不给（TD8，套餐由主手牌最后一起结）
    const together = s.members.some((m) => m.left) || s.dealPrice != null;
    if (solo) {
      const r = await o.askFor({
        title: TITLE,
        prompt: together ? `${teamSplitText(s)}。${s.dealPrice != null ? '这个团选了套餐，套餐由主手牌最后一起结' : '团里已有人先离场'}，要走先办离场，或团队一起结账` : teamSplitText(s),
        options: [
          { label: '本人先离场', sub: s.needPrepay > 0 ? `自己付 ${formatYuan(s.needPrepay)}，挂主的记在团里` : '挂主的记在团里，最后一起结账', value: 'leave' },
          ...(together ? [] : [{ label: '本人全部自己结清', sub: '照单独结账：这张手牌的账自己付', value: 'solo' }]),
        ],
      });
      if (r === 'solo') return solo();
      if (r !== 'leave') return;
      return finish(x, s, false);
    }
    await finish(x, s, true);
  };

  /**
   * 离场的后半段（CX20 / CX23）：要收的钱问清楚（成员按此刻自付还差的、负责人定金至少估的数）→ 收钱与离场一个操作编号、一个事务
   * （结果待确认照前台的做法）；不用收钱的 confirm 时再问一句。页面看到的转给主手牌、自己付的金额带给服务端核对
   */
  const finish = async (x: VisitDetail, s: TeamSplit, confirm: boolean) => {
    if (s.blockers.length) return toast({ tone: 'error', title: '现在不能离场', body: s.blockers[0] });
    let payments: { method: LeaveMethod; amount: number; ref: string }[] | undefined;
    if (s.needPrepay > 0) {
      let amount = s.needPrepay;
      if (s.master) {
        // CX23：定金可以往上改、不能往下改
        const a = await o.askFor({ title: TITLE, prompt: `${teamSplitText(s)}。定金收多少？直接回车 = ${formatYuan(s.needPrepay)}`, placeholder: '定金金额', fallback: centsToInput(s.needPrepay) });
        if (!a) return;
        const v = parseYuan(a);
        if (v === null || v < s.needPrepay || v > max()) {
          return toast({
            tone: 'error',
            title: v !== null && v > max() ? `一笔最多 ${formatYuan(max())}` : `定金不能少于 ${formatYuan(s.needPrepay)}`,
            body: '可以多收、不能少收；只输数字，例如 5000',
          });
        }
        amount = v;
      }
      const method = (await o.askFor({
        title: TITLE,
        prompt: `${s.master ? '负责人的定金' : `手牌 ${s.tagCode} 自己付的`} ${formatYuan(amount)}，怎么收？（只收现金类：储值扣的结账时退回原卡、不抵）`,
        options: LEAVE_METHODS.map((k) => ({ label: TAG_DEPOSIT_METHOD_LABELS[k], value: k })),
      })) as LeaveMethod | null;
      if (!method || !LEAVE_METHODS.includes(method)) return;
      payments = [{ method, amount, ref: '' }];
    } else if (confirm) {
      const after = s.master ? '人走了不能回来，手牌留在团里等最后一起结账' : '手牌收回、可以再发给别的客人，挂主的记在团里跟主手牌一起结';
      const ok = await o.askFor({ title: TITLE, prompt: `${teamSplitText(s)}。离场以后门票停在此刻、账单锁住，${after}`, options: [{ label: s.master ? '负责人离场' : leaveLabel(s), value: 'go' }] });
      if (ok !== 'go') return;
    }
    const team = s.teamName;
    const paid = payments?.reduce((n, p) => n + p.amount, 0) ?? 0;
    const done = await leaveOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/team-leave`,
      body: { clientKey: key, ...(payments ? { payments } : {}), expectedMaster: s.masterAmount, expectedSelf: s.selfAmount },
      tagCodes: [x.tag.code],
      summary: `团队「${team}」手牌 ${x.tag.code} ${s.master ? '负责人先离场' : '团员离场'}${paid ? `，收 ${formatYuan(paid)}` : ''}`,
      amount: paid || null,
    }));
    if (!done) return;
    o.refreshTeam([x.id]);
    void qc.invalidateQueries({ queryKey: ['team-leaves'] });
    toast({
      tone: 'success',
      title: `手牌 ${x.tag.code} 已离场${paid ? `，收了 ${formatYuan(paid)}` : ''}`,
      body: s.master ? '团员照旧能挂主；团里其他人走的时候一起结账' : `转给主手牌 ${s.masterTagCode ?? ''} ${formatYuan(s.masterAmount)}；手牌收回可以再发`,
    });
    // CX24：负责人已先走的团，挂主超过定金 + 预授权再提醒一次（服务端同时通知值班经理，每个团一次）
    const after = await splitOf(x);
    if (after?.exposure && after.exposure.over > 0) toast({ tone: 'error', title: '团队挂主超过定金', body: `${exposureText(after.exposure)}；已通知值班经理，只提醒、不拦` });
  };

  /** 选过「本人全部自己结清」「团队一起买单」以后：同一张牌、同样的勾选再按结账就直接收款，不再问 */
  const passed = useRef('');
  /**
   * 结账（CX20：回车、F12、「结账」按钮、命令「结账」）：团队里不是主手牌、还没离场、团里还有别人在的成员，就是「团员离场」——
   * 写清转给主手牌多少、自己付多少；有自付的接着问怎么收，没有的选这一项就离场（CX21「全部挂主，直接离场」）。
   * 主手牌、不是团队的、已经离场的、团里最后一位还在的照常结账（pay）；没有同行组的不用问服务端。
   * payIds 是这次勾了结的，mateIds 是同组在店的全部，skip 改「这次不结」的几张
   */
  const checkout = async (x: VisitDetail, c: { pay: () => void; payIds: readonly number[]; mateIds: readonly number[]; skip: (ids: number[]) => void }) => {
    const pick = (ids: readonly number[]) => `${x.id}:${ids.join(',')}`;
    if (!x.group || !c.payIds.includes(x.id) || passed.current === pick(c.payIds)) return c.pay();
    const s = await splitOf(x);
    if (s === undefined) return;
    if (!s || s.master || s.leftAt || !s.members.some((m) => !m.left && m.visitId !== x.id)) return c.pay();
    if (s.blockers.length) return toast({ tone: 'error', title: '现在不能离场', body: s.blockers[0] });
    // 团里有人先离场了：只能整团一起结，不给「本人全部自己结清」（同 start，Codex 安全审查 0fc9eca）；选了套餐的也不给（TD8）
    const solo = !s.members.some((m) => m.left) && s.dealPrice == null;
    const r = await o.askFor({
      title: '结账（团员离场）',
      prompt: `${teamSplitText(s)}。回车「${leaveLabel(s)}」：挂主的记在团里，由主手牌最后一起结；门票停在此刻，手牌收回、可以再发给别的客人`,
      options: [
        {
          label: leaveLabel(s),
          sub: s.needPrepay > 0 ? `自己付 ${formatYuan(s.needPrepay)}（下一步选怎么收），转给主手牌 ${formatYuan(s.masterAmount)}` : `转给主手牌 ${formatYuan(s.masterAmount)}，不收钱、不出单`,
          value: 'leave',
        },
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
  return {
    start,
    checkout,
    preauthAct,
    pending: [
      { name: '团队成员离场', op: leaveOp },
      { name: '团队预授权', op: preauthOp },
    ],
  };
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
