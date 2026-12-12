/**
 * 第二份文档 P03 需求 1、5（店主 2026-12-09，docs/CRM_ROOM_FLOW.md 第 15 节）：「项目安排」的选房、选项目两个弹窗。
 * 两种选法并存：敲字（房号 / 项目名、编号，完全一样的回车直接选）或按分类点（房型、区域；价目表的分类）。
 * 选房列出康美养生的全部技师房、床位，用不了的置灰并写原因（「该房间已被手牌 … 占用」等），点不了；
 * 选项目按分类分组，写时长与价格（双价的专业价、资深价各一个按钮，点哪个按哪个计费），上面回显已选、可以移除。
 * 弹窗关了筛选条件还在（下一位客人多半选同一类）；点一下就选好关上，Esc / 「返回」不改。
 * 店主 2026-12-12（docs/CRM_ROOM_FLOW.md 第 42 节）：有人在用、还没满的多人间能选（写着已有谁、还能进几位），点了再确认一次「同房加人」；
 * 康美养生的「开单」（这一单的项目、房间两行）也用这两个弹窗。
 * 店主 2026-12-12（第 43 节）：选房弹窗上面一个「自动排房」，点一下按人数与空闲房间挑最合适的一间（推荐的那间卡片上标「推荐」），不敲字直接回车也是它。
 * 店主 2026-12-12（第 45 节）：「自动排房」前面一排房型勾选（AutoRoomTypes，「项目安排」底部也用）：头疗项目勾头疗房，只排进勾的那几类；没动过按项目自动勾。
 */
import { useEffect, useMemo, useState } from 'react';
import { Users, WandSparkles, X } from 'lucide-react';
import { itemCategoryTabs, type PriceTier } from '@shared/catalog';
import { formatYuan } from '@shared/money';
import type { TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { ALL_CATEGORIES, CategoryTabs } from '../../components/CategoryTabs';
import { Dialog } from '../../components/Overlay';
import { Button, Input } from '../../components/ui';
import { composing } from '../../lib/keymap';
import { cn } from '../../lib/utils';
import { filterRoomPicks, itemByText, itemGroups, joinText, NO_ROOM_FILTER, roomByText, roomFacets, type AutoTypeChoice, type RoomAuto, type RoomFilter, type RoomPick } from './roomArrangeModel';
import { capacityText } from './roomDeskCrm';
import { isDual, roomName, tierAsked, tierLabel } from './roomDeskModel';

const chip = (on: boolean) => cn('tap relative h-8 shrink-0 rounded-full px-3 text-[13px] font-semibold transition-colors', on ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:bg-paper-3');

/** 自动排房排进哪几类房（店主 2026-12-12）：能勾的房型、打勾的、是不是还按项目勾着；改了勾选、回到按项目 */
export interface AutoTypesBox {
  choices: readonly AutoTypeChoice[];
  checked: ReadonlySet<string>;
  /** 还没动过：打勾的是按项目对上的房型 */
  byItem: boolean;
  onChange: (next: string[]) => void;
  onReset: () => void;
}

/**
 * 「自动排房」前面的房型勾选（店主 2026-12-12「前面可以先加勾选内容再点击自动排房，比如头疗项目，我勾选头疗房再去给我自动排头疗的房间」）：
 * 一类一个勾选框，写空着几间；没动过时按项目自动勾（头疗项目勾头疗房），勾了就只排进勾的那几类，都不勾不限房型。
 * 选房弹窗与「项目安排」底部共用
 */
export function AutoRoomTypes({ box, testId, className }: { box: AutoTypesBox; testId: string; className?: string }) {
  if (box.choices.length === 0) return null;
  const hint = box.checked.size === 0 ? '都没勾：不限房型' : box.byItem ? '按项目勾的，可以改' : '只排进勾的房型';
  return (
    <div role="group" aria-label="自动排房排进哪类房" className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5', className)} data-testid={testId}>
      <span className="shrink-0 text-[12px] font-semibold text-ink-3">排进</span>
      {box.choices.map((c) => {
        const on = box.checked.has(c.key);
        return (
          <label
            key={c.key}
            title={`空着能排 ${c.free} 间 · 共 ${c.total} 间`}
            className={cn(
              'tap relative inline-flex h-8 shrink-0 cursor-pointer touch-manipulation items-center gap-1.5 rounded-full border px-2.5 text-[13px] font-semibold transition-colors select-none',
              on ? 'border-pine bg-pine-soft text-pine' : 'border-line bg-card text-ink-2 hover:border-pine',
            )}
            data-testid={`${testId}-${c.key}`}
          >
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-pine)]"
              checked={on}
              onChange={(e) => box.onChange([...box.checked].filter((k) => k !== c.key).concat(e.target.checked ? [c.key] : []))}
            />
            {c.name}
            <span className={cn('num text-[12px] font-normal', c.free > 0 ? 'text-ink-3' : 'text-clay')}>空 {c.free}</span>
          </label>
        );
      })}
      <span className="text-[12px] text-ink-3" data-testid={`${testId}-hint`}>
        {hint}
      </span>
      {!box.byItem && (
        <Button size="sm" variant="quiet" onClick={box.onReset} data-testid={`${testId}-reset`}>
          按项目重勾
        </Button>
      )}
    </div>
  );
}

