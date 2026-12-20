// 吧台新版（BarDeskPage）右边一栏的几块：刚刚、选中这一单、叫号屏预览、杯贴、这位客人的饮品、提示。只画；动作按钮由页面给。
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { PickupBoard } from '@shared/dining-meals';
import { pickupLabel } from '@shared/dining-meals';
import { cn, formatTime } from '../../lib/utils';
import { PrintButton } from '../print/PrintButton';
import { ActRow, ComboLines, CupFlags, partClock, PartLines, StateBadge, type BarAct } from './barDeskViews';
import { BAR_OUTLET_LABELS, CUP_STATE_LABELS, cupRows, ticketClock, type BarPart, type BarTicket } from './barDeskModel';

export type { Recent as BarRecent } from './kitchenDeskSide';

const card = 'rounded-[14px] border border-line bg-card px-4 py-3';

/** 选中这一单：号和状态、给谁、送到哪、下单（谁、几点）、一杯一行（套餐含的、别的档口做到哪）、整单备注、等了多久；一排按钮；水吧的单能打杯贴（现成的打印页） */
export function TicketDetail({
  t,
  label,
  now,
  warnMinutes,
  late,
  station,
  acts,
}: {
  t: BarTicket;
  label: string;
  now: number;
  warnMinutes: number;
  late: boolean;
  /** 看全部档口、又有几个档口时每一杯写档口 */
  station: boolean;
  acts: BarAct[];
}) {
  return (
    <div className={card} data-testid="bar-detail">
      <h2 className="mb-1 text-[13px] font-bold">选中这一单</h2>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="num text-[22px] font-bold">{label}</span>
        <StateBadge s={t.state} />
        <span className="text-[12.5px] text-ink-3">{BAR_OUTLET_LABELS[t.outlet]}</span>
      </div>
      <dl className="mt-2 grid grid-cols-[4.5em_1fr] gap-x-2 gap-y-1 text-[12.5px]">
        <dt className="text-ink-3">给谁</dt>
        <dd>
          {t.where}
          {t.guest && t.tableName === null ? ` · ${t.guest}` : ''}
          {t.tableName !== null ? '（记在桌上）' : ''}
        </dd>
        {t.deliver && (
          <>
            <dt className="text-ink-3">送到</dt>
            <dd className="font-semibold text-pine" data-testid="bar-detail-deliver">
              {t.deliver}
            </dd>
          </>
        )}
        <dt className="text-ink-3">下单</dt>
        <dd>
          {formatTime(t.createdAt)} · {t.postedByName} · 单号 <span className="num">{t.orderNo}</span>
        </dd>
        <dt className="text-ink-3">时间</dt>
        <dd className={cn(late && 'font-semibold text-clay')}>
          {ticketClock(t, now, formatTime)}
          {late ? `（超过 ${warnMinutes} 分钟）` : ''}
        </dd>
      </dl>
      <ul className="mt-2 grid gap-1 border-t border-dashed border-line pt-2">
        {cupRows(t).map(({ k, seq }) => (
          <li key={k.id} className={cn('flex flex-wrap items-baseline gap-x-1.5 text-[13px]', k.status === 'cancelled' && 'text-ink-4 line-through')}>
            <span className="num text-[12px] text-ink-3">{seq}</span>
            <span className="font-semibold">{k.name}</span>
            {k.quantity > 1 && <span className="num">×{k.quantity}</span>}
            <CupFlags k={k} />
            <span className="ml-auto text-[12px] text-ink-3">
              {station ? `${k.stationName} · ` : ''}
              {CUP_STATE_LABELS[k.status]}
            </span>
            {k.note && <span className="basis-full text-[12.5px] text-ink-3">{k.note}</span>}
            <ComboLines k={k} />
          </li>
        ))}
      </ul>
      {t.orderNote && <p className="mt-1.5 rounded-md bg-paper-2 px-2 py-1 text-[12.5px] text-ink-2">整单备注：{t.orderNote}</p>}
      <div className="mt-2.5">
        <ActRow acts={acts} where="side" />
      </div>
      {t.outlet === 'water' && t.state !== 'gone' && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-ink-3">
          <PrintButton path={`/print/cup-labels/${encodeURIComponent(t.orderNo)}`} size="sm" testId="bar-cup-print">
            打这一单杯贴
          </PrintButton>
          <span>现成的打印页（浏览器打印）</span>
        </div>
      )}
      <p className="mt-2 text-[12px] text-ink-3">撤饮品按这一杯的状态：排队中直接撤，制作中选责任方，做好的、已取的要经理授权（没超过小额退菜上限的柚子现在直接撤；提交审批暂未开放）</p>
    </div>
  );
}

