// 吧台新版（BarDeskPage）左边那一块的几种样子：制作屏（一单一张卡；制作、待取餐两栏并排，已取、已撤在页签）、
// 点饮（菜单格子 + 这一单）、选规格面板、F8 点菜单。只画，不发请求；选中、动作都由页面给。
import type { ReactNode } from 'react';
import { BellRing, Zap } from 'lucide-react';
import type { DiningReceipt, DiningReceiptLine, DiningReceiptOrder, KitchenItem, KitchenStation, MenuDish } from '@shared/dining';
import { DINING_OUTLET_LABELS, kitchenElapsed } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { deskTargetOf } from '../../lib/deskPresence';
import { cn, formatTime } from '../../lib/utils';
import { DeskPresenceNote } from '../frontdesk/DeskPresence';
import { Money } from '../../components/Money';
import { Badge, Kbd } from '../../components/ui';
import { OffSaleHint } from '../dining/DishBlockedNotice';
import { methodOptionsOf } from '../dining/DishOptionsDialog';
import { fixedMethodBadges, partsText, pickedMethods } from '@shared/dishes';
import { PartTicketsLine } from '../dining/KitchenParts';
import { CUP_STATE_LABELS, cupRows, STATE_LABELS, ticketClock, type BarPart, type BarTicket, type TicketState } from './barDeskModel';
import { unitOf, whoOf, type BarOrder, type CartLine } from './barDeskOrder';
import { dueText, FLAG_LABELS, FLAGS, freeFruit } from './orderDeskCart';
import type { Picking } from './orderDeskPick';

/** 一个动作按钮（卡片上、右栏、单下面）：键、名字；soon = 暂未开放（照样能点，点了提示）；off = 灰着写原因 */
export type BarAct = { key: string; name: string; run: () => void; soon?: boolean; off?: string | false; main?: boolean };

export function ActRow({ acts, where, small = false }: { acts: BarAct[]; where: string; small?: boolean }) {
  return (
    <div className={cn('flex gap-1.5', small && where === 'cart' ? 'overflow-x-auto pb-0.5' : 'flex-wrap')} data-testid={`bar-acts-${where}`}>
      {acts.map((a) => (
        <button
          key={a.key}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            a.run();
          }}
          title={a.soon ? '暂未开放' : a.off || undefined}
          aria-disabled={!!a.off}
          className={cn(
            small
              ? 'flex h-8 shrink-0 items-center gap-1 rounded-[9px] border px-2 text-[12.5px] font-bold whitespace-nowrap'
              : 'flex min-h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-[13px] font-bold',
            a.off ? 'border-line bg-paper-2 text-ink-4' : a.main ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink',
            a.soon && 'text-ink-3',
          )}
          data-testid={`bar-act-${where}-${a.key}`}
        >
          <Kbd>{a.key}</Kbd> {a.name}
          {a.soon && <span className="text-[12px] font-normal">（暂未开放）</span>}
        </button>
      ))}
    </div>
  );
}

const STATE_TONE: Record<TicketState, 'neutral' | 'lake' | 'pine' | 'moss' | 'clay'> = { queued: 'neutral', cooking: 'lake', done: 'pine', served: 'moss', gone: 'clay' };
export const StateBadge = ({ s }: { s: TicketState }) => <Badge tone={STATE_TONE[s]}>{STATE_LABELS[s]}</Badge>;

/** 一杯后面的小标记：等叫、加急、打包、被催 */
export function CupFlags({ k }: { k: { hold?: boolean; urgent?: boolean; takeaway?: boolean; rushCount?: number; status?: string } }) {
  return (
    <>
      {k.hold && k.status === 'queued' && <Badge tone="neutral">等叫</Badge>}
      {k.urgent && (
        <Badge tone="clay" icon={<Zap className="size-3" />}>
          加急
        </Badge>
      )}
      {k.takeaway && <Badge tone="ember">打包</Badge>}
      {!!k.rushCount && (
        <Badge tone="ember" icon={<BellRing className="size-3" />}>
          被催{k.rushCount > 1 ? ` ${k.rushCount} 次` : ''}
        </Badge>
      )}
    </>
  );
}

