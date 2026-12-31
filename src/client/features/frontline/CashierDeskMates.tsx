/**
 * 收银台中栏「消费明细」连续排（8.3.26，I22）与会员条（I14 / I15）。
 *
 * 一组几张手牌时，中栏一张接一张往下排：每张一个区块（区块头吸顶：牌号、这次结不结、会员、本牌小计），下面是门票和明细；
 * 当前手牌（焦点）照原来的样子画、能 ↑↓ 选行和就地操作，别的手牌的行点一下就切过去并选中那一行。Tab / Shift+Tab 照旧换焦点，
 * 中栏滚到那一张。会员条：总可用储值（已扣到期赠金、加回这张手牌押着的储值押金）、今天的储值额度，首屏写明够不够这一单。
 *
 * 大团支持（店主 2026-12-31）：
 *   · 超过 30 人的同行组按每批 ≤ 30 张自动分片（全局并发 ≤ 2），优先加载焦点所在批次；
 *   · > 90 人的超大团只自动加载焦点邻域批次，其余批次以紧凑按需条占位，滚入视口或点「加载这一批」再取，防卡顿；
 *   · 任意批次加载失败时明确提示失败原因并提供「重试」按钮，不再永远停在「正在取这张手牌的明细…」。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { VisitBatchItem, VisitDetail } from '@shared/frontdesk';
import { billReasons, type PendingReason } from '@shared/guest-pending';
import { formatYuan } from '@shared/money';
import { pickedTicketName, ticketExtraLines, ticketExtraOf, ticketPassSuffix } from '@shared/ticket-pick';
import { cn, formatRecent } from '../../lib/utils';
import { Money } from '../../components/Money';
import { useGuestRules, useVisitsBatch, type VisitBatchChunkState } from '../frontdesk/queries';
import { TICKET_LINE, type Mate } from './cashierDeskModel';
import { memberPayState } from './cashierDeskPay';
import { MATE_CHOICE_LABELS } from './cashierDeskTeam';
import { isKid, KidMark, kidTicketNote, SmallKidsMark } from './cashierDeskKid';

/** 中栏连续排要的东西（页面一个对象传进来） */
export type MateStream = {
  /** 在组里换焦点（不算滴，CX10） */
  select: (id: number) => void;
  payIds: number[];
  /** 买单不离场的几张（CX10–CX12）：区块头写这一种，不写「这次不管」 */
  stayIds?: number[];
  dueShown: number | null;
  recharge?: (memberId: number) => void;
  /** 解开这次勾了结的几张的锁单（8.3.27 I04，要写原因） */
  unlock?: () => void;
  /** 收银台改版 ⑦：抬头会员那一行的「设 / 改消费密码」「撤下会员」（cashierDeskMember.tsx） */
  memberActs?: import('./cashierDeskMember').MemberActs;
  /** 收银改版第一批：每张的此刻金额和左栏、小票用同一个数（结账核对，含团队套餐、门票）；核对还在取是 null（先放占位，#482） */
  nowAmount?: (id: number) => number | null;
};

