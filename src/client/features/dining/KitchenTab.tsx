// 厨房出品屏（KDS）。沽清的旧版（LimitsTab）8.3.22 删了（QM9），新版是 frontline/SoldoutDeskPage。
// 出品屏：待做 → 制作中 → 已出餐（待上菜）三列，按下单先后；下单超过规定分钟还没出餐标红，催过的标出次数。
// 每个操作都带上页面看到的状态，连点两下或别人刚改过时服务端拒绝（DISH_CHANGED），不会多走一步。
// 只有点单权限的服务员只能「上菜」与撤回上菜；开始做、出餐、沽清要厨房的岗位。
// 8.1.15（块 B3）：出品单上写整单备注、送到哪间房。
// 8.1.17（BW7）：套餐里在别的档口做的一样单独出一张子项单（KitchenParts.tsx），与普通的菜同一列、按下单先后。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BellRing, ChefHat, CircleCheckBig, Flame, Undo2 } from 'lucide-react';
import { KITCHEN_STATUS_LABELS, kitchenElapsed, type KitchenBoard, type KitchenItem, type KitchenPartItem } from '@shared/dining';
import { partsText } from '@shared/dishes';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { kitchenKey, tablesKey, useKitchenBoard, useServerNow } from './queries';
import { kitchenCards, PartTicket, PartTicketsLine } from './KitchenParts';
import { DishFlagBadges } from './DishFlags';
import { PrintButton } from '../print/PrintButton';

type Action = 'start' | 'done' | 'serve' | 'undo';

/** 这台屏看哪个档口（只记在这台设备上：热菜屏、水吧屏各看各的） */
const STATION_PREF = 'yuzu.kitchen.station';
const readStation = (): number | 'all' => {
  try {
    const v = Number(localStorage.getItem(STATION_PREF));
    return Number.isInteger(v) && v > 0 ? v : 'all';
  } catch {
    return 'all';
  }
};
const writeStation = (v: number | 'all') => {
  try {
    if (v === 'all') localStorage.removeItem(STATION_PREF);
    else localStorage.setItem(STATION_PREF, String(v));
  } catch {
    // 存不了只是不记住
  }
};