/** 套餐（照旧版出品单）：下单当时含的几样，在别的档口做的几样各做到哪了 */
export function ComboLines({ k }: { k: KitchenItem }) {
  if (!k.parts.length && !k.partTickets?.length) return null;
  return (
    <span className="block basis-full">
      {k.parts.length > 0 && (
        <span className="block text-[12.5px] font-semibold text-lake" data-testid={`bar-parts-${k.id}`}>
          {k.quantity > 1 ? '每份含 ' : '含 '}
          {partsText(k.parts)}
        </span>
      )}
      <PartTicketsLine k={k} />
    </span>
  );
}

/** 新单（下单 60 秒内，照旧版）：卡片套一圈黄，再写「新单」两个字（不只靠颜色） */
const NewBadge = ({ on }: { on: boolean }) => (on ? <Badge tone="yuzu">新单</Badge> : null);

/** 卡片的外框：点一下选中；选中、超时、新单、已撤各一种样子 */
function CardBox({
  k,
  testId,
  sel,
  late,
  fresh,
  dim,
  dashed,
  onPick,
  children,
}: {
  k: string;
  testId: string;
  sel: boolean;
  late: boolean;
  fresh: boolean;
  dim?: boolean;
  dashed?: boolean;
  onPick: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role="button"
      tabIndex={-1}
      onClick={onPick}
      data-sel-key={k}
      data-testid={testId}
      data-fresh={fresh ? '' : undefined}
      className={cn(
        'flex min-w-0 cursor-pointer flex-col gap-1 rounded-[14px] border-2 bg-card px-3 py-2.5 text-left',
        dashed && 'border-dashed',
        sel ? 'border-yuzu bg-yuzu-tint' : late ? 'border-clay/50' : dashed ? 'border-lake/60' : 'border-line',
        fresh && !sel && 'ring-2 ring-yuzu/60',
        dim && 'opacity-75',
      )}
    >
      {children}
    </div>
  );
}

/** 制作屏上的一单：号（取餐号 / 果吧单）、给谁、送到哪、状态；一杯一行（第几杯、名字、口味、标记、套餐含的）；整单备注；等了多久（超时标红）；一排触屏按钮 */
export function TicketCard({
  t,
  label,
  sel,
  late,
  fresh,
  station,
  now,
  warnMinutes,
  onPick,
  acts,
}: {
  t: BarTicket;
  label: string;
  sel: boolean;
  late: boolean;
  fresh: boolean;
  /** 看全部档口、又有几个档口时写档口 */
  station: boolean;
  now: number;
  warnMinutes: number;
  onPick: () => void;
  acts: BarAct[];
}) {
  const first = t.items[0]?.stationId;
  return (
    <CardBox k={t.key} testId={`bar-ticket-${label}`} sel={sel} late={late} fresh={fresh} dim={t.state === 'gone'} onPick={onPick}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="num text-[22px] leading-none font-bold" data-testid="bar-ticket-no">
          {label}
        </span>
        <span className="min-w-0 truncate text-[13px] text-ink-2">
          {t.where}
          {station && ` · ${t.items[0]?.stationName ?? ''}`}
        </span>
        {t.deliver && (
          <span className="text-[13px] font-bold text-pine" data-testid="bar-ticket-deliver">
            {t.deliver}
          </span>
        )}
        <span className="ml-auto inline-flex gap-1">
          <NewBadge on={fresh} />
          <StateBadge s={t.state} />
        </span>
      </div>
      <ul className="grid gap-1">
        {cupRows(t).map(({ k, seq }) => (
          <li key={k.id} className={cn('text-[13.5px]', k.status === 'cancelled' && 'text-ink-4 line-through')}>
            <span className="num mr-1.5 text-[12px] text-ink-3">{seq}</span>
            <span className="font-semibold">{k.name}</span>
            {k.quantity > 1 && <span className="num ml-1 text-ink-2">×{k.quantity}</span>}
            {station && k.stationId !== first && <span className="ml-1 text-[12.5px] text-ink-3">· {k.stationName}</span>}
            <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
              <CupFlags k={k} />
            </span>
            <ComboLines k={k} />
            {(k.note || k.status === 'cancelled' || k.status !== t.live[0]?.status) && (
              <span className="block text-[12.5px] text-ink-3">
                {[k.note, k.status === 'cancelled' ? '已撤' : k.status !== t.live[0]?.status ? CUP_STATE_LABELS[k.status] : ''].filter(Boolean).join(' · ')}
              </span>
            )}
          </li>
        ))}
      </ul>
      {t.orderNote && <p className="rounded-md bg-paper-2 px-2 py-1 text-[12.5px] text-ink-2">整单：{t.orderNote}</p>}
      {t.visitClosed && <Badge tone="ember">{t.tableName !== null ? '这桌已结账' : '客人已结账'}</Badge>}
      <p className={cn('num text-[13px] font-semibold', late ? 'text-clay' : 'text-ink-2')} data-testid="bar-ticket-clock">
        {ticketClock(t, now, formatTime)}
        {late && `（超过 ${warnMinutes} 分钟）`}
      </p>
      {acts.length > 0 && <ActRow acts={acts} where="card" small />}
    </CardBox>
  );
}