export function RoomPickerDialog({
  open,
  title,
  who,
  picks,
  categories,
  value,
  auto,
  autoTypes,
  onPick,
  onClose,
}: {
  open: boolean;
  title: string;
  /** 二次确认里写的「把谁安排进这间」：第几位、手牌几号 */
  who: string;
  picks: RoomPick[];
  categories: readonly { key: string; name: string }[];
  value: string | null;
  /** 自动排房（店主 2026-12-12）：不给就不显示那个按钮 */
  auto?: RoomAuto | null;
  /** 自动排房前面的房型勾选（店主 2026-12-12）：不给就不显示 */
  autoTypes?: AutoTypesBox | null;
  /** 选好了：同房加人（pick.join）的是再确认过的；byAuto：点的是「自动排房」（或不敲字回车） */
  onPick: (pick: RoomPick, byAuto: boolean) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [f, setF] = useState<RoomFilter>(NO_ROOM_FILTER);
  const [miss, setMiss] = useState<string | null>(null);
  /** 点了有人在用的多人间：先问一次要不要同房加人 */
  const [asking, setAsking] = useState<RoomPick | null>(null);
  // 选房弹窗关了（选好了、返回、外面关的）：没确认的那一问不留到下一次
  useEffect(() => {
    if (!open) setAsking(null);
  }, [open]);
  const facets = useMemo(() => roomFacets(picks, categories), [picks, categories]);
  const shown = filterRoomPicks(picks, q, f);
  const finish = (p: RoomPick, byAuto = false) => {
    setQ('');
    setMiss(null);
    setAsking(null);
    onPick(p, byAuto);
  };
  const autoPick = auto?.pick ?? null;
  const choose = (p: RoomPick) => {
    if (!p.ok) return;
    if (p.join) return setAsking(p);
    finish(p);
  };
  return (
    <>
      <Dialog
        open={open}
        onClose={onClose}
        title={title}
        description={`${auto ? (autoTypes ? '勾上房型（没动过按项目勾），点「自动排房」在勾的房型里按人数挑最合适的空房；' : '点「自动排房」按人数挑最合适的空房，') : ''}敲房号回车直接选，或按房型、区域点；灰的用不了，写着原因；有人在用的多人间没满的能接着安排，点了再确认一次`}
        width="max-w-3xl"
        footer={<Button onClick={onClose}>返回</Button>}
      >
        <div data-testid="arrange-room-picker">
          {auto && (
            <div className="mb-3 space-y-2 rounded-lg bg-paper-2 px-3 py-2">
              {autoTypes && <AutoRoomTypes box={autoTypes} testId="arrange-room-auto-types" />}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<WandSparkles className="size-4" aria-hidden />}
                  disabled={!autoPick}
                  onClick={() => autoPick && finish(autoPick, true)}
                  data-testid="arrange-room-auto"
                >
                  自动排房
                </Button>
                <span className={cn('min-w-0 flex-1 text-[12.5px]', autoPick ? 'text-ink-2' : 'font-medium text-clay')} data-testid="arrange-room-auto-text">
                  {autoPick ? (
                    <>
                      推荐 <span className="num font-semibold text-ink">{roomName(autoPick.room)}</span> · {auto.reason}
                    </>
                  ) : (
                    auto.reason
                  )}
                </span>
              </div>
            </div>
          )}
          <Input
            autoFocus
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setMiss(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || composing(e)) return;
              e.preventDefault();
              // 不敲字直接回车 = 自动排房（推荐的那间在眼前这一类里时）
              if (!q.trim() && autoPick && filterRoomPicks(picks, q, f).some((p) => p.room.key === autoPick.room.key)) return finish(autoPick, true);
              const r = roomByText(picks, q, f);
              if (r.pick) choose(r.pick);
              else setMiss(r.why);
            }}
            placeholder={auto ? '敲房号或房间名回车选；不敲字回车 = 自动排房' : '敲房号或房间名，回车选'}
            aria-label="搜房间"
            enterKeyHint="done"
            className="mb-2"
            data-testid="arrange-room-search"
          />
          {miss && (
            <p className="mb-2 text-[13px] font-medium text-clay" role="alert" data-testid="arrange-room-miss">
              {miss}
            </p>
          )}
          {!q.trim() && (
            <div className="mb-3 space-y-1.5">
              <FacetRow
                label="房型"
                all={f.type === null}
                onAll={() => setF({ ...f, type: null })}
                items={facets.types}
                on={(k) => f.type === k}
                onPick={(k) => setF({ ...f, type: k })}
                testId="arrange-room-types"
              />
              {facets.floors.length > 0 && (
                <FacetRow
                  label="区域"
                  all={f.floor === null}
                  onAll={() => setF({ ...f, floor: null })}
                  items={facets.floors}
                  on={(k) => f.floor === k}
                  onPick={(k) => setF({ ...f, floor: k })}
                  testId="arrange-room-floors"
                />
              )}
            </div>
          )}
          {shown.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">没有对得上的房间</p>
          ) : (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {shown.map((p) => (
                <li key={p.room.key}>
                  <button
                    type="button"
                    disabled={!p.ok}
                    aria-pressed={value === p.room.key}
                    onClick={() => choose(p)}
                    title={p.why ?? undefined}
                    className={cn(
                      'tap relative flex h-full w-full flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,box-shadow] duration-150',
                      p.ok ? 'border-line bg-card hover:border-pine hover:shadow-sm' : 'cursor-not-allowed border-dashed border-line bg-paper-2 text-ink-3',
                      value === p.room.key && 'border-pine bg-pine-soft ring-2 ring-pine/30',
                    )}
                    data-testid={`arrange-room-option-${p.room.code}`}
                  >
                    <span className="flex w-full items-baseline gap-2">
                      <span className={cn('num text-[15px] font-semibold', p.ok ? 'text-ink' : 'text-ink-3')}>{roomName(p.room)}</span>
                      {autoPick?.room.key === p.room.key && (
                        <span className="ml-auto shrink-0 rounded-full bg-pine-soft px-1.5 text-[12px] font-semibold text-pine" data-testid={`arrange-room-best-${p.room.code}`}>
                          推荐
                        </span>
                      )}
                    </span>
                    <span className="text-[12px] text-ink-3">
                      {p.room.businessType}
                      {capacityText(p.room) ? ` · ${capacityText(p.room)}` : ''}
                      {p.mates > 0 && !p.join ? ` · 这一批已排 ${p.mates} 位` : ''}
                    </span>
                    {p.join && (
                      <span className="flex items-start gap-1 text-[12px] font-medium text-yuzu-deep" data-testid={`arrange-room-join-${p.room.code}`}>
                        <Users className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                        <span>同房加人 · {joinText(p)}</span>
                      </span>
                    )}
                    {p.why && (
                      <span className="text-[12px] font-medium text-clay" data-testid={`arrange-room-why-${p.room.code}`}>
                        {p.why}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Dialog>
      <Dialog
        open={open && asking !== null}
        onClose={() => setAsking(null)}
        title={asking ? `同房加人 · ${roomName(asking.room)}` : '同房加人'}
        description="这间房有人在用，确认以后按同房加人安排（多人间还没满）"
        footer={
          <>
            <Button onClick={() => setAsking(null)} data-testid="arrange-room-join-back">
              返回换一间
            </Button>
            <Button variant="primary" onClick={() => asking && finish(asking)} data-autofocus data-testid="arrange-room-join-confirm">
              确认同房加人
            </Button>
          </>
        }
      >
        {asking && (
          <p className="text-[14px] text-ink" data-testid="arrange-room-join-ask">
            {roomName(asking.room)}（{capacityText(asking.room) ?? asking.room.businessType}）{joinText(asking)}。确认把{who}安排进这间、和房里的客人同房？
          </p>
        )}
      </Dialog>
    </>
  );
}

function FacetRow({
  label,
  all,
  onAll,
  items,
  on,
  onPick,
  testId,
}: {
  label: string;
  all: boolean;
  onAll: () => void;
  items: { key: string; name: string; ok: number; total: number }[];
  on: (key: string) => boolean;
  onPick: (key: string) => void;
  testId: string;
}) {
  return (
    <div className="scroll-thin -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-1" role="group" aria-label={label} data-testid={testId}>
      <span className="w-9 shrink-0 text-[12px] font-semibold text-ink-3">{label}</span>
      <button type="button" aria-pressed={all} onClick={onAll} className={chip(all)}>
        全部
      </button>
      {items.map((x) => (
        <button key={x.key} type="button" aria-pressed={on(x.key)} onClick={() => onPick(x.key)} className={chip(on(x.key))} title={`能选 ${x.ok} 间 · 共 ${x.total} 间`}>
          {x.name}
          <span aria-hidden className={cn('num ml-1 text-[12px] font-normal', on(x.key) ? 'text-paper/80' : 'text-ink-3')}>
            {x.ok}/{x.total}
          </span>
        </button>
      ))}
    </div>
  );
}

/** 选项目弹窗：value 是这一位已选的项目与档（回显、可移除）；roomWhy 给出项目在已选的房间里做不了的原因（置灰） */
export function ItemPickerDialog({
  open,
  title,
  items,
  rules,
  value,
  roomWhy,
  onPick,
  onClear,
  onClose,
}: {
  open: boolean;
  title: string;
  items: readonly ServiceItem[];
  rules: TechnicianRules | undefined;
  value: { item: ServiceItem; tier: PriceTier | null } | null;
  roomWhy: (item: ServiceItem) => string | null;
  onPick: (item: ServiceItem, tier: PriceTier | null) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [miss, setMiss] = useState<string | null>(null);
  const tabs = useMemo(() => itemCategoryTabs(items), [items]);
  const cat = category === ALL_CATEGORIES || !tabs.some((t) => t.key === category) ? null : category;
  const groups = itemGroups(items, q, cat);
  const choose = (item: ServiceItem, tier: PriceTier | null) => {
    if (roomWhy(item)) return;
    setQ('');
    setMiss(null);
    onPick(item, tier);
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      description="敲项目名称或编号回车直接选，或按分类点；双价项目点哪一档按哪一档计费"
      width="max-w-3xl"
      footer={<Button onClick={onClose}>返回</Button>}
    >
      <div data-testid="arrange-item-picker">
        {value && (
          <div className="mb-3 flex items-center gap-2 rounded-lg border border-pine/40 bg-pine-soft px-3 py-2 text-[13px]" data-testid="arrange-item-current">
            <span className="min-w-0 flex-1">
              已选：<span className="font-semibold text-ink">{value.item.name}</span>
              <span className="ml-1.5 text-ink-3">{pickedText(value.item, value.tier, rules)}</span>
            </span>
            <Button size="sm" variant="quiet" icon={<X className="size-3.5" aria-hidden />} onClick={onClear} data-testid="arrange-item-clear">
              移除
            </Button>
          </div>
        )}
        <Input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setMiss(null);
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || composing(e)) return;
            e.preventDefault();
            const hit = itemByText(items, q, cat);
            if (!hit) return setMiss(q.trim() ? `没有对得上「${q.trim()}」的项目` : '这一类没有项目');
            const why = roomWhy(hit);
            if (why) return setMiss(why);
            choose(hit, null);
          }}
          placeholder="敲项目名称或编号，回车选"
          aria-label="搜项目"
          enterKeyHint="done"
          className="mb-2"
          data-testid="arrange-item-search"
        />
        {miss && (
          <p className="mb-2 text-[13px] font-medium text-clay" role="alert" data-testid="arrange-item-miss">
            {miss}
          </p>
        )}
        {!q.trim() && <CategoryTabs tabs={tabs} value={cat ?? ALL_CATEGORIES} onChange={setCategory} total={items.length} testId="arrange-item-categories" />}
        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line-strong px-4 py-8 text-center text-[13px] text-ink-3">没有对得上的项目</p>
        ) : (
          <div className="space-y-3">
            {groups.map((g) => (
              <section key={g.key} aria-label={g.name}>
                <h3 className="mb-1.5 text-[12px] font-semibold text-ink-3">{g.name}</h3>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {g.items.map((i) => (
                    <ItemOption key={i.id} item={i} rules={rules} picked={value?.item.id === i.id ? value.tier : undefined} why={roomWhy(i)} onPick={choose} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}

/** 一个项目：要选档的（双价、不跟技师等级的分档）每档一个按钮；别的整块点一下就选 */
function ItemOption({
  item,
  rules,
  picked,
  why,
  onPick,
}: {
  item: ServiceItem;
  rules: TechnicianRules | undefined;
  /** 这一位选的就是它：选的档（null 是默认）；不是它为 undefined */
  picked: PriceTier | null | undefined;
  why: string | null;
  onPick: (item: ServiceItem, tier: PriceTier | null) => void;
}) {
  const on = picked !== undefined;
  const tiers = tierAsked(item, rules);
  const head = (
    <>
      <span className={cn('font-semibold', why ? 'text-ink-3' : 'text-ink')}>{item.name}</span>
      <span className="text-[12px] text-ink-3">
        {[item.catalogCode, item.durationMinutes ? `${item.durationMinutes} 分钟` : null].filter(Boolean).join(' · ')}
        {!tiers && ` · ${formatYuan(item.prices[0]?.price ?? item.price)}`}
        {tiers && rules?.tierByGrade && !isDual(item) ? ' · 按技师等级取价' : ''}
      </span>
      {why && <span className="text-[12px] font-medium text-clay">{why}</span>}
    </>
  );
  const box = cn(
    'flex h-full w-full flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color,box-shadow] duration-150',
    why ? 'cursor-not-allowed border-dashed border-line bg-paper-2' : 'border-line bg-card hover:border-pine hover:shadow-sm',
    on && 'border-pine bg-pine-soft ring-2 ring-pine/30',
  );
  if (!tiers) {
    return (
      <li>
        <button type="button" disabled={!!why} aria-pressed={on} onClick={() => onPick(item, null)} className={cn('tap relative', box)} data-testid={`arrange-item-option-${item.id}`}>
          {head}
        </button>
      </li>
    );
  }
  const prices = isDual(item) ? [...item.prices].sort((a, b) => Number(b.tier === 'professional') - Number(a.tier === 'professional')) : item.prices;
  const sel = on ? (picked ?? (isDual(item) ? 'professional' : prices[0]!.tier)) : null;
  return (
    <li className={box} data-testid={`arrange-item-option-${item.id}`}>
      {head}
      <span className="mt-1 flex flex-wrap gap-1.5">
        {prices.map((p) => (
          <button
            key={p.tier}
            type="button"
            disabled={!!why}
            aria-pressed={sel === p.tier}
            onClick={() => onPick(item, p.tier)}
            className={cn(
              'tap relative h-8 rounded-md border px-2.5 text-[13px] font-semibold disabled:opacity-60',
              sel === p.tier ? 'border-pine bg-pine text-paper' : 'border-line bg-paper hover:border-pine',
            )}
            data-testid={`arrange-item-option-${item.id}-${p.tier}`}
          >
            {tierLabel(item, p.tier)} <span className="num">{formatYuan(p.price)}</span>
          </button>
        ))}
      </span>
    </li>
  );
}

/** 已选项目的写法：时长 · 档与价（没选档的双价写「专业价 · 点了技师按他的等级」） */
export function pickedText(item: ServiceItem, tier: PriceTier | null, rules: TechnicianRules | undefined): string {
  const mins = item.durationMinutes ? `${item.durationMinutes} 分钟` : null;
  if (!tierAsked(item, rules)) return [mins, rules?.tierByGrade && item.prices.length > 1 ? '按技师等级取价' : formatYuan(item.prices[0]?.price ?? item.price)].filter(Boolean).join(' · ');
  const t = tier ?? (isDual(item) ? 'professional' : item.prices[0]!.tier);
  const p = item.prices.find((x) => x.tier === t);
  return [mins, `${tierLabel(item, t)} ${p ? formatYuan(p.price) : ''}`.trim(), !tier && isDual(item) ? '点了技师按他的等级' : null].filter(Boolean).join(' · ');
}

/** 康美养生「开单」的这一单（roomDeskArrange 的 pick）：项目、房间两行点开的弹窗要的东西 */
export interface OrderPick {
  what: 'item' | 'room' | null;
  /** 弹窗标题里写的是哪位客人（手牌几号） */
  title: string;
  close: () => void;
  rooms: () => RoomPick[];
  categories: readonly { key: string; name: string }[];
  roomKey: string | null;
  /** 自动排房推荐的那一间（与 F8、回车自动排房同一个口径） */
  auto: () => RoomAuto;
  /** 自动排房前面的房型勾选（店主 2026-12-12） */
  types: () => AutoTypesBox;
  chooseRoom: (p: RoomPick, byAuto: boolean) => void;
  items: readonly ServiceItem[];
  rules: TechnicianRules | undefined;
  value: { item: ServiceItem; tier: PriceTier | null } | null;
  roomWhy: (item: ServiceItem) => string | null;
  chooseItem: (item: ServiceItem, tier: PriceTier | null) => void;
  clearItem: () => void;
}

/** 店主 2026-12-12：康美养生「开单」点选项目、房间（与「项目安排」同一套弹窗；敲字照旧） */
export function OrderPickDialogs({ pick }: { pick: OrderPick }) {
  return (
    <>
      <RoomPickerDialog
        open={pick.what === 'room'}
        title={`${pick.title} · 选房间`}
        who={pick.title}
        picks={pick.what === 'room' ? pick.rooms() : []}
        categories={pick.categories}
        value={pick.roomKey}
        auto={pick.what === 'room' ? pick.auto() : null}
        autoTypes={pick.what === 'room' ? pick.types() : null}
        onPick={pick.chooseRoom}
        onClose={pick.close}
      />
      <ItemPickerDialog
        open={pick.what === 'item'}
        title={`${pick.title} · 选项目`}
        items={pick.items}
        rules={pick.rules}
        value={pick.value}
        roomWhy={pick.roomWhy}
        onPick={pick.chooseItem}
        onClear={pick.clearItem}
        onClose={pick.close}
      />
    </>
  );
}
