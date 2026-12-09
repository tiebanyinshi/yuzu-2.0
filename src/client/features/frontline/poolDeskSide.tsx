/**
 * 前端线第三波：泡池新版的排位表与右栏几块（只管显示；动作都在 PoolDeskPage 里，按钮等于按对应的键）。
 * 右栏常驻（照 demo）：「刚刚」、选中的师傅、这一单（下面一排能点的项目，触屏不用打字，合并前补的）、等候（暂未开放）。
 */
import type { ReactNode } from 'react';
import { prepText, techFilterOf, type BoardSession, type BoardTechnician } from '@shared/clockroom';
import { itemDurationText } from '@shared/catalog';
import { POOL_SIDE_LABELS, type PoolGuest, type PoolSide } from '@shared/pool';
import { CALL_TYPE_LABELS, gradeName } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { GuestStay } from '../../components/GuestStay';
import { Kbd } from '../../components/ui';
import { minutesLeft } from './poolDeskModel';

const box = 'rounded-[14px] border border-line bg-card px-4 py-3';

/** 一行技师现在是什么样子 */
export type RowLook = { label: string; tone: string; text: string; sub: string; over: boolean };
export function rowLook(t: BoardTechnician, s: BoardSession | null, isNext: boolean, now: number): RowLook {
  const st = techFilterOf(t);
  if (t.busy && s) {
    const left = minutesLeft(s, now);
    const what = `${s.itemName} · 手牌 ${s.tagCode}`;
    // 12.08 第 2 批：泡池派的钟先「准备中」，倒计时到确认到岗；过了截止标红
    const prep = prepText(s, now);
    if (prep) {
      const over = prep.startsWith('准备超时');
      return { label: over ? '准备超时' : '准备中', tone: over ? 'bg-clay-soft text-clay' : 'bg-yuzu-soft text-yuzu-deep', text: what, sub: `${prep} · 到岗后选中回车确认上钟`, over };
    }
    if (s.status === 'waiting') return { label: '待上钟', tone: 'bg-paper-3 text-ink-2', text: what, sub: `派了还没上钟 · ${CALL_TYPE_LABELS[s.callType]}`, over: false };
    const start = s.startedAt ? ` · ${formatTime(s.startedAt)} 上钟` : '';
    if (left !== null && left < 0) return { label: '超时', tone: 'bg-clay-soft text-clay', text: what, sub: `下钟超时 ${-left} 分钟 · ${CALL_TYPE_LABELS[s.callType]}${start}`, over: true };
    return { label: '在做', tone: 'bg-lake-soft text-lake', text: what, sub: `${left === null ? '' : `还要 ${left} 分钟 · `}${CALL_TYPE_LABELS[s.callType]}${start}`, over: false };
  }
  if (t.busy) return { label: '在做', tone: 'bg-lake-soft text-lake', text: '钟单刷新中', sub: '', over: false };
  if (st === 'suspended') return { label: '停牌', tone: 'bg-paper-3 text-ink-3', text: '', sub: t.suspendedReason ?? '', over: false };
  if (st === 'idle') {
    if (t.booking?.locked) return { label: '有约', tone: 'bg-paper-3 text-ink-2', text: '', sub: `${formatTime(t.booking.startsAt)} 有预约，不派轮钟`, over: false };
    return isNext
      ? { label: '轮到', tone: 'bg-yuzu text-on-bright', text: '', sub: '不刷工牌直接回车就派给他', over: false }
      : { label: '空闲', tone: 'bg-pine-tint text-pine', text: '', sub: '等轮到', over: false };
  }
  if (st === 'rest') return { label: '暂离', tone: 'bg-paper-3 text-ink-2', text: '', sub: '回来以后再派', over: false };
  if (st === 'leave') return { label: '休假', tone: 'bg-paper-3 text-ink-3', text: '', sub: '', over: false };
  return { label: '没上牌', tone: 'bg-paper-3 text-ink-3', text: '', sub: '到钟房上牌', over: false };
}