/** 子项单写到哪一步了：等了 N 分钟 / 做好 N 分钟（随套餐上，不叫号） */
export const partClock = (x: BarPart, now: number) =>
  x.p.status === 'done' ? `做好 ${kitchenElapsed(x.p.doneAt ?? x.createdAt, now)} 分钟 · 随套餐上，不叫号` : `等了 ${kitchenElapsed(x.createdAt, now)} 分钟`;

/** 子项单这一样是哪个套餐里的（换过的写原来是哪一样）、口味、整单备注 */
export function PartLines({ x }: { x: BarPart }) {
  const { p } = x;
  return (
    <>
      <p className="text-[13.5px]">
        <span className="font-semibold">{p.name}</span>
        <span className="num ml-1 text-ink-2">×{p.quantity}</span>
        {p.hold && (
          <span className="ml-1 align-middle">
            <Badge tone="neutral">等叫</Badge>
          </span>
        )}
      </p>
      <p className="rounded-md bg-lake-soft px-2 py-0.5 text-[12.5px] font-semibold text-lake" data-testid={`bar-part-combo-${p.id}`}>
        套餐「{p.comboName}」里的{p.swappedFrom ? `（原 ${p.swappedFrom}）` : ''}
      </p>
      {p.note && <p className="text-[12.5px] text-ink-3">{p.note}</p>}
      {p.orderNote && <p className="rounded-md bg-paper-2 px-2 py-1 text-[12.5px] text-ink-2">整单：{p.orderNote}</p>}
    </>
  );
}

/** 制作屏上的一张子项单（套餐在水吧、果吧做的一样，虚线框，照旧版）：给谁、哪个套餐里的、等了多久；上菜在套餐那一张上点 */
export function PartCard({ x, sel, late, fresh, now, onPick, acts }: { x: BarPart; sel: boolean; late: boolean; fresh: boolean; now: number; onPick: () => void; acts: BarAct[] }) {
  return (
    <CardBox k={x.key} testId={`bar-part-${x.p.id}`} sel={sel} late={late} fresh={fresh} dashed onPick={onPick}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-[15px] leading-none font-bold">套餐</span>
        <span className="min-w-0 truncate text-[13px] text-ink-2">{x.where}</span>
        <span className="ml-auto inline-flex gap-1">
          <NewBadge on={fresh} />
          <StateBadge s={x.state} />
        </span>
      </div>
      <PartLines x={x} />
      {x.p.visitClosed && <Badge tone="ember">{x.p.tableName !== null ? '这桌已结账' : '客人已结账'}</Badge>}
      <p className={cn('num text-[13px] font-semibold', late ? 'text-clay' : 'text-ink-2')}>{partClock(x, now)}</p>
      {acts.length > 0 && <ActRow acts={acts} where="card" small />}
    </CardBox>
  );
}