export function KitchenTab() {
  const can = useCan();
  const qc = useQueryClient();
  const toast = useToast();
  const board = useKitchenBoard(5_000);
  const d = board.data;
  const now = useServerNow(d?.serverTime);
  const [pref, setPref] = useState(readStation);
  const [showRecent, setShowRecent] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const kitchen = can('dining.kitchen');

  if (board.error && !d) return <Notice tone="error" title={errorMessage(board.error)} className="m-6" />;
  if (!d) return <Skeleton className="m-6 h-64" />;

  const stations = d.stations.filter((s) => s.active);
  const station = pref !== 'all' && stations.some((s) => s.id === pref) ? pref : 'all';
  const items = d.items.filter((k) => station === 'all' || k.stationId === station);
  const queued = items.filter((k) => k.status === 'queued');
  const cooking = items.filter((k) => k.status === 'cooking');
  const done = items.filter((k) => k.status === 'done');
  const recent = items.filter((k) => k.status === 'served' || k.status === 'cancelled');
  // 子项单（8.1.17）：在这个档口做的
  const parts = (d.parts ?? []).filter((p) => station === 'all' || p.stationId === station);
  const partsIn = (status: KitchenPartItem['status']) => parts.filter((p) => p.status === status);

  const act = async (k: KitchenItem, action: Action) => {
    setBusy(`${action}-${k.id}`);
    try {
      qc.setQueryData(kitchenKey, await api.post<KitchenBoard>(`/api/kitchen/items/${k.id}/${action}`, { from: k.status, servedQty: k.servedQty ?? 0 }));
      void qc.invalidateQueries({ queryKey: ['dining', 'guest'] });
      void qc.invalidateQueries({ queryKey: tablesKey });
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
      void qc.invalidateQueries({ queryKey: kitchenKey });
    } finally {
      setBusy(null);
    }
  };
  const partAct = async (p: KitchenPartItem, action: 'start' | 'done' | 'undo') => {
    setBusy(`part-${action}-${p.id}`);
    try {
      qc.setQueryData(kitchenKey, await api.post<KitchenBoard>(`/api/kitchen/parts/${p.id}/${action}`, { from: p.status }));
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
      void qc.invalidateQueries({ queryKey: kitchenKey });
    } finally {
      setBusy(null);
    }
  };
  const partBtn = (p: KitchenPartItem, action: 'start' | 'done' | 'undo', label: string, variant: 'primary' | 'secondary' | 'ghost', icon?: React.ReactNode) => (
    <Button
      size="sm"
      variant={variant}
      icon={icon}
      // 8.2.30 等叫：套餐那一张在等叫时子项也不能开始做、出餐（服务端同样拒绝）
      disabled={(busy !== null && busy !== `part-${action}-${p.id}`) || (p.hold && (action === 'start' || action === 'done'))}
      loading={busy === `part-${action}-${p.id}`}
      onClick={() => void partAct(p, action)}
      data-testid={`kds-part-${action}-${p.id}`}
    >
      {label}
    </Button>
  );
  const btn = (k: KitchenItem, action: Action, label: string, variant: 'primary' | 'secondary' | 'ghost', icon?: React.ReactNode) => (
    <Button
      size="sm"
      variant={variant}
      icon={icon}
      // 8.2.30 等叫：服务员点「起菜」以前不能开始做、出餐
      disabled={(busy !== null && busy !== `${action}-${k.id}`) || (!!k.hold && (action === 'start' || action === 'done'))}
      loading={busy === `${action}-${k.id}`}
      onClick={() => void act(k, action)}
      data-testid={`kds-${action}-${k.id}`}
    >
      {label}
    </Button>
  );

  const columns: {
    key: string;
    title: string;
    icon: React.ReactNode;
    list: KitchenItem[];
    parts: KitchenPartItem[];
    actions: (k: KitchenItem) => React.ReactNode;
    partActions: (p: KitchenPartItem) => React.ReactNode;
  }[] = [
    {
      key: 'queued',
      title: '待做',
      icon: <ChefHat className="size-4 text-ink-3" />,
      list: queued,
      parts: partsIn('queued'),
      partActions: (p) =>
        kitchen && (
          <>
            {partBtn(p, 'start', '开始做', 'primary', <Flame className="size-3.5" />)}
            {partBtn(p, 'done', '出餐', 'secondary')}
          </>
        ),
      actions: (k) =>
        kitchen && (
          <>
            {btn(k, 'start', '开始做', 'primary', <Flame className="size-3.5" />)}
            {btn(k, 'done', '出餐', 'secondary')}
          </>
        ),
    },
    {
      key: 'cooking',
      title: '制作中',
      icon: <Flame className="size-4 text-yuzu-deep" />,
      list: cooking,
      parts: partsIn('cooking'),
      partActions: (p) =>
        kitchen && (
          <>
            {partBtn(p, 'done', '出餐', 'primary', <CircleCheckBig className="size-3.5" />)}
            {partBtn(p, 'undo', '撤回', 'ghost', <Undo2 className="size-3.5" />)}
          </>
        ),
      actions: (k) =>
        kitchen && (
          <>
            {btn(k, 'done', '出餐', 'primary', <CircleCheckBig className="size-3.5" />)}
            {btn(k, 'undo', '撤回', 'ghost', <Undo2 className="size-3.5" />)}
          </>
        ),
    },
  ];
  // 规则改成「出餐即算上菜」之前已出餐的菜仍在这一列，上完为止
  if (d.rules.trackServed || done.length > 0 || partsIn('done').length > 0) {
    columns.push({
      key: 'done',
      title: '待上菜',
      icon: <CircleCheckBig className="size-4 text-pine" />,
      list: done,
      // 子项单出了餐：等套餐那一张上菜（上菜在套餐那一张上点）
      parts: partsIn('done'),
      partActions: (p) => kitchen && partBtn(p, 'undo', '撤回', 'ghost', <Undo2 className="size-3.5" />),
      actions: (k) => (
        <>
          {btn(k, 'serve', '上菜', 'primary')}
          {kitchen && btn(k, 'undo', '撤回', 'ghost', <Undo2 className="size-3.5" />)}
        </>
      ),
    });
  }

  return (
    <div className="mx-auto max-w-[1440px] space-y-4 px-5 py-5 md:px-7" data-testid="kitchen">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {stations.length > 1 && (
          <div className="flex gap-1.5 overflow-x-auto" role="radiogroup" aria-label="档口">
            {[{ id: 'all' as const, name: '全部档口' }, ...stations].map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={station === s.id}
                onClick={() => {
                  setPref(s.id);
                  writeStation(s.id);
                }}
                className={cn(
                  'tap relative h-9 shrink-0 rounded-full px-4 text-[13.5px] font-semibold whitespace-nowrap',
                  station === s.id ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:text-ink',
                )}
                data-testid={`kds-station-${s.name}`}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        <p className="ml-auto text-[12.5px] text-ink-3" data-testid="kds-today">
          今日 {d.today.orders} 单 · {d.today.dishes} 份 · 已上 {d.today.served} · 退 {d.today.cancelled}
          {d.today.avgMinutes !== null && ` · 平均 ${d.today.avgMinutes} 分钟出餐`}
        </p>
      </div>
      {!kitchen && (
        <Notice tone="info" title="出餐后在「待上菜」里点「上菜」">
          开始做、出餐由厨房在出品屏上操作。
        </Notice>
      )}
      <div className={cn('grid grid-cols-1 gap-4', columns.length === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
        {columns.map((c) => (
          <section key={c.key} className="min-w-0 rounded-lg bg-paper-2/60 p-3" data-testid={`kds-col-${c.key}`}>
            <h2 className="mb-2 flex items-center gap-1.5 text-[14px] font-bold text-ink-2">
              {c.icon} {c.title} <span className="num text-ink-3">{c.list.length + c.parts.length}</span>
            </h2>
            {c.list.length + c.parts.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line-strong px-3 py-6 text-center text-[13px] text-ink-4">没有</p>
            ) : (
              <div className="space-y-2.5">
                {kitchenCards(c.list, c.parts).map((card) =>
                  card.kind === 'item' ? (
                    <Ticket key={`k${card.k.id}`} k={card.k} now={now} warnMinutes={d.rules.warnMinutes} showStation={station === 'all' && stations.length > 1}>
                      {c.actions(card.k)}
                    </Ticket>
                  ) : (
                    <PartTicket key={`p${card.p.id}`} p={card.p} now={now} warnMinutes={d.rules.warnMinutes} showStation={station === 'all' && stations.length > 1}>
                      {c.partActions(card.p)}
                    </PartTicket>
                  ),
                )}
              </div>
            )}
          </section>
        ))}
      </div>

      <Card className="p-4">
        <SectionTitle
          aside={
            <Button size="sm" variant="ghost" onClick={() => setShowRecent((v) => !v)} data-testid="kds-recent-toggle">
              {showRecent ? '收起' : `看最近 ${recent.length} 道`}
            </Button>
          }
        >
          今天上过的、退了的
        </SectionTitle>
        {showRecent &&
          (recent.length === 0 ? (
            <p className="mt-2 text-[12.5px] text-ink-3">还没有</p>
          ) : (
            <ul className="mt-2 divide-y divide-line/70" data-testid="kds-recent">
              {recent.map((k) => (
                <li key={k.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-[13px]">
                  <span className="num w-12 text-[12px] text-ink-3">{formatTime(k.servedAt ?? k.createdAt)}</span>
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {k.name} × {k.quantity}
                    <span className="num ml-2 font-bold text-ink-3">{whereOf(k)}</span>
                  </span>
                  <Badge tone={k.status === 'cancelled' ? 'clay' : 'lake'}>{KITCHEN_STATUS_LABELS[k.status]}</Badge>
                  {k.status === 'served' && d.rules.trackServed && btn(k, 'undo', '撤回上菜', 'ghost', <Undo2 className="size-3.5" />)}
                </li>
              ))}
            </ul>
          ))}
      </Card>
    </div>
  );
}

/** 菜送到哪里：手牌号，或「桌 A1」 */
const whereOf = (k: KitchenItem) => (k.tableName !== null ? `桌 ${k.tableName}` : (k.tagCode ?? ''));

function Ticket({ k, now, warnMinutes, showStation, children }: { k: KitchenItem; now: number; warnMinutes: number; showStation: boolean; children: React.ReactNode }) {
  const waited = kitchenElapsed(k.createdAt, now);
  const late = (k.status === 'queued' || k.status === 'cooking') && waited >= warnMinutes;
  const fresh = now - new Date(k.createdAt).getTime() < 60_000;
  return (
    <div
      className={cn('rounded-lg border bg-card p-3 shadow-card', late ? 'border-clay/70' : k.rushCount ? 'border-yuzu-deep/60' : 'border-line', fresh && 'ring-2 ring-yuzu/60')}
      data-testid={`kds-${k.id}`}
      data-dish={k.name}
    >
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 text-[17px] leading-snug font-bold">{k.name}</span>
        <span className="num text-[20px] font-bold">×{k.quantity}</span>
      </div>
      {/* 套餐（8.1.15 菜品管理）：下单当时含的几样，每份套餐的份数 */}
      {k.parts.length > 0 && (
        <p className="mt-1 rounded-md bg-lake-soft px-2 py-1 text-[13.5px] font-bold text-lake" data-testid={`kds-parts-${k.id}`}>
          {k.quantity > 1 ? '每份含 ' : '含 '}
          {partsText(k.parts)}
        </p>
      )}
      {/* 8.1.17（BW7）：在别的档口做的几样各做到哪了 */}
      <PartTicketsLine k={k} />
      {/* 这一行的备注：做法、手写的口味、加料的「配 某菜」（最多 40 字） */}
      {k.note && (
        <p className="mt-1 rounded-md bg-yuzu-tint px-2 py-1 text-[13.5px] font-bold text-yuzu-deep" data-testid={`kds-note-${k.id}`}>
          {k.note}
        </p>
      )}
      {/* 整单备注（8.1.15 块 B，最多 60 字）：这一单每道菜都带，另起一条、换一种底色，与套餐含的几样、这一行的备注分得开 */}
      {k.orderNote && (
        <p className="mt-1 rounded-md border border-dashed border-line-strong bg-paper-2 px-2 py-1 text-[13.5px] font-semibold text-ink-2" data-testid={`kds-order-note-${k.id}`}>
          整单：{k.orderNote}
        </p>
      )}
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-ink-3">
        {/* 手牌客人按男宾 / 女宾着色；桌台的菜显示桌号 */}
        <span className={cn('num text-[14px] font-bold', k.tableName !== null ? 'text-pine' : k.zone === 'female' ? 'text-clay' : 'text-lake')}>{whereOf(k)}</span>
        <span className="min-w-0 truncate">{k.guest}</span>
        {showStation && <span>· {k.stationName}</span>}
        <span className="num text-ink-4">· {k.orderNo}</span>
        {/* 小程序扫了桌上的码点的菜（v0.7.28）：送到这张桌 */}
        {k.deliverRoom ? (
          <span className="font-bold text-pine">· 送到房 {k.deliverRoom}</span>
        ) : (
          k.deliverTo && <span className="font-bold text-pine">· 送 {k.deliverTo.startsWith('客房') ? k.deliverTo : `${k.deliverTo} 桌`}</span>
        )}
        {k.postedByName === '小程序' && <span className="text-ink-4">· 小程序点单</span>}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className={cn('num text-[13px] font-bold', late ? 'text-clay' : 'text-ink-2')}>
          {k.status === 'done' && k.doneAt ? `出餐 ${kitchenElapsed(k.doneAt, now)} 分钟` : `已等 ${waited} 分钟`}
        </span>
        {k.rushCount > 0 && (
          <Badge tone="clay" icon={<BellRing className="size-3" />}>
            催 {k.rushCount} 次
          </Badge>
        )}
        {k.visitClosed && <Badge tone="ember">{k.tableName !== null ? '这桌已结账' : '客人已结账'}</Badge>}
        {/* 8.2.30：等叫、加急、打包、分次上了几份；水吧的饮品能打杯贴（一单一杯一张） */}
        <DishFlagBadges p={k} />
        {k.outlet === 'water' && (
          <PrintButton path={`/print/cup-labels/${encodeURIComponent(k.orderNo)}`} size="sm" testId={`kds-cup-labels-${k.id}`}>
            杯贴
          </PrintButton>
        )}
        <span className="flex flex-1 flex-wrap justify-end gap-1.5">{children}</span>
      </div>
    </div>
  );
}