/** 排位表：排位、技师、状态、今天做了几个 */
export function QueueTable({
  rows,
  selId,
  justId,
  nextId,
  sessionOf,
  now,
  onPick,
}: {
  rows: BoardTechnician[];
  selId: number | null;
  justId: number | null;
  nextId: number | null;
  sessionOf: (t: BoardTechnician) => BoardSession | null;
  now: number;
  onPick: (t: BoardTechnician) => void;
}) {
  return (
    <div role="listbox" aria-label="泡池技师排位" className="min-w-0" data-testid="pool-rows">
      <div className="grid grid-cols-[28px_minmax(0,1fr)_40px] gap-x-2 border-b border-line px-2 py-1.5 text-[12px] font-semibold text-ink-3 sm:grid-cols-[52px_minmax(0,1.1fr)_minmax(0,1.6fr)_64px] sm:gap-x-3 sm:px-3">
        <span>排位</span>
        <span>技师</span>
        <span className="hidden sm:block">状态</span>
        <span className="text-right">今天</span>
      </div>
      {rows.map((t) => {
        const look = rowLook(t, sessionOf(t), t.id === nextId, now);
        const sel = t.id === selId;
        return (
          <button
            key={t.id}
            type="button"
            role="option"
            aria-selected={sel}
            onClick={() => onPick(t)}
            data-testid={`pool-row-${t.techNo}`}
            data-state={look.label}
            className={cn(
              'tap relative grid w-full grid-cols-[28px_minmax(0,1fr)_40px] items-center gap-x-2 border-b border-line px-2 py-1.5 text-left sm:grid-cols-[52px_minmax(0,1.1fr)_minmax(0,1.6fr)_64px] sm:gap-x-3 sm:px-3 sm:py-2',
              sel ? 'rounded-[12px] border border-pine bg-pine-tint' : 'hover:bg-paper-2',
              look.over && !sel && 'bg-clay-soft/40',
            )}
          >
            <span className="num text-[17px] font-bold text-ink-2">{t.position ?? '—'}</span>
            <span className="min-w-0">
              <span className="flex flex-wrap items-center gap-1.5">
                <b className="text-[15px]">
                  {t.techNo} {t.nickname || t.name}
                </b>
                {t.id === justId && <span className="rounded-full bg-yuzu-deep px-2 py-0.5 text-[12px] font-bold text-paper">刚刚</span>}
              </span>
              <span className="block text-[12px] text-ink-3">
                {t.gender === 'female' ? '女' : '男'} · {gradeName(t.grade)}
              </span>
              {/* 窄屏没有状态一栏：写在名字下面 */}
              <span className="mt-0.5 flex flex-wrap items-center gap-1.5 sm:hidden">
                <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-bold', look.tone)}>{look.label}</span>
                <span className="text-[12.5px] font-semibold">{look.text}</span>
              </span>
            </span>
            <span className="hidden min-w-0 sm:block">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-bold', look.tone)}>{look.label}</span>
                {look.text && <span className={cn('text-[14px] font-semibold', look.over && 'text-clay')}>{look.text}</span>}
              </span>
              {look.sub && <span className={cn('mt-0.5 block text-[12px] font-semibold', look.over ? 'text-clay' : 'text-ink-3')}>{look.sub}</span>}
            </span>
            <span className="num text-right text-[13px] text-ink-2">{t.todayClocks} 个</span>
          </button>
        );
      })}
    </div>
  );
}

export type PoolRecent = { title: string; body?: string; techId: number | null; techLabel: string | null; tone: 'ok' | 'warn' | 'error'; at: number };