/** 会员条（I14 / I15）：可用储值、当天额度，与够不够这一单（「可一次扣清」/「储值不足，还差 ¥x」） */
export function MemberPayStrip({
  d,
  due,
  testId = 'bill-member-pay',
  onRecharge,
}: {
  d: Pick<VisitBatchItem, 'member' | 'memberAvailable'>;
  due: number | null;
  testId?: string;
  /** 余额不足时的「去充值」（I15）：不强制，不充也能组合支付结清 */
  onRecharge?: (memberId: number) => void;
}) {
  if (!d.member || !d.memberAvailable) return null;
  const a = d.memberAvailable;
  const s = memberPayState(a, d.member.status !== 'active', due);
  return (
    <span className="num flex flex-wrap items-center gap-x-2 text-[12.5px]" data-testid={testId} data-state={s.state} data-cap={a.cap} data-short={s.short}>
      <span className="text-ink-3">
        可用储值 <Money cents={a.total} className="font-semibold text-ink" />
      </span>
      {a.spendQuota && (
        <span className="text-ink-3">
          今日储值额度剩 <Money cents={a.spendQuota.remaining} className="font-semibold text-ink" />
        </span>
      )}
      <span className={cn('rounded-sm px-1.5 font-bold', s.state === 'enough' ? 'bg-pine-tint text-pine' : 'bg-clay-soft text-clay')}>
        {s.state === 'frozen'
          ? '会员已停用'
          : s.state === 'empty'
            ? a.spendQuota && a.total > 0
              ? '今日储值额度已用完'
              : '储值余额为 ¥0'
            : s.state === 'enough'
              ? '可一次扣清'
              : s.state === 'short'
                ? `储值不足，还差 ${formatYuan(s.short)}`
                : `最多可扣 ${formatYuan(a.cap)}`}
      </span>
      {onRecharge && (s.state === 'short' || s.state === 'empty') && (
        <button type="button" onClick={() => onRecharge(d.member!.id)} className="font-semibold text-pine underline-offset-2 hover:underline" data-testid={`${testId}-recharge`}>
          去充值
        </button>
      )}
    </span>
  );
}

/** 一个区块的头（吸顶）：牌号、会员、这次结不结、本牌小计；点一下切到这张 */
function BlockHead({
  d,
  mate,
  on,
  stay = false,
  focused,
  onClick,
  headRef,
  amount,
  marks,
}: {
  d: VisitDetail | undefined;
  /** 结账核对给的此刻金额（和左栏同一个数）；null：核对还在取，先放占位（#482）；没给时照账单自己算（不含团队套餐） */
  amount?: number | null;
  mate: Mate;
  on: boolean;
  stay?: boolean;
  focused: boolean;
  onClick: () => void;
  headRef?: (el: HTMLButtonElement | null) => void;
  /** 这位客人的待处理（第几张浴票、挂账多、上报、未结离店） */
  marks: string[];
}) {
  const subtotal = amount !== undefined ? amount : d ? d.bill.amountCents + (d.ticket?.amount ?? 0) + ticketExtraOf(d.ticket) - (d.bill.discountCents ?? 0) : mate.amountCents;
  return (
    <button
      ref={headRef}
      type="button"
      onClick={onClick}
      className={cn('sticky top-0 z-[1] flex w-full items-center gap-2 border-y border-line px-5 py-1.5 text-left', focused ? 'bg-pine-tint' : 'bg-paper-2')}
      data-testid={`mate-head-${mate.tagCode}`}
      data-focused={focused}
      data-checked={on}
      data-stay={stay}
    >
      <span className="num text-[16px] font-bold">{mate.tagCode}</span>
      {d?.memberGrade && <span className="rounded-sm bg-yuzu-soft px-1 text-[12px] font-bold text-yuzu-deep">{d.memberGrade.label}</span>}
      {/* 前台体验 04：发卡台标了儿童的，区块头上标出来 */}
      {isKid(d?.guest.category) && <KidMark code={`head-${mate.tagCode}`} />}
      <SmallKidsMark kids={d?.kids} code={`head-${mate.tagCode}`} />
      {d?.billLock && (
        <span className="rounded-sm bg-ember-soft px-1 text-[12px] font-bold text-ember-deep" data-testid={`mate-locked-${mate.tagCode}`}>
          已锁单
        </span>
      )}
      <span className="min-w-0 truncate text-[12.5px] text-ink-2">{d?.member ? d.member.name : mate.label}</span>
      {marks.map((x) => (
        <span key={x} className="shrink-0 rounded-sm bg-clay-soft px-1 text-[12px] font-bold text-clay" data-testid={`mate-pending-${mate.tagCode}`}>
          {x}
        </span>
      ))}
      <span className="flex-1" />
      {/* 这次怎么处理看左栏；中栏只把不离场的两种写出来（CX10：买单不离场 / 这次不管） */}
      {!on && stay && <span className="text-[12px] font-semibold text-yuzu-deep">{MATE_CHOICE_LABELS.stay}</span>}
      {!on && !stay && <span className="text-[12px] font-semibold text-ink-3">{MATE_CHOICE_LABELS.skip}</span>}
      <span data-testid={`mate-amount-${mate.tagCode}`}>{subtotal === null ? <AmountPending /> : <Money cents={subtotal} className={cn('text-[13.5px] font-semibold', !on && 'text-ink-3')} />}</span>
    </button>
  );
}

