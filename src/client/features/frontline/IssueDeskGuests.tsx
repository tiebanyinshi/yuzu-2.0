/**
 * 发卡台（IssueDeskPage）「在店客人」的几块：右上在店已登记、右下的客人待处理和客人卡，还有客人卡上那九个动作。
 * 画面只管画，状态都在 IssueDeskPage 里，全靠 props；动作要用的东西（就地问一句、提示、接口的收尾）也由页面传进来。
 */
import { useEffect, useRef } from 'react';
import type { NavigateFunction } from 'react-router';
import { awayUntilText } from '@shared/away-lock';
import { areaLabel } from '@shared/desk-areas';
import { kidsCount, kidsLabel, NO_KIDS, normalizeTagCode, tagArea, tagBlockedText, ZONE_LABELS, type BoardTag, type BoardVisit, type VisitDetail } from '@shared/frontdesk';
import { INCIDENT_KIND_LABELS, type IncidentKind } from '@shared/frontdesk-risk';
import type { GuestHandledRow, PendingGuest } from '@shared/guest-pending';
import { formatYuan, parseYuan } from '@shared/money';
import { api } from '../../lib/api';
import { cn, formatDateTime, formatRecent, formatTime } from '../../lib/utils';
import { retryPost } from '../../lib/retryPost';
import { LoadFailed } from '../../components/LoadFailed';
import type { useToast } from '../../components/Toast';
import { Button, Kbd, Segmented, Skeleton } from '../../components/ui';
import type { useAsk } from './deskKit';
import { openPrebill } from '../frontdesk/hotkeys';
import { billSubtotalOf } from './cashierDeskModel';
import { visitMarked, type AskTagFn, type IssueGroup } from './issueDeskModel';
import type { useDeskMember } from './deskMember';
import { HandledDays } from '../frontdesk/HandledDays';
import { VisitStatusChips } from '../frontdesk/parts';
import { PendingPanel, type useFrontdeskOp } from '../frontdesk/pending';
import { FRONTLINE_PATHS } from './frontlinePaths';
import { GuestKids } from './IssueDeskKids';
import { awayDeskLink, issueDeskAwayAct } from './cashierDeskAway';
import { stayMinutes, stayText, useGuestRules, type useBoard, type useVisit } from '../frontdesk/queries';