/** 「刚刚」：一直留着，写上一次操作的结果；点它选中刚动过的那位师傅（换到他那一队） */
export function RecentBox({ recent, onGo }: { recent: PoolRecent | null; onGo: () => void }) {
  if (!recent) {
    return (
      <div className={box} data-testid="pool-recent">
        <h2 className="text-[13px] font-bold">刚刚</h2>
        <p className="mt-0.5 text-[12.5px] text-ink-3">还没有操作。刷手牌开一单，或选中在做的师傅按回车下钟；结果写在这里。</p>
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={onGo}
      className={cn('tap relative rounded-[14px] border px-4 py-2.5 text-left', recent.tone === 'error' ? 'border-clay bg-clay-soft' : 'border-yuzu bg-yuzu-soft/40')}
      data-testid="pool-recent"
      data-tone={recent.tone}
    >
      <span className="flex flex-wrap items-baseline gap-2">
        <span className={cn('text-[12px] font-semibold', recent.tone === 'error' ? 'text-clay' : 'text-yuzu-deep')}>刚刚 · {formatTime(new Date(recent.at).toISOString())}</span>
        {recent.techLabel && <span className="ml-auto text-[12px] font-semibold text-yuzu-deep">点这里选中 {recent.techLabel}</span>}
      </span>
      <span className="mt-0.5 block text-[13.5px] font-bold text-ink">{recent.title}</span>
      {recent.body && <span className="mt-0.5 block text-[12.5px] text-ink-2">{recent.body}</span>}
    </button>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{k}</dt>
      <dd className="min-w-0 text-ink">{children}</dd>
    </>
  );
}

export type DeskAct = { key: string; name: string; on: boolean; why?: string };
function Acts({ acts }: { acts: DeskAct[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {acts.map((a) => (
        <button
          key={a.key}
          type="button"
          onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: a.key, bubbles: true }))}
          title={a.on ? undefined : a.why}
          className={cn('tap relative flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-[12.5px] font-semibold', a.on ? 'border-line bg-paper-2 text-ink' : 'border-line text-ink-4')}
          data-testid={`pool-act-${a.key}`}
        >
          <Kbd>{a.key}</Kbd> {a.name}
        </button>
      ))}
    </div>
  );
}

/** 选中的师傅：排第几、在做什么、还要几分钟、今天做了几个；带 Enter / F5 / F9 */
export function TechBox({ t, s, queue, isNext, now, acts }: { t: BoardTechnician; s: BoardSession | null; queue: string; isNext: boolean; now: number; acts: DeskAct[] }) {
  const look = rowLook(t, s, isNext, now);
  const left = minutesLeft(s, now);
  return (
    <div className={box} data-testid="pool-tech">
      <h2 className="text-[13px] font-bold">选中的师傅</h2>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <b className="text-[17px]">
          {t.techNo} {t.nickname || t.name}
        </b>
        <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-bold', look.tone)}>{look.label}</span>
      </div>
      <p className="text-[12.5px] text-ink-3">
        {queue} · {t.position ? `排第 ${t.position} 位` : '不在排位里'}
      </p>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-[12.5px]">
        {s && (
          <>
            <Row k="在做">
              {s.itemName} · 手牌 {s.tagCode}
            </Row>
            <Row k="上钟">{s.startedAt ? `${formatTime(s.startedAt)}（${CALL_TYPE_LABELS[s.callType]}）` : `${prepText(s, now) ?? '还没上钟'}（${CALL_TYPE_LABELS[s.callType]}）`}</Row>
            {left !== null && <Row k={left < 0 ? '超时' : '还要'}>{<span className={cn(left < 0 && 'font-semibold text-clay')}>{Math.abs(left)} 分钟</span>}</Row>}
          </>
        )}
        <Row k="今天做了">{t.todayClocks} 个</Row>
      </dl>
      <Acts acts={acts} />
    </div>
  );
}