/** 选中的是套餐在水吧果吧做的一样（子项单）：哪一单、哪个套餐、做到哪；上菜在套餐那一张上点，不叫号、不打杯贴、不单独撤 */
export function PartDetail({ x, label, now, acts }: { x: BarPart; label: string; now: number; acts: BarAct[] }) {
  return (
    <div className={card} data-testid="bar-detail">
      <h2 className="mb-1 text-[13px] font-bold">选中这一样（套餐里的）</h2>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-[17px] font-bold">{label}</span>
        <StateBadge s={x.state} />
        <span className="text-[12.5px] text-ink-3">
          {BAR_OUTLET_LABELS[x.outlet]} · {x.p.stationName}
        </span>
      </div>
      <div className="mt-2 grid gap-1">
        <PartLines x={x} />
        <p className="text-[12.5px] text-ink-3">
          下单 {formatTime(x.createdAt)} · 单号 <span className="num">{x.p.orderNo}</span> · {partClock(x, now)}
        </p>
      </div>
      <div className="mt-2.5">
        <ActRow acts={acts} where="side" />
      </div>
      <p className="mt-2 text-[12px] text-ink-3">套餐是餐厅的单：上菜在套餐那一张上点（上菜页 / 后厨传菜口），不叫号、不打杯贴；要撤 F8 在点菜单里撤套餐那一行</p>
    </div>
  );
}

/**
 * 取餐叫号（8.2.19 的叫号屏，水吧功能变更需求第 1 条：顶层「取餐叫号」页签删了，收进「待取餐」这一页）：
 * 请取餐的号大字、制作中的号一行；「全屏」把这一块铺满屏幕（水吧门口的电视开吧台的待取餐页，点全屏）。
 * 叫号（F2）在待取餐的单上按，念一声「请 A004 号取餐」，只在这台电脑上出声，不弹窗
 */
export function PickupCallBoard({ board, speech }: { board: PickupBoard | undefined; speech: { supported: boolean; blocked: boolean } }) {
  const ref = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === ref.current && !!ref.current);
    document.addEventListener('fullscreenchange', on);
    return () => document.removeEventListener('fullscreenchange', on);
  }, []);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void ref.current?.requestFullscreen?.().catch(() => undefined);
  };
  const ready = board?.ready ?? [];
  const making = board?.making ?? [];
  return (
    <div ref={ref} className={cn('rounded-[12px] bg-ink text-paper', full ? 'flex h-full flex-col justify-center gap-10 p-12' : 'px-4 py-3')} data-testid="bar-pickups">
      <div className="flex items-center gap-3">
        <p className={cn('font-bold text-pine-soft', full ? 'text-[40px]' : 'text-[13px]')}>请取餐</p>
        <span className={cn('num text-paper/70', full ? 'text-[28px]' : 'text-[12.5px]')}>{ready.length}</span>
        {!full && (
          <span className="ml-auto flex items-center gap-2 text-[12px] text-paper/70">
            {!speech.supported ? '这台浏览器不能朗读，叫号只记次数' : speech.blocked ? '先点一下页面，叫号才出声' : '选中一单按 F2 叫号'}
            <button type="button" onClick={toggle} className="rounded-full border border-paper/40 bg-transparent px-2.5 py-1 font-semibold text-paper hover:bg-paper/10" data-testid="bar-pickups-full">
              全屏
            </button>
          </span>
        )}
      </div>
      <p className={cn('num flex flex-wrap font-bold', full ? 'gap-x-10 gap-y-4 text-[104px] leading-none' : 'mt-1 gap-x-4 text-[30px] leading-tight')} data-testid="bar-pickups-ready">
        {ready.length ? ready.map((n) => <span key={n}>{pickupLabel(n)}</span>) : <span className={cn('font-normal text-paper/70', full ? 'text-[36px]' : 'text-[14px]')}>没有</span>}
      </p>
      <p className={cn(full ? 'text-[32px]' : 'mt-1.5 text-[12.5px]')} data-testid="bar-pickups-making">
        <span className="text-paper/70">制作中：</span>
        <span className="num">{making.length ? making.map(pickupLabel).join('  ') : '没有'}</span>
      </p>
      {full && (
        <button type="button" onClick={toggle} className="self-start rounded-full border border-paper/40 bg-transparent px-4 py-2 text-[18px] text-paper/80">
          退出全屏（Esc）
        </button>
      )}
    </div>
  );
}

/** 点饮时：这位客人这会儿在吧台的单（找这位客人的饮品） */
export function GuestDrinks({ who, list, labelOf }: { who: string; list: BarTicket[]; labelOf: (t: BarTicket) => string }) {
  return (
    <div className={card} data-testid="bar-guest-drinks">
      <h2 className="mb-1 text-[13px] font-bold">{who} 在吧台的单</h2>
      {list.length ? (
        <ul className="grid gap-1 text-[12.5px]">
          {list.map((t) => (
            <li key={t.key} className="flex flex-wrap items-baseline gap-x-2">
              <span className="num font-bold">{labelOf(t)}</span>
              <StateBadge s={t.state} />
              <span className="min-w-0 truncate text-ink-2">{t.live.map((k) => k.name).join('、') || t.items.map((k) => k.name).join('、')}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-ink-3">今天这会儿没有在做、等取的</p>
      )}
    </div>
  );
}

export function SideNote({ children }: { children: ReactNode }) {
  return <p className="px-1 text-[12px] text-ink-3">{children}</p>;
}

export function HintCard({ text }: { text: string }) {
  return (
    <div className="rounded-[14px] border border-dashed border-line bg-card px-3.5 py-2.5 text-[12.5px] text-ink-2" data-testid="bar-hint">
      <span className="mb-0.5 block text-[12px] font-semibold text-ink-3">就地问一句 · 提示</span>
      {text}
    </div>
  );
}