/** 右上：在店已登记（一组一行，主牌打头） */
export function IssueDeskGroups({
  board,
  groups,
  group,
  serving,
  cats,
  now,
  cancelling,
  setGroupCur,
  cmdCancel,
  cmdJoin,
}: {
  board: ReturnType<typeof useBoard>;
  groups: IssueGroup[];
  /** 光标所在的那一组 */
  group: IssueGroup | undefined;
  serving: boolean;
  cats: string[];
  now: number;
  cancelling: boolean;
  setGroupCur: (i: number) => void;
  cmdCancel: (g: IssueGroup, only?: BoardTag) => Promise<unknown>;
  cmdJoin: (g: IssueGroup) => void;
}) {
  const rules = useGuestRules();
  return (
    <section className="flex min-h-0 w-full shrink-0 flex-col rounded-[14px] border border-line bg-card lg:w-[clamp(300px,35cqw,440px)]" data-testid="issue-groups">
      <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 border-b border-line px-4 py-3">
        <h2 className="text-[14px] font-bold">在店已登记</h2>
        <span className="num text-[12px] text-ink-3">
          {groups.length} 组 · {groups.reduce((n, g) => n + g.tags.length, 0)} 张
        </span>
        <span className="ml-auto text-[12px] text-ink-3">
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选择
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {groups.length === 0 && !board.isPending && <p className="px-2 py-8 text-center text-[13px] text-ink-3">现在没有在店的手牌。</p>}
        {groups.map((g, i) => {
          const on = !serving && g.key === group?.key;
          const male = g.tags.filter((t) => t.zone === 'male').length;
          const female = g.tags.filter((t) => t.zone === 'female').length;
          // 1 米以下儿童（店主 2026-12-17）：这一组的牌上一共记了几位（不占牌）
          const kids = g.tags.reduce((k, t) => ({ boys: k.boys + (t.visit!.kids?.boys ?? 0), girls: k.girls + (t.visit!.kids?.girls ?? 0) }), NO_KIDS);
          // 客人待处理的几样、处理过的浴票、外出（店主 2026-12-02 补）：有标记的牌列出色标，几张牌的组在色标前写牌号；类型上一行已经写了，不再标
          const marked = g.tags.filter((t) => visitMarked(t.visit!, now, rules));
          return (
            <div key={g.key} className={cn('mb-1.5 rounded-[10px] border', on ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2')}>
              <button type="button" onClick={() => setGroupCur(i)} aria-pressed={on} className="flex w-full items-center gap-3 px-3 py-2 text-left" data-testid={`group-${g.lead.code}`}>
                <span className="num w-[72px] shrink-0 text-[18px] font-bold">{g.lead.code}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold">
                    {g.tags.length} 人 · 男 {male} 女 {female}
                    {(() => {
                      const count = new Map<string, number>();
                      for (const t of g.tags) if (t.visit!.guestCategory && t.visit!.guestCategory !== cats[0]) count.set(t.visit!.guestCategory, (count.get(t.visit!.guestCategory) ?? 0) + 1);
                      return count.size ? ` · ${[...count].map(([c, k]) => `${c} ${k}`).join(' · ')}` : '';
                    })()}
                    {kidsCount(kids) > 0 && (
                      <span className="ml-1.5 rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep" data-testid={`group-kids-${g.lead.code}`}>
                        童 {kidsCount(kids)}（{kidsLabel(kids)}）
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-[12px] text-ink-3">
                    {formatTime(g.latest)} · {[...new Set(g.tags.map((t) => `${ZONE_LABELS[t.zone].short}${t.kind === 'vip' ? ' VIP 柜' : areaLabel(tagArea(t.code))}`))].join('、')}
                  </span>
                  {marked.length > 0 && (
                    <span className="mt-1 flex flex-wrap items-center gap-1">
                      {marked.map((t) => (
                        <span key={t.code} className="inline-flex flex-wrap items-center gap-1">
                          {g.tags.length > 1 && <span className="num text-[12px] font-bold text-ink-2">{t.code}</span>}
                          {/* 手机宽（商米 V3 360 像素）这一栏只有一百多像素：小标放不下时折行，不把清单撑出横向滚动条 */}
                          <VisitStatusChips
                            visit={{ ...t.visit!, guestCategory: undefined }}
                            now={now}
                            testId={`group-tag-${t.code}`}
                            chipClass="max-sm:shrink max-sm:py-1 max-sm:leading-tight max-sm:whitespace-normal"
                          />
                        </span>
                      ))}
                    </span>
                  )}
                </span>
              </button>
              {on && (
                <div className="border-t border-line px-3 py-2">
                  <div className="flex flex-wrap gap-1.5">
                    {g.tags.map((t) => (
                      <span key={t.code} className="flex items-center gap-1 rounded-md border border-line bg-card py-1 pr-1 pl-2 text-[12.5px]">
                        <span className="num font-bold">{t.code}</span> <span className="text-ink-3">{t.visit!.memberName ?? (t.visit!.guestLabel || ZONE_LABELS[t.zone].short)}</span>
                        {kidsCount(t.visit!.kids) > 0 && <span className="font-semibold text-yuzu-deep">带{kidsLabel(t.visit!.kids)}</span>}
                        {g.tags.length > 1 && (
                          <button
                            type="button"
                            onClick={() => void cmdCancel(g, t)}
                            disabled={cancelling}
                            aria-label={`取消手牌 ${t.code}`}
                            className="ml-0.5 h-6 w-6 rounded text-[13px] text-ink-3 hover:bg-paper-3"
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px]">
                    {(() => {
                      const limit = board.data?.rules.selfVoidMinutes ?? 15;
                      const left = limit - Math.max(...g.tags.map((t) => stayMinutes(t.visit!.checkedInAt, now)));
                      return <span className={cn('font-semibold', left > 0 ? 'text-pine' : 'text-ink-3')}>{left > 0 ? `可取消 · 剩 ${left} 分` : '取消需经理'}</span>;
                    })()}
                    <span className="ml-auto flex gap-1.5">
                      <Button variant="secondary" size="sm" onClick={() => cmdJoin(g)} data-testid="group-join">
                        加人 <Kbd>+</Kbd>
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => void cmdCancel(g)} disabled={cancelling} data-testid="group-cancel">
                        取消整组 <Kbd>Del</Kbd>
                      </Button>
                    </span>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 右下：客人待处理（F9）里面的内容；外面那层框留在页面里 */
export function IssueDeskTodos({
  tab,
  setTab,
  list,
  at,
  setAt,
  now,
  canHandle,
  op,
  onHandle,
  onResolved,
  onOpen,
}: {
  tab: 'open' | 'done';
  setTab: (t: 'open' | 'done') => void;
  list: PendingGuest<BoardTag>[];
  /** 光标在第几位；选一位用来访编号认 */
  at: number;
  setAt: (visitId: number) => void;
  now: number;
  /** 能点「已处理」的：前厅部负责人及以上（GP4） */
  canHandle: boolean;
  op: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  onHandle: (g: PendingGuest) => void;
  onResolved: (v: VisitDetail) => void;
  onOpen: (visitId: number) => void;
}) {
  const active = useRef<HTMLLIElement>(null);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  return (
    <>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="text-[14px] font-bold">客人待处理</h2>
        <Segmented
          size="sm"
          ariaLabel="看待处理还是已处理"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'open', label: `待处理 ${list.length}` },
            { value: 'done', label: '已处理' },
          ]}
        />
        <span className="ml-auto text-[12px] text-ink-3 nokeys:hidden">
          {tab === 'open' && (
            <>
              <Kbd>↑</Kbd> <Kbd>↓</Kbd> 选 · <Kbd>Enter</Kbd> {canHandle ? '已处理' : '看客人卡'} ·{' '}
            </>
          )}
          <Kbd>Esc</Kbd> 关
        </span>
      </div>
      {tab === 'open' && list.length > 0 && (
        <p className="mt-1 text-[12.5px] text-ink-2" data-testid="pending-readonly">
          {canHandle ? '结完账自动消掉；人还在店的、上报的，核实后点「已处理」。' : '结完账自动消掉；人还在店的、上报的，核实后告诉前厅部负责人来消。'}
        </p>
      )}
      {op.pending && (
        <div className="mt-2">
          <PendingPanel op={op} onResolved={onResolved} />
        </div>
      )}
      {tab === 'done' ? (
        <HandledDays<GuestHandledRow>
          kind="guest-handled"
          empty="这一天没有处理过的客人。"
          item={(r) => ({ key: r.key, tagCode: r.tagCode, who: r.guest, why: r.reasons.join('；'), how: r.note, byName: r.byName, at: r.at })}
        />
      ) : list.length === 0 ? (
        <p className="mt-2 text-[12.5px] text-ink-3">没有要处理的客人。</p>
      ) : (
        <ul className="mt-2 space-y-1.5" aria-label="客人待处理">
          {list.map((g, i) => (
            <li
              key={g.visitId}
              ref={i === at ? active : undefined}
              className={cn('flex items-center gap-2 rounded-[10px] border px-3 py-2 max-sm:flex-wrap max-sm:justify-end', i === at ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2')}
              data-testid={`pending-${g.tagCode}`}
            >
              <button
                type="button"
                disabled={!!g.leftAt}
                onClick={() => {
                  setAt(g.visitId);
                  onOpen(g.visitId);
                }}
                title={g.leftAt ? '这位客人已经离店' : '打开客人卡'}
                className="min-w-0 flex-1 text-left max-sm:basis-full"
              >
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <span className="num text-[16px] font-bold">{g.tagCode}</span>
                  <span className="text-[12.5px] text-ink-2">{g.guest}</span>
                  <span className="text-[12px] text-ink-3">{g.leftAt ? `${formatDateTime(g.leftAt)} 已离店` : `在店 ${stayText(g.checkedInAt, now)}`}</span>
                </span>
                {g.reasons.map((r, k) => (
                  <span key={k} className="mt-0.5 block text-[13px]">
                    <span className="font-bold text-clay">{r.text}</span>
                    {r.note && (
                      <span className="block text-[12px] text-ink-2">
                        {r.note.text}
                        <span className="text-ink-3">
                          {' '}
                          · {r.note.by} {formatRecent(r.note.at, now)} 记
                        </span>
                      </span>
                    )}
                  </span>
                ))}
              </button>
              {canHandle && (
                <Button
                  variant="primary"
                  size="sm"
                  disabled={op.locked}
                  onClick={() => {
                    setAt(g.visitId);
                    onHandle(g);
                  }}
                  data-testid={`pending-handle-${g.tagCode}`}
                >
                  已处理
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

type GuestCardAct = { name: string; run: (x: VisitDetail) => void };

/** 超时加收谁能做（auth.checkinRisk）：与服务端拒绝时的说法一样（incidents.ts） */
export const SURCHARGE_WHO = '要前厅部负责人、值班经理及以上用自己的账号做';

/** 客人卡上的动作要用的东西：都是页面这一次渲染时的值 */
type GuestCardActsCtx = {
  kit: ReturnType<typeof useAsk>;
  /** 问牌号的那几句（滴卡填进去） */
  askTag: AskTagFn;
  toast: ReturnType<typeof useToast>;
  navigate: NavigateFunction;
  board: ReturnType<typeof useBoard>;
  tags: BoardTag[];
  cats: string[];
  now: number;
  swapReasons: readonly string[];
  incidentOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  swapOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  after: (x: { id: number }, title: string, body?: string) => void;
  fail: (e: unknown, title: string) => void;
  setSwapDlg: (open: boolean) => void;
  /** 能不能自己做超时加收（auth.checkinRisk，与服务端同一条权限）：这一页不做当场授权（店主 2026-12-02，docs/FRONTLINE_MERGE.md） */
  canSurcharge: boolean;
  /** 收银台改版 ⑦：挂会员、撤下会员、设消费密码（与收银台同一套，deskMember.tsx） */
  member: Pick<ReturnType<typeof useDeskMember>, 'attach' | 'detach' | 'setPin'>;
};

/** 客人卡上的动作：数字键 1–9 */
export function guestCardActs({
  kit,
  askTag,
  toast,
  navigate,
  board,
  tags,
  cats,
  now,
  swapReasons,
  incidentOp,
  swapOp,
  after,
  fail,
  setSwapDlg,
  canSurcharge,
  member,
}: GuestCardActsCtx): GuestCardAct[] {
  /** 登记一条异常（提醒、加收、上报、外出、返回、未结离店），接口同柚子发卡台的异常处置 */
  const incident = async (x: VisitDetail, kind: IncidentKind, body: Record<string, unknown>, summary: string, amount: number | null = null, say?: string) => {
    const done = await incidentOp.submit((key) => ({ url: `/api/frontdesk/visits/${x.id}/incidents`, body: { clientKey: key, kind, ...body }, tagCodes: [x.tag.code], summary, amount }));
    if (done) after(x, `手牌 ${x.tag.code}：${INCIDENT_KIND_LABELS[kind]}记下了`, say);
  };
  const cardNote = async (x: VisitDetail) => {
    const scope = x.group
      ? await kit.askFor({
          title: '备注',
          prompt: '记给谁？',
          options: [
            { label: '这一位客人', sub: `手牌 ${x.tag.code}`, value: 'single' },
            { label: '同组的都记上', sub: `同行组 ${x.group.groupNo}`, value: 'group' },
          ],
        })
      : 'single';
    if (!scope) return;
    const note = await kit.askFor({ title: '备注', prompt: '写一句备注，回车记下', placeholder: '例如 客人对花生过敏' });
    if (!note) return;
    try {
      await retryPost<VisitDetail>(`/api/frontdesk/visits/${x.id}/remarks`, { scope: scope === 'group' ? 'group' : 'single', note: note.slice(0, 200) });
      after(x, '备注记下了');
    } catch (e) {
      fail(e, '备注尚未确认，请核对后按原内容重试');
    }
  };
  const cardCategory = async (x: VisitDetail) => {
    const c = await kit.askFor({ title: '改类型', prompt: `手牌 ${x.tag.code} 改成哪一种？`, options: cats.map((y) => ({ label: y, value: y })) });
    if (!c) return;
    try {
      await api.post<VisitDetail>(`/api/frontdesk/visits/${x.id}/category`, { category: c });
      after(x, `手牌 ${x.tag.code} 改成${c}`);
    } catch (e) {
      fail(e, '类型没改成');
    }
  };
  /** 换牌（两个台都能换，规矩一样）：新牌号 → 原因 → 原牌怎么处理 */
  const cardSwap = async (x: VisitDetail) => {
    const raw = await askTag('any', { title: '换手牌', prompt: `手牌 ${x.tag.code} 换成哪一张？敲新牌号回车，或刷新牌`, placeholder: '新牌号' });
    if (!raw) return;
    const c = normalizeTagCode(raw);
    const target = tags.find((t) => t.code === c);
    const problem = !target
      ? `没有牌号 ${c}`
      : target.code === x.tag.code
        ? '这就是客人现在的手牌'
        : target.zone !== x.zone
          ? `${c} 是${ZONE_LABELS[target.zone].title}牌，客人是${ZONE_LABELS[x.zone].title}`
          : target.visit
            ? `${c} 已经在店里用着`
            : tagBlockedText(target);
    if (problem || !target) return toast({ tone: 'error', title: '这张牌换不了', body: problem ?? '' });
    // 「VIP 柜只给会员等级够的用」没开（默认）时谁都能用，照普通柜往下问；开着才要授权（与换牌框、发牌同一条）
    if (board.data?.rules.vipMemberOnly && target.kind === 'vip' && (x.memberGrade?.lockerLevel ?? 0) < (target.vipLevel ?? 0)) {
      toast({ tone: 'info', title: `${c} 是 VIP 柜，这位客人的档级不够`, body: '要值班经理授权，在换牌框里办' });
      return setSwapDlg(true);
    }
    const reason = await kit.askFor({
      title: '换手牌',
      prompt: `${x.tag.code} → ${c}，为什么换？`,
      options: swapReasons.map((r) => ({ label: r, value: r })),
      placeholder: '也可以直接敲原因',
      tooShort: '换牌原因至少写 2 个字',
    });
    if (!reason) return;
    const fee = board.data?.rules.lostTagFeeCents ?? 0;
    const old = await kit.askFor({
      title: '换手牌',
      prompt: `原来那张 ${x.tag.code} 怎么处理？`,
      options: [
        { label: '不锁', sub: '原牌还在、还能发', value: 'keep' },
        { label: '锁起来', sub: '丢了或坏了，不能再发', value: 'lock' },
        ...(fee > 0 ? [{ label: `锁起来，并收丢牌赔偿 ${formatYuan(fee)}`, sub: '赔偿挂到客人账单上', value: 'fee' }] : []),
      ],
    });
    if (!old) return;
    const lockOld = old !== 'keep';
    const charge = old === 'fee';
    const done = await swapOp.submit((key) => ({
      url: `/api/frontdesk/visits/${x.id}/swap`,
      body: { clientKey: key, toTagCode: c, reason, lockOld, lostFee: charge ? fee : null, lost: lockOld && reason === '手牌丢失', vipGrantId: null },
      tagCodes: [x.tag.code, c],
      summary: `换牌 ${x.tag.code} → ${c}（${reason}）`,
      amount: charge ? fee : null,
    }));
    if (done) after(x, `已换牌：${x.tag.code} → ${c}`, lockOld ? `原牌 ${x.tag.code} 已锁` : undefined);
  };
  const cardGroup = async (x: VisitDetail) => {
    const pick = await kit.askFor({
      title: '同行调整',
      prompt: `手牌 ${x.tag.code}${x.group ? `（同行组 ${x.group.groupNo}）` : '（现在单独一位）'}`,
      options: [{ label: '与在店客人同行', sub: '输对方任意一张手牌，并到他那一组', value: 'join' }, ...(x.group ? [{ label: '退出同行', sub: '从这一组分出来，单独一组', value: 'leave' }] : [])],
    });
    if (!pick) return;
    try {
      if (pick === 'leave') {
        await api.post<VisitDetail>(`/api/frontdesk/visits/${x.id}/group`, { action: 'leave' });
        return after(x, `手牌 ${x.tag.code} 退出同行，单独一组`);
      }
      const raw = await askTag('inStore', { title: '同行调整', prompt: '对方的手牌号？敲牌号回车，或刷对方的牌', placeholder: '牌号' });
      if (!raw) return;
      const t = tags.find((y) => y.code === normalizeTagCode(raw));
      if (!t?.visit) return toast({ tone: 'error', title: `在店的手牌里没有「${normalizeTagCode(raw)}」` });
      if (t.visit.id === x.id) return toast({ tone: 'info', title: '这就是他自己的牌' });
      await api.post<VisitDetail>(`/api/frontdesk/visits/${x.id}/group`, { action: 'join', targetVisitId: t.visit.id });
      after(x, `手牌 ${x.tag.code} 和 ${t.code} 同行了`);
    } catch (e) {
      fail(e, '同行没调成');
    }
  };
  const cardIncident = async (x: VisitDetail) => {
    const k = await kit.askFor({
      title: '异常处置',
      prompt: `手牌 ${x.tag.code} · 在场 ${stayText(x.checkedInAt, now)} · 已挂 ${formatYuan(x.bill.amountCents)}`,
      options: [
        { label: '提醒', sub: '记一条「已提醒」，不算已处理', value: 'remind' },
        // 没有这项权限的照样列着、写清找谁：原来填完金额、原因才被拒，拒绝的话还叫人「当场授权」，页面上没有地方授权（试营业前排查，2026-12-31）
        { label: '超时加收', sub: canSurcharge ? '挂一笔到这张牌上，结账时一起收' : SURCHARGE_WHO, value: 'surcharge' },
        { label: '上报', sub: '写清情况，进「客人待处理」，马上通知前厅部负责人', value: 'report' },
        { label: '未结离店', sub: '客人走了没结账；钱收齐自动消掉', value: 'unsettled' },
      ],
    });
    if (!k) return;
    if (k === 'remind') {
      const note = await kit.askFor({ title: '提醒', prompt: '说了什么？可以空着直接回车', placeholder: '例如 提醒已超 12 小时', fallback: '' });
      if (note === null) return;
      return incident(x, 'remind', { note }, '已提醒');
    }
    if (k === 'surcharge') {
      if (!canSurcharge) return toast({ tone: 'error', title: `超时加收${SURCHARGE_WHO}`, body: '请他用自己的账号登录后来加；他不在前台，就选「上报」写清楚，马上通知到他' });
      const line = await kit.askFor({ title: '超时加收', prompt: '一行写「金额 原因」，例如：50 超时 2 小时', placeholder: '金额 原因' });
      if (!line) return;
      const m = line.trim().match(/^(\S+)\s+(.{2,})$/);
      const amount = m ? parseYuan(m[1]!) : null;
      if (!m || amount === null || amount <= 0) return toast({ tone: 'error', title: '没看懂', body: '先写金额，空一格，再写原因（至少 2 个字）' });
      return incident(x, 'surcharge', { amount, note: m[2]!.trim(), grantId: null }, `超时加收 ${formatYuan(amount)}（${m[2]!.trim()}）`, amount);
    }
    const note = await kit.askFor({
      title: k === 'report' ? '上报' : '未结离店',
      prompt: '写清情况（至少 2 个字），回车记进「客人待处理」',
      placeholder: k === 'report' ? '例如 客人醉酒，需要有人陪同' : '例如 客人说回头来结',
      tooShort: '至少写 2 个字',
    });
    if (!note || note.trim().length < 2) return note === null ? undefined : toast({ tone: 'error', title: '至少写 2 个字' });
    if (k === 'report') return incident(x, 'report', { note: note.trim(), assigneeId: null }, `上报（${note.trim()}）`, null, '已通知前厅部负责人');
    const owed = Math.max(0, billSubtotalOf(x));
    if (owed <= 0) return toast({ tone: 'info', title: '这张牌现在没有应收的钱', body: '没有欠账，不用记未结离店' });
    return incident(x, 'unsettled', { amount: owed, note: note.trim(), assigneeId: null }, `未结离店 ${formatYuan(owed)}（${note.trim()}）`, owed);
  };
  /** 会员（收银台改版 ⑦，原来的「充卡」并进来）：挂会员只认刷卡、扫码（CX60）；撤下会员（CX66）、设消费密码（CX63）同收银台 */
  const cardMember = async (x: VisitDetail) => {
    const m = x.member;
    const recharge = { label: '充卡', sub: '到会员工作台充值', value: 'recharge' };
    const r = await kit.askFor({
      title: '会员',
      prompt: m ? `手牌 ${x.tag.code} 上是会员「${m.name}」` : `手牌 ${x.tag.code} 上没有会员`,
      options: m
        ? [
            { label: m.payPin?.set ? '改消费密码' : '设消费密码', sub: '客人自己输两次；储值付款、储值押金都要输', value: 'pin' },
            { label: '撤下会员', sub: '写原因；不是你挂的或挂上超过 15 分钟要值班经理授权', value: 'detach' },
            recharge,
          ]
        : [{ label: '挂会员', sub: '刷会员卡或扫小程序会员码；都没带的敲手机号（要值班经理授权）', value: 'attach' }, recharge],
    });
    if (r === 'attach') return member.attach(x);
    if (r === 'detach') return member.detach(x);
    if (r === 'pin' && m) return member.setPin(m);
    if (r === 'recharge') navigate(m ? `/crm?m=${m.id}&resume=recharge` : '/crm');
  };
  return [
    { name: '备注', run: (x) => void cardNote(x) },
    { name: '改类型', run: (x) => void cardCategory(x) },
    { name: '换牌', run: (x) => void cardSwap(x) },
    { name: '同行调整', run: (x) => void cardGroup(x) },
    // 收银台改版 CX30：外出、返回都去收银台（锁牌外出 / 解锁），打开那张手牌就进那一问；发卡台不再只标外出、不锁牌。
    // 只有升级前只标了外出、没锁牌的那几位还在这里点返回（清掉外出标记）
    { name: '外出 / 返回', run: (x) => (issueDeskAwayAct(x) === 'legacy_return' ? void incident(x, 'return', { note: '' }, '外出返回') : navigate(awayDeskLink(x.id))) },
    { name: '异常处置', run: (x) => void cardIncident(x) },
    { name: '带到收银台', run: (x) => navigate(`${FRONTLINE_PATHS.cashier}?v=${x.id}`) },
    { name: '打单', run: (x) => (openPrebill(x) ? undefined : toast({ tone: 'error', title: '打印窗口被浏览器拦下了', body: '请在地址栏右侧允许本站弹出窗口，再按一次' })) },
    { name: '会员', run: (x) => void cardMember(x) },
  ];
}

/** 右下：客人卡（F8）里面的内容；外面那层框留在页面里 */
export function IssueDeskGuestCard({
  cv,
  bv,
  card,
  cats,
  now,
  acts,
  incidentOp,
  swapOp,
  kidsOp,
  after,
}: {
  cv: VisitDetail | null;
  /** 手牌板上的这一位（客人待处理、外出的色标照它算）；不在板上为 null */
  bv: BoardVisit | null;
  card: ReturnType<typeof useVisit>;
  cats: string[];
  now: number;
  acts: GuestCardAct[];
  incidentOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  swapOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  /** 改记在这张牌上的 1 米以下儿童（店主 2026-12-17） */
  kidsOp: ReturnType<typeof useFrontdeskOp<VisitDetail>>;
  after: (x: { id: number }, title: string, body?: string) => void;
}) {
  return !cv ? (
    card.isError ? (
      <LoadFailed title="客人卡没有取回来" onRetry={() => void card.refetch()} />
    ) : (
      <Skeleton className="h-24" />
    )
  ) : (
    <>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[12px] text-ink-3">客人卡</span>
        <span className="num text-[22px] leading-none font-bold">{cv.tag.code}</span>
        <span className="text-[13.5px] font-semibold">
          {cv.member ? cv.member.name : cv.guestLabel || ZONE_LABELS[cv.zone].title}
          {cv.memberGrade ? ` · ${cv.memberGrade.label}` : ''}
        </span>
        <span className="ml-auto text-[12px] text-ink-3">
          <Kbd>Esc</Kbd> 关
        </span>
      </div>
      <p className="mt-1 text-[12.5px] text-ink-2">
        {cv.guest.category || cats[0]}
        {cv.guestLabel ? ` · ${cv.guestLabel}` : ''}
        {/* CRMZ3（店主 2026-12-15）：发卡台的客人卡不写票种，票种在收银台看、在收银台调 */} · 入场 {formatTime(cv.checkedInAt)} · 在场 {stayText(cv.checkedInAt, now)}
        {cv.group ? ` · 同行 ${cv.group.mates.filter((m) => m.status === 'open').length} 人` : ''}
        {cv.tag.kind === 'vip' ? ` · VIP 柜 ${cv.tag.vipLevel ?? ''} 级${cv.vipOverrideByName ? `（${cv.vipOverrideByName}授权）` : ''}` : ''}
        {cv.awaySince ? ` · 外出中（${formatTime(cv.awaySince)} 起）` : ''}
        {cv.awayLock && !bv ? ` · 锁牌外出（${awayUntilText(cv.awayLock.lockUntil, formatTime)}）` : ''}
      </p>
      {bv && (
        <div className="mt-1.5 flex flex-wrap gap-1.5 empty:hidden" data-testid="card-marks">
          <VisitStatusChips visit={bv} now={now} testId="card" />
        </div>
      )}
      {cv.remarks.some((r) => !r.removed) && (
        <p className="mt-1 text-[12.5px]">
          {cv.remarks
            .filter((r) => !r.removed)
            .map((r) => (
              <span key={r.id} className="mr-3">
                <span className="font-bold text-ember-deep">{r.tag || (r.scope === 'group' ? '同组备注' : '备注')}</span> {r.note}
              </span>
            ))}
        </p>
      )}
      <p className="mt-1 text-[12.5px] text-ink-3">
        已挂：
        {cv.lines.filter((l) => l.status === 'active').length
          ? cv.lines
              .filter((l) => l.status === 'active')
              .map((l) => `${l.name} ×${l.quantity}`)
              .join('、')
          : '还没有消费'}
        {cv.bill.amountCents > 0 ? `（${formatYuan(cv.bill.amountCents)}，不含门票）` : ''}
      </p>
      {/* 1 米以下儿童（店主 2026-12-17）：记在这张牌上几位，补登、改都在这里 */}
      <GuestKids cv={cv} kidsOp={kidsOp} after={after} />
      <div className="mt-2 flex flex-wrap gap-1.5" data-testid="card-acts">
        {acts.map((a, i) => (
          <button
            key={a.name}
            type="button"
            onClick={() => a.run(cv)}
            className="flex h-8 items-center gap-1.5 rounded-full border border-line bg-paper-2 px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
          >
            <Kbd>{i + 1}</Kbd> {a.name === '外出 / 返回' ? (cv.awaySince ? '外出返回' : '临时外出') : a.name}
          </button>
        ))}
      </div>
      {/* 店主 2026-12-02：在店改票种、收退押金、明细转手牌、直接收款都在收银台做，发卡台不放 */}
      <p className="mt-1.5 text-[12px] text-ink-3" data-testid="card-cashier-hint">
        改票种、收退押金、明细转手牌、结账在收银台：按 7 带过去
      </p>
      <PendingPanel op={incidentOp} onResolved={(x) => after(x, '已记下')} />
      <PendingPanel op={swapOp} onResolved={(x) => after(x, `已换牌，现在是 ${x.tag.code}`)} />
    </>
  );
}