/** 按档口看（照旧版厨房屏）：一个出品口有几个档口时，「全部档口」和每个档口一排；F3 一个一个换 */
export function StationChips({ stations, cur, onPick }: { stations: readonly KitchenStation[]; cur: number | 'all'; onPick: (v: number | 'all') => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="档口" data-testid="bar-stations">
      {[{ id: 'all' as const, name: '全部档口' }, ...stations].map((s) => (
        <button
          key={s.id}
          type="button"
          role="radio"
          aria-checked={cur === s.id}
          onClick={() => onPick(s.id)}
          className={cn('h-8 rounded-full border px-3 text-[13px] font-semibold', cur === s.id ? 'border-lake/60 bg-lake-soft text-lake' : 'border-line bg-card text-ink-2 hover:text-ink')}
          data-testid={`bar-station-${s.name}`}
        >
          {s.name}
        </button>
      ))}
    </div>
  );
}

// ───────────── 已取：横条列表（水吧功能变更需求第 4 条） ─────────────

/** 已取一行一单的几列：号、给谁、饮品、备注、下单、已取、动作（宽屏一行排开；窄的横着滚，不挤成卡片） */
const SERVED_COLS = 'grid-cols-[minmax(4.5em,auto)_minmax(6em,1fr)_minmax(8em,2fr)_minmax(5em,1.2fr)_3.5em_3.5em_auto]';

/** 已取的表头 */
function ServedHead() {
  return (
    <div className={cn('grid items-center gap-x-3 border-b border-line px-4 py-2 text-[12.5px] font-semibold text-ink-3', SERVED_COLS)} data-testid="bar-served-head">
      <span className="pl-4">号</span>
      <span>给谁</span>
      <span>饮品</span>
      <span>备注</span>
      <span>下单</span>
      <span>已取</span>
      <span className="text-right">操作</span>
    </div>
  );
}

const Dash = () => <span className="text-ink-4">—</span>;

/**
 * 已取的一单一行（字段照原来卡片上的：号、给谁、送到哪、一杯一杯、口味备注、整单备注、已结账、几点取的、F4 撤回一步 / Del 撤单）；
 * 点一下选中（右栏「选中这一单」照旧）
 */
export function ServedRow({ t, label, sel, station, onPick, acts }: { t: BarTicket; label: string; sel: boolean; station: boolean; onPick: () => void; acts: BarAct[] }) {
  const notes = [...new Set(t.items.map((k) => k.note).filter(Boolean))];
  const cancelled = t.items.filter((k) => k.status === 'cancelled').length;
  const calls = Math.max(0, ...t.items.map((k) => k.pickupCalls ?? 0));
  return (
    <div
      role="button"
      tabIndex={-1}
      onClick={onPick}
      data-sel-key={t.key}
      data-selected={sel ? 'true' : undefined}
      data-testid={`bar-served-row-${label}`}
      className={cn(
        'grid min-h-12 cursor-pointer items-center gap-x-3 border-b border-line px-4 py-2.5 text-left text-[13.5px] last:border-b-0',
        SERVED_COLS,
        sel ? 'bg-yuzu-tint' : 'hover:bg-paper-2',
      )}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className={cn('size-2 shrink-0 rounded-full', t.visitClosed ? 'bg-ink-4' : 'bg-moss')} aria-hidden />
        <span className="num truncate text-[15px] font-bold" data-testid="bar-served-no">
          {label}
        </span>
      </span>
      <span className="min-w-0 truncate text-ink-2">
        {t.where}
        {station && ` · ${t.items[0]?.stationName ?? ''}`}
        {t.deliver && <span className="block truncate text-[12.5px] font-semibold text-pine">{t.deliver}</span>}
      </span>
      <span className="min-w-0 truncate" title={t.items.map((k) => `${k.name}${k.quantity > 1 ? ` ×${k.quantity}` : ''}`).join('、')}>
        {t.items.map((k, i) => (
          <span key={k.id} className={cn(k.status === 'cancelled' && 'text-ink-4 line-through')}>
            {i > 0 && '、'}
            <span className="font-semibold">{k.name}</span>
            {k.quantity > 1 && <span className="num text-ink-2"> ×{k.quantity}</span>}
            {k.urgent && <span className="text-clay">（加急）</span>}
            {k.takeaway && <span className="text-ember">（打包）</span>}
          </span>
        ))}
        <span className="num ml-1.5 text-[12px] text-ink-3">
          {t.live.reduce((n, k) => n + k.quantity, 0)} 杯{cancelled ? ` · 撤 ${cancelled}` : ''}
        </span>
      </span>
      <span className="min-w-0 truncate text-[12.5px]">
        {t.visitClosed ? (
          <span className="font-semibold text-yuzu-deep">{t.tableName !== null ? '这桌已结账' : '客人已结账'}</span>
        ) : notes.length || t.orderNote ? (
          <span className="text-ink-2" title={[...notes, t.orderNote && `整单：${t.orderNote}`].filter(Boolean).join('；')}>
            {[...notes, t.orderNote && `整单：${t.orderNote}`].filter(Boolean).join('；')}
          </span>
        ) : (
          <Dash />
        )}
      </span>
      <span className="num text-ink-2">{formatTime(t.createdAt)}</span>
      <span className="num font-semibold text-moss" data-testid="bar-served-at">
        {t.servedAt ? formatTime(t.servedAt) : <Dash />}
        {calls > 0 && <span className="block text-[12px] font-normal text-ink-3">叫号 {calls} 次</span>}
      </span>
      <span className="flex justify-end">{acts.length > 0 ? <ActRow acts={acts} where="row" small /> : <Dash />}</span>
    </div>
  );
}