/** 这一单：手牌 → 项目 → 技师（第三步不刷工牌直接回车 = 轮钟派给轮到的） */
export function OrderBox({
  guest,
  side,
  item,
  unit,
  tierLabel,
  techLine,
  itemsHint,
  noItems,
  children,
}: {
  guest: PoolGuest | null;
  side: PoolSide;
  item: ServiceItem | null;
  unit: number | null;
  tierLabel: string | null;
  techLine: string;
  itemsHint: string;
  noItems: boolean;
  /** 「项目」一行下面放的东西（能点的项目，ItemChips） */
  children?: ReactNode;
}) {
  const mismatch = !!guest && guest.zone !== side;
  return (
    <div className={box} data-testid="pool-order">
      <h2 className="text-[13px] font-bold">这一单</h2>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
        <dt className="text-ink-3">手牌</dt>
        <dd className={cn('min-w-0', !guest && 'text-ink-3', mismatch && 'font-semibold text-clay')} data-testid="pool-order-tag">
          {guest ? (
            <>
              <b className="num">{guest.tagCode}</b> · {guest.zone === 'female' ? '女宾' : guest.zone === 'male' ? '男宾' : guest.zone}
              {guest.ticketName ? ` · ${guest.ticketName}` : ''}
              {mismatch ? ` · 不是${POOL_SIDE_LABELS[side]}的客人` : ''}
              {/* 1205-13：入场时间与在场时长 */}
              <GuestStay checkedInAt={guest.checkedInAt} className="block" />
            </>
          ) : (
            '刷手牌或输牌号'
          )}
        </dd>
        <dt className="text-ink-3">项目</dt>
        <dd className={cn('min-w-0', !item && 'text-ink-3', noItems && 'font-semibold text-clay')} data-testid="pool-order-item">
          {item ? (
            <>
              <b>{item.name}</b>
              {tierLabel ? `（${tierLabel}）` : ''} {unit !== null && <Money cents={unit} size="key" />}
              <span className="block text-[12px] text-ink-3">{itemDurationText(item)} · 派了挂到手牌</span>
            </>
          ) : (
            itemsHint
          )}
        </dd>
        <dt className="text-ink-3">技师</dt>
        <dd className={cn('min-w-0', !item && 'text-ink-3')} data-testid="pool-order-tech">
          {techLine}
        </dd>
        <dt className="text-ink-3">男女</dt>
        <dd className="min-w-0 text-[12px] text-ink-3">刷到另一边的手牌：右下问一句，回车确认才继续</dd>
        <dt className="text-ink-3">拦</dt>
        <dd className="min-w-0 text-[12px] text-ink-3">不在店的手牌认不到；锁牌外出的刷手牌就拦下，写锁到几点（没有前台查看权限的岗位到派钟时拦）</dd>
      </dl>
      {children}
    </div>
  );
}

/**
 * 能点的项目（触屏不用打字，合并前补的，同旧版泡池的项目按钮）：名字和第一档的价，选中的高亮；
 * 还没刷手牌时画成灰的，点了由页面写「先刷客人手牌」。都是按钮，不是输入框（整页只有一个输入框）
 */
export function ItemChips({ items, selectedId, disabled, onPick }: { items: ServiceItem[]; selectedId: number | null; disabled: boolean; onPick: (item: ServiceItem) => void }) {
  if (!items.length) return null;
  return (
    <div className="mt-2 flex max-h-[132px] flex-wrap gap-1.5 overflow-y-auto border-t border-line pt-2" role="group" aria-label="点选项目" data-testid="pool-items">
      {items.map((i) => (
        <button
          key={i.id}
          type="button"
          aria-pressed={i.id === selectedId}
          aria-disabled={disabled || undefined}
          onClick={() => onPick(i)}
          className={cn(
            'tap relative flex h-9 max-w-full items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold',
            i.id === selectedId ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-paper-2 text-ink hover:border-line-strong',
            disabled && 'opacity-50',
          )}
          data-testid={`pool-item-${i.id}`}
        >
          <span className="truncate">{i.name}</span>
          <span className="text-[12px] font-normal text-ink-3">{itemDurationText(i)}</span>
          {i.prices[0] && <Money cents={i.prices[0].price} className="text-[12.5px] text-ink-2" />}
        </button>
      ))}
    </div>
  );
}

/** 等候（需求方 8 A：泡池自己的等候，派了才挂账）：柚子没有这个接口，暂未开放 */
export function WaitBox({ freeCount }: { freeCount: number }) {
  return (
    <div className={box} data-testid="pool-wait">
      <h2 className="flex flex-wrap items-center gap-2 text-[13px] font-bold">
        等候 <span className="rounded-full bg-paper-3 px-2 py-0.5 text-[12px] font-semibold text-ink-3">暂未开放</span>
      </h2>
      <p className="mt-0.5 text-[12.5px] text-ink-3">
        没有空闲师傅时客人进等候（不挂账，派了才挂），有人下钟提醒、按 F9 派给等候的第一位。暂未开放：现在{freeCount > 0 ? '有空闲的师傅，直接派' : '先请客人稍等，有人下钟再派'}。
      </p>
    </div>
  );
}