/** 账单抬头的待处理：第几张浴票、挂账多、上报、未结离店，和名单上同样的字；上报、未结离店带当时写的那句话 */
export function BillPending({ list, now }: { list: readonly PendingReason[]; now: number }) {
  if (!list.length) return null;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px]" data-testid="bill-pending">
      {list.map((r, k) => (
        <span key={k} className="flex flex-wrap items-baseline gap-x-2" title={r.text}>
          <span className="rounded-sm bg-clay-soft px-1.5 text-[12px] font-bold text-clay">{r.short}</span>
          {r.note && <span className="font-semibold">{r.note.text}</span>}
          {r.note && (
            <span className="num text-[12px] text-ink-3">
              {r.note.by} {formatRecent(r.note.at, now)} 记
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

/** 别的手牌的区块：只读的门票与明细，点一行切过去并选中它 */
/**
 * 一张牌的金额还在算（结账核对还没取回来：刚打开一组、勾选变了）：左栏、中栏区块头放一道微光占位，不先写不含门票的账单数、取回来再跳（#482）。
 * 写在按钮里，用 span 不用 Skeleton 的 div；减少动态效果时微光不动（styles.css）
 */
export function AmountPending() {
  return <span className="mo-shimmer inline-block h-4 w-14 rounded-md bg-paper-3/70 align-middle" title="正在算这张牌的金额" data-pending="1" />;
}

/** 超大团（> 90 张）视口外未加载批次的紧凑按需占位条：滚近自动解锁加载，也支持手动点「加载这一批」 */
function LazyBatchBar({ chunkIndex, items, onLoad }: { chunkIndex: number; items: readonly Mate[]; onLoad: (idx: number) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          onLoad(chunkIndex);
          io.disconnect();
        }
      },
      { rootMargin: '320px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [chunkIndex, onLoad]);

  const first = items[0]?.tagCode ?? '';
  const last = items[items.length - 1]?.tagCode ?? '';
  const range = items.length > 1 && first !== last ? `${first}–${last}` : first;
  return (
    <div ref={ref} className="flex flex-wrap items-center justify-between gap-2 border-y border-line bg-paper-2/70 px-5 py-2.5 text-[12.5px] text-ink-2" data-testid={`mate-batch-idle-${chunkIndex}`}>
      <span>
        手牌 <span className="num font-semibold text-ink">{range}</span>（共 <span className="num font-semibold text-ink">{items.length}</span> 张），滚到这里或点击加载明细
      </span>
      <button
        type="button"
        onClick={() => onLoad(chunkIndex)}
        className="tap relative rounded-full border border-line-strong bg-paper px-3 py-1 text-[12px] font-semibold text-pine hover:bg-pine-tint"
        data-testid={`mate-batch-load-${chunkIndex}`}
      >
        加载这一批
      </button>
    </div>
  );
}

function MateBlock({
  d,
  chunk,
  mate,
  on,
  stay,
  amount,
  marks,
  onPick,
  onLoadChunk,
}: {
  d: VisitBatchItem | undefined;
  chunk: VisitBatchChunkState | undefined;
  mate: Mate;
  on: boolean;
  stay: boolean;
  amount: number | null | undefined;
  marks: string[];
  onPick: (lineId: number | null) => void;
  onLoadChunk: (idx: number) => void;
}) {
  return (
    <div className={cn(!on && !stay && 'opacity-70')} data-testid={`mate-block-${mate.tagCode}`} data-checked={on}>
      <BlockHead marks={marks} d={d} mate={mate} on={on} stay={stay} amount={amount} focused={false} onClick={() => onPick(null)} />
      {!d ? (
        chunk?.status === 'error' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-clay-soft/40 px-5 py-2 text-[12.5px] text-clay" data-testid={`mate-error-${mate.tagCode}`}>
            <span>明细读取失败：{chunk.errorMessage ?? '网络或服务端异常'}</span>
            <button
              type="button"
              onClick={chunk.retry}
              className="tap relative rounded-full border border-clay/40 bg-paper px-2.5 py-0.5 text-[12px] font-semibold text-clay hover:bg-clay-soft"
              data-testid={`mate-retry-${mate.tagCode}`}
            >
              重试
            </button>
          </div>
        ) : chunk?.status === 'idle' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 text-[12.5px] text-ink-3" data-testid={`mate-idle-${mate.tagCode}`}>
            <span>未加载这张手牌的明细</span>
            <button
              type="button"
              onClick={() => onLoadChunk(chunk.index)}
              className="tap relative rounded-full border border-line-strong bg-paper px-2.5 py-0.5 text-[12px] font-semibold text-pine hover:bg-pine-tint"
              data-testid={`mate-load-${mate.tagCode}`}
            >
              加载明细
            </button>
          </div>
        ) : (
          <p className="px-5 py-2 text-[12.5px] text-ink-3">正在取这张手牌的明细…</p>
        )
      ) : (
        <>
          {d.member && d.memberAvailable && (
            <div className="px-5 pt-1.5">
              <MemberPayStrip d={d} due={null} testId={`mate-member-${mate.tagCode}`} />
            </div>
          )}
          {d.ticket && (
            <button type="button" onClick={() => onPick(TICKET_LINE)} className="flex w-full items-center gap-3 border-b border-line px-5 py-2 text-left text-[13.5px]">
              <span className="min-w-0 flex-1 truncate">
                门票 · {pickedTicketName(d.ticket)}
                {ticketPassSuffix(d.ticket)}
                {isKid(d.guest.category) && (
                  // 前台体验 04：儿童的票价写清、提醒核实条件；调票要切到这张
                  <span className="block truncate text-[12px] font-semibold text-yuzu-deep" data-testid={`mate-kid-ticket-${mate.tagCode}`}>
                    {kidTicketNote(pickedTicketName(d.ticket), d.ticket.amount - (d.ticket.discount?.discount ?? 0), '切到这张改票种')}
                  </span>
                )}
              </span>
              <Money cents={d.ticket.amount} className="w-[104px] shrink-0 justify-end" />
            </button>
          )}
          {ticketExtraLines(d.ticket).map((x) => (
            <div key={x.kind} className="flex w-full items-center gap-3 border-b border-line px-5 py-2 text-left text-[13.5px]">
              <span className="min-w-0 flex-1 truncate">{x.name}</span>
              <Money cents={x.amount} className="w-[104px] shrink-0 justify-end" />
            </div>
          ))}
          {d.lines
            .filter((l) => l.status === 'active')
            .map((l) => (
              <button
                key={l.id}
                type="button"
                onClick={() => onPick(l.id)}
                className="flex w-full items-center gap-3 border-b border-line px-5 py-2 text-left text-[13.5px]"
                data-testid={`mate-line-${l.id}`}
              >
                <span className="min-w-0 flex-1 truncate">{l.name}</span>
                <span className="num w-[44px] shrink-0 text-right">×{l.quantity}</span>
                <Money cents={l.discount ? l.discount.finalAmount : l.amount} className="w-[104px] shrink-0 justify-end" />
              </button>
            ))}
          {!d.ticket && d.lines.every((l) => l.status !== 'active') && <p className="px-5 py-2 text-[12.5px] text-ink-3">还没有挂消费</p>}
        </>
      )}
    </div>
  );
}

/**
 * 中栏连续排：返回焦点手牌前面的区块、焦点手牌的区块头、后面的区块，与焦点手牌的批量详情（会员条用）。
 * 一张手牌（没有同组）时不画区块头，和原来一样
 */
export function useMateStream(v: VisitDetail | null, open: boolean, mates: Mate[], s: MateStream, pickLine: (id: number) => void, now: number) {
  const rules = useGuestRules();
  const marksOf = (d: VisitDetail | undefined) => (d ? [...new Set(billReasons(d, now, rules).map((x) => x.short))] : []);
  const ids = useMemo(() => mates.map((m) => m.visitId), [mates]);
  const idsSig = ids.join(',');
  const [unlocked, setUnlocked] = useState<{ sig: string; chunks: Set<number> }>({ sig: '', chunks: new Set() });
  const unlockedChunks = useMemo(() => (unlocked.sig === idsSig ? unlocked.chunks : new Set<number>()), [unlocked, idsSig]);
  const unlockChunk = useCallback(
    (idx: number) => {
      setUnlocked((prev) => {
        const base = prev.sig === idsSig ? prev.chunks : new Set<number>();
        if (base.has(idx)) return prev;
        const next = new Set(base);
        next.add(idx);
        return { sig: idsSig, chunks: next };
      });
    },
    [idsSig],
  );
  const pinnedIds = useMemo(() => new Set(mates.filter((m) => m.merged).map((m) => m.visitId)), [mates]);
  const batch = useVisitsBatch(ids, !!v && open, { focusId: v?.id ?? null, lazy: true, unlockedChunks, pinnedIds });
  const headEl = useRef<HTMLButtonElement | null>(null);
  const multi = !!v && open && mates.length > 1;
  // Tab / Shift+Tab 换了焦点：中栏滚到那一张（I22）
  useEffect(() => {
    if (multi) headEl.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }, [multi, v?.id]);
  const at = v ? mates.findIndex((m) => m.visitId === v.id) : -1;

  const renderSlice = (slice: readonly Mate[]): ReactNode[] => {
    const out: ReactNode[] = [];
    for (let i = 0; i < slice.length; i += 1) {
      const m = slice[i]!;
      const chunkIdx = batch.chunkOfId.get(m.visitId);
      const chunk = chunkIdx === undefined ? undefined : batch.chunkStates[chunkIdx];
      // 超大团未加载批次：合并为一条紧凑的按需加载占位条，避免提前渲染几百个空手牌区块造成 DOM 卡顿
      if (chunk && chunk.status === 'idle' && !batch.byId.has(m.visitId)) {
        const grouped: Mate[] = [m];
        while (i + 1 < slice.length && batch.chunkOfId.get(slice[i + 1]!.visitId) === chunkIdx && !batch.byId.has(slice[i + 1]!.visitId)) {
          grouped.push(slice[++i]!);
        }
        out.push(<LazyBatchBar key={`idle-${chunkIdx}-${grouped[0]!.visitId}`} chunkIndex={chunkIdx!} items={grouped} onLoad={unlockChunk} />);
        continue;
      }
      const d = batch.byId.get(m.visitId);
      out.push(
        <MateBlock
          key={m.visitId}
          d={d}
          chunk={chunk}
          marks={marksOf(d)}
          mate={m}
          on={s.payIds.includes(m.visitId)}
          stay={!!s.stayIds?.includes(m.visitId)}
          amount={s.nowAmount?.(m.visitId)}
          onLoadChunk={unlockChunk}
          onPick={(lineId) => {
            s.select(m.visitId);
            if (lineId !== null) pickLine(lineId);
          }}
        />,
      );
    }
    return out;
  };

  const me = v ? mates[at] : undefined;
  return {
    before: multi && at > 0 ? renderSlice(mates.slice(0, at)) : null,
    head:
      multi && v && me ? (
        <BlockHead
          d={v}
          marks={marksOf(v)}
          mate={me}
          on={s.payIds.includes(v.id)}
          stay={!!s.stayIds?.includes(v.id)}
          amount={s.nowAmount?.(v.id)}
          focused
          onClick={() => undefined}
          headRef={(el) => {
            headEl.current = el;
          }}
        />
      ) : null,
    after: multi && at >= 0 ? renderSlice(mates.slice(at + 1)) : null,
    mine: v ? batch.byId.get(v.id) : undefined,
  };
}