/** 已取的横条列表（宽度不够时整张横着滚，一行不折） */
export function ServedList({ children, empty, testId }: { children: ReactNode[]; empty: string; testId: string }) {
  return (
    <div className="overflow-x-auto rounded-[12px] border border-line bg-card" data-testid={testId}>
      <div className="min-w-[640px]">
        <ServedHead />
        {children.length ? children : <p className="px-2 py-8 text-center text-[13px] text-ink-3">{empty}</p>}
      </div>
    </div>
  );
}

/** 一栏卡片（制作、待取餐、已取、已撤）；空的写一句 */
export function TicketGrid({ children, empty, testId }: { children: ReactNode[]; empty: string; testId: string }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] content-start gap-2.5" data-testid={testId}>
      {children.length ? children : <p className="col-span-full px-2 py-8 text-center text-[13px] text-ink-3">{empty}</p>}
    </div>
  );
}

// ───────────── 点饮 ─────────────

/** 菜单：小分类（← → 换）、一格一格的饮品；搜的时候是搜到的（不能卖的也列出来写原因）；下面写收起来的几道 */
export function MenuGrid({ ord, onAdd }: { ord: BarOrder; onAdd: (d: MenuDish) => void }) {
  const list = ord.shown;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-line px-4 py-2" data-testid="bar-groups">
        {['', ...ord.groups].map((g) => (
          <button
            key={g || '*'}
            type="button"
            onClick={() => ord.setGroup(g)}
            aria-pressed={!ord.searching && g === ord.group}
            className={cn('h-8 rounded-full border px-3 text-[13px] font-semibold', !ord.searching && g === ord.group ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2')}
          >
            {g || '全部'}
          </button>
        ))}
        <span className="text-[12px] text-ink-3">
          <Kbd>←</Kbd> <Kbd>→</Kbd> 换分类
        </span>
        {ord.searching && (
          <span className="ml-auto text-[12.5px] font-semibold text-yuzu-deep" data-testid="bar-searching">
            正在找「{ord.word}」{ord.qty > 1 ? ` × ${ord.qty} 杯` : ''}，↑↓ 选，回车加入
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3" data-testid="bar-menu">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
          {list.map((d) => {
            const why = ord.unsellable(d);
            const on = ord.hit?.id === d.id;
            const tags = [d.spec, ...fixedMethodBadges(methodOptionsOf(d), d.methodGroups ?? [])].filter(Boolean);
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => onAdd(d)}
                className={cn('min-h-[64px] rounded-[12px] border px-3 py-1.5 text-left', on ? 'border-yuzu bg-yuzu-tint' : 'border-line bg-paper-2 hover:border-line-strong', why && 'opacity-70')}
                data-testid={`bar-dish-${d.name}`}
              >
                <span className="block text-[14px] font-bold">{d.name}</span>
                <span className="block text-[12px] text-ink-3">{[ord.searching ? DINING_OUTLET_LABELS[d.outlet] : '', d.group, ...tags].filter(Boolean).join(' · ')}</span>
                {why ? (
                  <span className="block text-[12px] font-semibold text-clay">{why}</span>
                ) : (
                  <span className="flex items-baseline gap-1.5">
                    {freeFruit(d, ord.menu.data?.rules) ? <span className="text-[13.5px] font-bold">免费</span> : <Money cents={d.price} className="text-[13.5px] font-bold" />}
                    {d.remaining !== null && <span className="text-[12px] font-semibold text-ember">剩 {d.remaining} 份</span>}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <OffSaleHint dish={ord.hit} from="吧台" newTab />
        {!list.length && (
          <p className="px-2 py-6 text-center text-[13px] text-ink-3">{ord.searching ? `没有对得上「${ord.word}」的饮品` : ord.menu.data ? `${ord.outletLabel}这一类现在没有能卖的` : '正在取菜单…'}</p>
        )}
        {ord.hidden.length > 0 && (
          <p className="mt-2.5 text-[12.5px] text-ink-3" data-testid="bar-hidden">
            另有 {ord.hidden.length} 道不在售卖时段或已沽清（{ord.hidden.map((d) => d.name).join('、')}），搜名字能看到原因
          </p>
        )}
      </div>
    </div>
  );
}

/** 这一单：点给谁、一行一杯（↑↓ 选；标记、口味）、单下面一排按钮、整单备注、下单按钮 */
export function CartPanel({ ord, acts, pending, onSubmit }: { ord: BarOrder; acts: BarAct[]; pending: ReactNode; onSubmit: () => void }) {
  const t = ord.target;
  // 后台「水吧赠饮」关了就不写（柚子开关关着时下单不折；店主 2026-12-13 起取代首杯赠，WG1）
  const gift = ord.menu.data?.rules.firstCupFree ? (ord.menu.data.rules.waterGiftHours ?? 2) : null;
  return (
    <section className="flex min-h-[260px] w-full min-w-0 flex-col rounded-[14px] border border-line bg-card lg:w-[clamp(230px,27cqw,340px)] lg:shrink-0" data-testid="bar-cart">
      <div className="shrink-0 border-b border-line px-3.5 py-2.5">
        <h3 className="text-[15px] font-bold" data-testid="bar-cart-who">
          {t ? `${whoOf(t)}${t.kind === 'guest' ? ` · ${t.g.guest}${t.g.deliverRoom ? ` · 送到 ${t.g.deliverRoom}` : ''}` : ` · ${t.guests} 位`}` : '还没选客人'}
        </h3>
        <p className="truncate text-[12px] text-ink-3" title={gift ? `门票客人（免票的除外）入场后第一杯赠、之后每 ${gift} 小时再赠一杯，下单时柚子自动免最贵的那杯；没挂手牌的桌台不送` : undefined}>
          {t
            ? t.kind === 'guest'
              ? `挂手牌，收银台一起结${gift ? ` · 每 ${gift} 小时赠一杯` : ''}`
              : ord.buffet
                ? '自助桌，不收钱'
                : `记在桌上，桌台结账${gift ? ' · 不赠饮' : ''}`
            : '感应手牌，或敲手牌号、桌号回车'}
        </p>
        {t && <DeskPresenceNote {...deskTargetOf(t)} className="mt-1.5" />}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="bar-cart-lines">
        {ord.lines.map((l, i) => (
          <CartRow key={l.key} l={l} free={ord.buffet || freeFruit(l.dish, ord.menu.data?.rules)} on={i === ord.cur} onPick={() => ord.setCur(i)} />
        ))}
        {!ord.lines.length && <p className="px-2 py-6 text-center text-[13px] text-ink-3">单里还没有东西：敲首字母找饮品（bqcz），要几杯写 bqcz 2</p>}
        {ord.orderNote && <p className="mt-1 rounded-md bg-paper-2 px-3 py-1.5 text-[12.5px] text-ink-2">整单备注：{ord.orderNote}</p>}
      </div>
      <div className="shrink-0 border-t border-line px-3 pt-2 pb-3">
        <div>
          <ActRow acts={acts} where="cart" small />
        </div>
        {pending}
        <button
          type="button"
          onClick={onSubmit}
          disabled={!!ord.problem || ord.op.busy}
          className={cn('mt-2 flex h-12 w-full items-center justify-center gap-2 rounded-[12px] text-[15px] font-bold', ord.problem ? 'bg-paper-3 text-ink-3' : 'bg-pine text-paper')}
          data-testid="bar-go"
        >
          {ord.op.busy ? '正在下单…' : (ord.problem ?? `下单 ${ord.count} 杯 · ${dueText(ord.due)}`)}
          {!ord.problem && <Kbd>Enter</Kbd>}
        </button>
      </div>
    </section>
  );
}

function CartRow({ l, free, on, onPick }: { l: CartLine & { dish: MenuDish | null }; free: boolean; on: boolean; onPick: () => void }) {
  const d = l.dish;
  const methods = d ? pickedMethods(methodOptionsOf(d), l.methods ?? []).map((m) => m.name) : [];
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn('mb-1 block w-full rounded-[10px] border px-3 py-2 text-left', on ? 'border-yuzu bg-yuzu-tint' : 'border-transparent', l.addonOf && 'pl-7')}
      data-testid="bar-cart-line"
    >
      <span className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate text-[14px] font-bold">
          {l.addonOf ? '＋ ' : ''}
          {d?.name ?? '（已下架）'}
        </span>
        <span className="num text-[13px] text-ink-2">×{l.quantity}</span>
        {free ? <span className="w-[64px] text-[13.5px] font-bold">免费</span> : <Money cents={unitOf(l, d) * l.quantity} className="w-[64px] text-right text-[13.5px] font-bold" />}
      </span>
      {(methods.length > 0 || l.note) && <span className="mt-0.5 block text-[12.5px] text-ink-3">{[...methods, l.note].filter(Boolean).join(' · ')}</span>}
      {FLAGS.some((f) => l[f]) && (
        <span className="mt-1 flex flex-wrap gap-1">
          {FLAGS.filter((f) => l[f]).map((f) => (
            <span key={f} className="rounded-full bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep">
              {FLAG_LABELS[f]}
            </span>
          ))}
        </span>
      )}
    </button>
  );
}

/** 杯型 / 温度 / 糖度 / 小料一屏选（数字键选这一组、选完跳下一组，Enter 下一组、最后加入，Esc 不加）；「加入」「不加」两个按钮（触屏） */
export function PickPanel({ p, onOpt, onStep, onAdd, onCancel }: { p: Picking; onOpt: (i: number, group: number) => void; onStep: (i: number) => void; onAdd: () => void; onCancel: () => void }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4" data-testid="bar-pick">
      <h3 className="text-[16px] font-bold">
        {p.dish.name}
        {p.qty > 1 && <span className="num ml-1.5 text-ink-2">×{p.qty}</span>}
      </h3>
      <p className="text-[12.5px] text-ink-3">数字键选这一组（选完跳到下一组）· ← → 换组 · Enter 下一组，最后一组 Enter 加入 · Esc 不加</p>
      <div className="mt-3 grid gap-3">
        {p.steps.map((st, k) => (
          <div key={st.name} className={cn('rounded-[12px] border px-3 py-2', k === p.at ? 'border-pine bg-pine-tint' : 'border-line')} data-testid={`bar-pick-step-${st.name}`}>
            <button type="button" onClick={() => onStep(k)} className="text-[13.5px] font-bold">
              {st.name}
              <span className="ml-1.5 text-[12px] font-normal text-ink-3">
                {st.kind === 'group' && st.required && st.opts.length === 1 ? '固定' : st.required ? '必选' : st.multi ? '可多选' : '可不选'}
              </span>
            </button>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {st.opts.map((x, i) => {
                const picked = p.chosen[k]!.includes(x.value);
                const n = p.chosen[k]!.filter((v) => v === x.value).length;
                return (
                  <button
                    key={x.value}
                    type="button"
                    onClick={() => onOpt(i, k)}
                    className={cn(
                      'flex min-h-9 items-center gap-1.5 rounded-[10px] border px-2.5 text-[13px]',
                      picked ? 'border-pine bg-card font-bold' : 'border-line bg-paper-2',
                      x.off && 'text-ink-4',
                    )}
                  >
                    {k === p.at && <span className="num text-ink-3">{i + 1}</span>}
                    {x.label}
                    {st.kind === 'addon' && n > 1 && <span className="num">×{n}</span>}
                    {x.sub && <span className="text-[12px] text-ink-3">{x.sub}</span>}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={onAdd} className="flex h-10 items-center gap-1.5 rounded-[10px] bg-pine px-4 text-[14px] font-bold text-paper" data-testid="bar-pick-add">
          加入 <Kbd>Enter</Kbd>
        </button>
        <button type="button" onClick={onCancel} className="flex h-10 items-center gap-1.5 rounded-[10px] border border-line bg-paper-2 px-4 text-[14px] font-bold" data-testid="bar-pick-cancel">
          不加 <Kbd>Esc</Kbd>
        </button>
      </div>
    </div>
  );
}

// ───────────── F8 点菜单 ─────────────

export type SheetRow = { o: DiningReceiptOrder; line: DiningReceiptLine };
export const RECEIPT_STATE: Record<DiningReceiptLine['state'], string> = { waiting: '没上', cooking: '制作中', done: '做好了', served: '已上', voided: '已退' };
const pendingState = (s: DiningReceiptLine['state']) => s === 'waiting' || s === 'cooking' || s === 'done';

/** 点菜单的行：最近下的在前；「只看没上的」只列没上、制作中、做好了的 */
export function sheetRows(r: DiningReceipt, all: boolean): SheetRow[] {
  return r.orders
    .flatMap((o) => o.lines.map((line) => ({ o, line })))
    .filter((x) => all || pendingState(x.line.state))
    .sort((a, b) => b.o.postedAt.localeCompare(a.o.postedAt) || b.line.billLineId - a.line.billLineId);
}

/** F8 点菜单：这张手牌（这一桌）所有出品口的单（含餐厅的菜），顶上「没上 · 已上 · 已退」，Tab 只看没上的 / 看全部，选一道 Enter 撤 */
export function SheetView({ title, r, all, cur, onPick }: { title: string; r: DiningReceipt; all: boolean; cur: number; onPick: (i: number) => void }) {
  const rows = sheetRows(r, all);
  const every = sheetRows(r, true);
  const n = (f: (s: DiningReceiptLine['state']) => boolean) => every.filter((x) => f(x.line.state)).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="bar-sheet">
      <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line bg-pine-tint px-4 py-2">
        <h3 className="text-[15px] font-bold">点菜单 · {title}</h3>
        <span className="text-[12.5px] text-ink-2" data-testid="bar-sheet-count">
          {r.guest} · 没上 {n(pendingState)} · 已上 {n((s) => s === 'served')} · 已退 {n((s) => s === 'voided')}
        </span>
        <span className="ml-auto text-[12px] text-ink-3">
          {all ? '看全部' : '只看没上的'} · <Kbd>Tab</Kbd> 切换 · <Kbd>Enter</Kbd> 撤这一道 · <Kbd>Esc</Kbd> 关
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {rows.map(({ o, line }, i) => (
          <button
            key={line.billLineId}
            type="button"
            onClick={() => onPick(i)}
            className={cn('mb-1 grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-[10px] border px-3 py-2 text-left', i === cur ? 'border-yuzu bg-yuzu-tint' : 'border-transparent')}
            data-testid="bar-sheet-row"
          >
            <span className="min-w-0">
              <span className="text-[14px] font-bold">{line.name}</span>
              <span className="num ml-1.5 text-ink-2">×{line.quantity}</span>
              <span className="block text-[12.5px] text-ink-3">
                {[DINING_OUTLET_LABELS[line.outlet], RECEIPT_STATE[line.state], o.pickup ? `取餐号 ${pickupLabel(o.pickup.no)}` : '', `${formatTime(o.postedAt)} ${o.postedByName}`, line.note]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
            <Money cents={line.amount} className={cn('text-[13.5px] font-bold', line.state === 'voided' && 'text-ink-4 line-through')} />
          </button>
        ))}
        {!rows.length && <p className="px-2 py-6 text-center text-[13px] text-ink-3">{all ? '还没有点过' : '都上齐了，没有没上的；按 Tab 看全部'}</p>}
      </div>
    </div>
  );
}
