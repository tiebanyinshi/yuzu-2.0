// 吧台新版（BarDeskPage）左边那一块的几种样子：制作屏（一单一张卡；制作、待取餐两栏并排，已取、已撤在页签）、
// 点饮（菜单格子 + 这一单）、选规格面板、F8 点菜单。只画，不发请求；选中、动作都由页面给。
import type { ReactNode } from 'react';
import { BellRing, Zap } from 'lucide-react';
import type { DiningReceipt, DiningReceiptLine, DiningReceiptOrder, MenuDish } from '@shared/dining';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { formatYuan } from '@shared/money';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Badge, Kbd } from '../../components/ui';
import { methodOptionsOf } from '../dining/DishOptionsDialog';
import { pickedMethods } from '@shared/dishes';
import { CUP_STATE_LABELS, cupRows, STATE_LABELS, ticketClock, type BarTicket, type TicketState } from './barDeskModel';
import { FLAG_LABELS, FLAGS, unitOf, whoOf, type BarOrder, type CartLine, type Picking } from './barDeskOrder';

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

/** 制作屏上的一单：号（取餐号 / 果吧单）、给谁、状态；一杯一行（第几杯、名字、口味、标记）；整单备注；等了多久（超时标红）；一排触屏按钮 */
export function TicketCard({
  t,
  label,
  sel,
  late,
  now,
  warnMinutes,
  onPick,
  acts,
}: {
  t: BarTicket;
  label: string;
  sel: boolean;
  late: boolean;
  now: number;
  warnMinutes: number;
  onPick: () => void;
  acts: BarAct[];
}) {
  return (
    <div
      role="button"
      tabIndex={-1}
      onClick={onPick}
      data-sel-key={t.key}
      data-testid={`bar-ticket-${label}`}
      className={cn(
        'flex min-w-0 cursor-pointer flex-col gap-1 rounded-[14px] border-2 bg-card px-3 py-2.5 text-left',
        sel ? 'border-yuzu bg-yuzu-tint' : late ? 'border-clay/50' : 'border-line',
        t.state === 'gone' && 'opacity-75',
      )}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="num text-[22px] leading-none font-bold" data-testid="bar-ticket-no">
          {label}
        </span>
        <span className="min-w-0 truncate text-[13px] text-ink-2">{t.where}</span>
        <span className="ml-auto">
          <StateBadge s={t.state} />
        </span>
      </div>
      <ul className="grid gap-1">
        {cupRows(t).map(({ k, seq }) => (
          <li key={k.id} className={cn('text-[13.5px]', k.status === 'cancelled' && 'text-ink-4 line-through')}>
            <span className="num mr-1.5 text-[12px] text-ink-3">{seq}</span>
            <span className="font-semibold">{k.name}</span>
            {k.quantity > 1 && <span className="num ml-1 text-ink-2">×{k.quantity}</span>}
            <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
              <CupFlags k={k} />
            </span>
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
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => onAdd(d)}
                className={cn('min-h-[64px] rounded-[12px] border px-3 py-1.5 text-left', on ? 'border-yuzu bg-yuzu-tint' : 'border-line bg-paper-2 hover:border-line-strong', why && 'opacity-70')}
                data-testid={`bar-dish-${d.name}`}
              >
                <span className="block text-[14px] font-bold">{d.name}</span>
                <span className="block text-[12px] text-ink-3">
                  {ord.searching ? `${DINING_OUTLET_LABELS[d.outlet]} · ` : ''}
                  {d.group}
                </span>
                {why ? (
                  <span className="block text-[12px] font-semibold text-clay">{why}</span>
                ) : (
                  <span className="flex items-baseline gap-1.5">
                    <Money cents={d.price} className="text-[13.5px] font-bold" />
                    {d.remaining !== null && <span className="text-[12px] font-semibold text-ember">剩 {d.remaining} 份</span>}
                  </span>
                )}
              </button>
            );
          })}
        </div>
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
  // 后台「首杯赠」关了就不写（柚子开关关着时下单不折）
  const firstCup = !!ord.menu.data?.rules.firstCupFree;
  return (
    <section className="flex min-h-[260px] w-full min-w-0 flex-col rounded-[14px] border border-line bg-card lg:w-[340px] lg:shrink-0" data-testid="bar-cart">
      <div className="shrink-0 border-b border-line px-3.5 py-2.5">
        <h3 className="text-[15px] font-bold" data-testid="bar-cart-who">
          {t ? `${whoOf(t)}${t.kind === 'guest' ? ` · ${t.g.guest}` : ` · ${t.guests} 位`}` : '还没选客人'}
        </h3>
        <p className="truncate text-[12px] text-ink-3" title={firstCup ? '手牌客人水吧每个小分类第一杯赠，下单时柚子自动折；桌台不送' : undefined}>
          {t ? (t.kind === 'guest' ? `挂手牌，收银台一起结${firstCup ? ' · 水吧每小类首杯赠' : ''}` : `记在桌上，桌台结账${firstCup ? ' · 不送首杯' : ''}`) : '感应手牌，或敲手牌号、桌号回车'}
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2" data-testid="bar-cart-lines">
        {ord.lines.map((l, i) => (
          <CartRow key={l.key} l={l} on={i === ord.cur} onPick={() => ord.setCur(i)} />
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
          {ord.op.busy ? '正在下单…' : (ord.problem ?? `下单 ${ord.count} 杯 · ${formatYuan(ord.total)}`)}
          {!ord.problem && <Kbd>Enter</Kbd>}
        </button>
      </div>
    </section>
  );
}

function CartRow({ l, on, onPick }: { l: CartLine & { dish: MenuDish | null }; on: boolean; onPick: () => void }) {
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
        <Money cents={unitOf(l, d) * l.quantity} className="w-[64px] text-right text-[13.5px] font-bold" />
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
              <span className="ml-1.5 text-[12px] font-normal text-ink-3">{st.required ? '必选' : st.multi ? '可多选' : '可不选'}</span>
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
