// 后厨出品新版（KitchenDeskPage）右边一栏的几块：刚刚、选中这一道 / 这个档口 / 这道菜 / 这一格、卡住了、刚退的、
// 出品设置的操作记录、送出以后要不要划菜。只画；动作按钮由页面给（宽屏在这里，窄屏在选中那一行下面）。
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { kitchenElapsed, type KitchenBoard, type KitchenItem, type MenuDish } from '@shared/dining';
import { partsText } from '@shared/dishes';
import type { AuditRecord } from '@shared/types';
import { api, errorMessage } from '../../lib/api';
import { cn, formatDateTime, formatTime } from '../../lib/utils';
import { Badge, Kbd } from '../../components/ui';
import { itemLine, RowFlags, StatusBadge } from './kitchenDeskViews';
import {
  CANCELLED_KEEP_MINUTES,
  PASS_STUCK_MINUTES,
  rowClock,
  rowCreated,
  rowName,
  rowNote,
  rowOrderNote,
  rowQty,
  rowWhere,
  type DeskRow,
  type PassCell,
  type StationSummary,
  type Stuck,
} from './kitchenDeskModel';

export type Recent = { id: number; at: number; tone: 'ok' | 'err' | 'wait'; title: string; sub?: string };
/** 一个动作按钮：键、名字；soon = 暂未开放（照样能点，点了提示）；off = 这会儿不能点（灰着，写原因） */
export type Act = { key: string; name: string; run: () => void; soon?: boolean; off?: string | false; danger?: boolean };

const card = 'rounded-[14px] border border-line bg-card px-4 py-3';

export function ActButtons({ acts, where }: { acts: Act[]; where: string }) {
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={`kitchen-acts-${where}`}>
      {acts.map((a, i) => (
        <button
          key={a.key}
          type="button"
          onClick={a.run}
          title={a.soon ? '暂未开放' : a.off || undefined}
          aria-disabled={!!a.off}
          className={cn(
            'flex min-h-10 items-center gap-1.5 rounded-[10px] border px-3 text-[13.5px] font-bold',
            a.off
              ? 'border-line bg-paper-2 text-ink-4'
              : i === 0 && !a.soon
                ? 'border-pine bg-pine text-paper'
                : a.danger
                  ? 'border-clay/40 bg-clay-soft text-clay'
                  : 'border-line bg-paper-2 text-ink',
            a.soon && 'text-ink-3',
          )}
          data-testid={`kitchen-act-${where}-${a.key}`}
        >
          <Kbd>{a.key}</Kbd> {a.name}
          {a.soon && <span className="text-[12px] font-normal">（暂未开放）</span>}
        </button>
      ))}
    </div>
  );
}

/** 「刚刚」：最近几步做了什么（后厨出品、吧台共用；testId 分开，用例各认各的） */
export function RecentCard({ recent, empty, testId = 'kitchen-recent' }: { recent: Recent[]; empty: string; testId?: string }) {
  return (
    <div className={card} data-testid={testId}>
      <h2 className="mb-1 text-[13px] font-bold">刚刚</h2>
      {recent.length ? (
        <ul className="grid gap-1.5">
          {recent.map((r, i) => (
            <li key={r.id} className={cn('text-[13px]', i > 0 && 'border-t border-dashed border-line pt-1.5')}>
              <span className="num mr-1.5 text-[12px] text-ink-3">{formatTime(new Date(r.at).toISOString())}</span>
              <span className={cn('font-semibold', r.tone === 'err' ? 'text-clay' : r.tone === 'wait' ? 'text-yuzu-deep' : 'text-ink', i > 0 && 'font-normal')}>{r.title}</span>
              {r.sub && i === 0 && <span className="block text-[12.5px] text-ink-2">{r.sub}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-ink-3">{empty}</p>
      )}
    </div>
  );
}

const Dl = ({ children }: { children: ReactNode }) => <dl className="mt-2 grid grid-cols-[5.5em_1fr] gap-x-2 gap-y-1 text-[12.5px]">{children}</dl>;

export function RowDetail({ r, now, board, acts }: { r: DeskRow; now: number; board: KitchenBoard; acts: Act[] }) {
  const clock = rowClock(r, now, board.rules.warnMinutes);
  const k = r.kind === 'item' ? r.k : null;
  return (
    <div className={card} data-testid="kitchen-detail">
      <h2 className="text-[12.5px] font-bold text-ink-3">选中这一道</h2>
      <p className="mt-0.5 text-[18px] font-bold" data-testid="kitchen-detail-name">
        {rowName(r)} ×{rowQty(r)}
      </p>
      <p className="text-[12.5px] text-ink-3">
        {r.kind === 'item' ? r.k.stationName : r.p.stationName} · {clock.text} · 标准出品时长暂未开放
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1">
        <StatusBadge r={r} />
        <RowFlags r={r} />
      </div>
      <Dl>
        <dt className="text-ink-3">给谁</dt>
        <dd className="font-semibold">
          {rowWhere(r)}
          {k && <span className="font-normal text-ink-3"> · {k.guest}</span>}
        </dd>
        {rowNote(r) && (
          <>
            <dt className="text-ink-3">口味</dt>
            <dd className="font-bold text-yuzu-deep">{rowNote(r)}</dd>
          </>
        )}
        {rowOrderNote(r) && (
          <>
            <dt className="text-ink-3">整单备注</dt>
            <dd className="font-bold text-yuzu-deep">{rowOrderNote(r)}</dd>
          </>
        )}
        {k && k.parts.length > 0 && (
          <>
            <dt className="text-ink-3">套餐含</dt>
            <dd>{partsText(k.parts)}</dd>
          </>
        )}
        {k?.partTickets?.length ? (
          <>
            <dt className="text-ink-3">单独出的</dt>
            <dd>
              {k.partTickets
                .map((t) => `${t.name}（${t.stationName} · ${t.status === 'done' ? '已出餐' : t.status === 'cooking' ? '在做' : t.status === 'cancelled' ? '已退' : t.hold ? '等叫' : '待做'}）`)
                .join('、')}
            </dd>
          </>
        ) : null}
        <dt className="text-ink-3">下单</dt>
        <dd className="num">
          {formatTime(rowCreated(r))}（{kitchenElapsed(rowCreated(r), now)} 分钟前）{k && <span className="text-ink-3"> · {k.orderNo}</span>}
        </dd>
        <dt className="text-ink-3">做好送到</dt>
        <dd>传菜口（分传菜口暂未开放）</dd>
        <dt className="text-ink-3">合锅</dt>
        <dd className="text-ink-4">同一道菜合成一锅暂未开放，现在一道一道做</dd>
      </Dl>
      <div className="mt-2.5 hidden md:block">
        <ActButtons acts={acts} where="side" />
      </div>
    </div>
  );
}

export function StationDetail({ s, dishes, acts }: { s: StationSummary; dishes: MenuDish[]; acts: Act[] }) {
  const names = dishes.filter((d) => d.stationId === s.station.id).map((d) => d.name);
  return (
    <div className={card} data-testid="kitchen-detail">
      <h2 className="text-[12.5px] font-bold text-ink-3">选中这个档口</h2>
      <p className="mt-0.5 text-[18px] font-bold" data-testid="kitchen-detail-name">
        {s.station.name}
      </p>
      <p className="text-[12.5px] text-ink-3">
        待做 {s.queued} 道 · 在做 {s.cooking} 道{s.held ? ` · 等叫 ${s.held} 道` : ''}
        {s.late ? ` · ${s.late} 道超时` : ''}
      </p>
      <Dl>
        <dt className="text-ink-3">这个档口的</dt>
        <dd>{names.length ? names.slice(0, 12).join('、') + (names.length > 12 ? ` 等 ${names.length} 道` : '') : '还没有菜挂在这个档口'}</dd>
        <dt className="text-ink-3">标准出品</dt>
        <dd className="text-ink-4">暂未开放</dd>
        <dt className="text-ink-3">出到</dt>
        <dd className="text-ink-4">暂未开放（现在一个传菜口看全部）</dd>
      </Dl>
      <div className="mt-2.5">
        <ActButtons acts={acts} where="side" />
      </div>
    </div>
  );
}

export function DishDetail({ d, canCfg, acts }: { d: MenuDish; canCfg: boolean; acts: Act[] }) {
  return (
    <div className={card} data-testid="kitchen-detail">
      <h2 className="text-[12.5px] font-bold text-ink-3">选中这道菜</h2>
      <p className="mt-0.5 text-[18px] font-bold" data-testid="kitchen-detail-name">
        {d.name}
      </p>
      <Dl>
        <dt className="text-ink-3">出品档口</dt>
        <dd className="font-semibold">{d.stationName}</dd>
        <dt className="text-ink-3">一锅最多</dt>
        <dd className="text-ink-4">暂未开放</dd>
        <dt className="text-ink-3">在哪分</dt>
        <dd className="text-ink-4">暂未开放</dd>
        <dt className="text-ink-3">谁能改</dt>
        <dd>{canCfg ? '你是店长（「菜品管理」权限），直接改' : '店长直接改；别人要店长当场授权（暂未开放）'}</dd>
      </Dl>
      <div className="mt-2.5">
        <ActButtons acts={acts} where="side" />
      </div>
    </div>
  );
}

export function CellDetail({ c, now, acts }: { c: PassCell; now: number; acts: Act[] }) {
  const line = (k: KitchenItem) => `${k.name} ×${k.quantity}（${itemLine(k, now)}）`;
  return (
    <div className={card} data-testid="kitchen-detail">
      <h2 className="text-[12.5px] font-bold text-ink-3">选中这一格</h2>
      <p className="mt-0.5 text-[18px] font-bold" data-testid="kitchen-detail-name">
        {c.label}
      </p>
      <div className="mt-1 flex flex-wrap gap-1">
        <Badge tone={c.allReady ? 'pine' : c.ready.length ? 'yuzu' : 'neutral'}>{c.allReady ? '可以走' : c.ready.length ? '等齐' : '在做'}</Badge>
        {c.pressed && <Badge tone="clay">压单：做好超过 {PASS_STUCK_MINUTES} 分钟</Badge>}
      </div>
      <Dl>
        <dt className="text-ink-3">做好的</dt>
        <dd className={c.ready.length ? 'font-semibold' : 'text-ink-3'}>{c.ready.length ? c.ready.map(line).join('、') : '还没有'}</dd>
        <dt className="text-ink-3">还在做</dt>
        <dd className={c.waiting.length ? '' : 'text-ink-3'}>{c.waiting.length ? c.waiting.map(line).join('、') : '没有了'}</dd>
        {c.orderNote && (
          <>
            <dt className="text-ink-3">整单备注</dt>
            <dd className="font-bold text-yuzu-deep">{c.orderNote}</dd>
          </>
        )}
        <dt className="text-ink-3">结账</dt>
        <dd>
          {c.closed ? (
            <b className="text-ember-deep">{c.group === 'table' ? '这桌已结账' : '客人已结账'}：还没上的先问一下服务员</b>
          ) : (
            <span className="text-ink-3">没结（手牌带去收银台结账的提醒暂未开放）</span>
          )}
        </dd>
      </Dl>
      <div className="mt-2.5 hidden md:block">
        <ActButtons acts={acts} where="side" />
      </div>
    </div>
  );
}

/** 卡住了：总控列两样（压在传菜口、下单超时没做好）；传菜口（pass）只列压在传菜口的 */
export function StuckCard({ list, warnMinutes, pass = false, trackServed = true }: { list: Stuck[]; warnMinutes: number; pass?: boolean; trackServed?: boolean }) {
  return (
    <div className={card} data-testid="kitchen-stuck">
      <h2 className="text-[13px] font-bold">
        卡住了{pass && '（这个传菜口）'} <span className="num font-normal text-ink-3">{list.length}</span>
      </h2>
      <p className="text-[12px] text-ink-3">
        {pass
          ? trackServed
            ? `做好压在传菜口超过 ${PASS_STUCK_MINUTES} 分钟还没上的（服务员还没划菜）。送出 5 分钟没划菜暂未开放`
            : '后台开着「出餐即算上菜」：做好就算已上，不压单'
          : `做好压在传菜口超过 ${PASS_STUCK_MINUTES} 分钟、下单超过 ${warnMinutes} 分钟还没做好的。按档口标准时长算「排队过一半、在做过标准」暂未开放`}
      </p>
      <ul className="mt-1 grid gap-1 text-[12.5px]">
        {list.slice(0, 12).map((s) => (
          <li key={s.key}>
            <span className="font-semibold text-clay">{s.text}</span>
            <span className="block text-ink-3">{s.sub}</span>
          </li>
        ))}
        {!list.length && <li className="text-ink-3">现在没有卡住的</li>}
      </ul>
    </div>
  );
}

export function GoneCard({ list }: { list: { k: KitchenItem; at: number }[] }) {
  return (
    <div className={card} data-testid="kitchen-gone">
      <h2 className="text-[13px] font-bold">刚退的（别做了）</h2>
      <ul className="mt-1 grid gap-1 text-[12.5px]">
        {list.map(({ k, at }) => (
          <li key={k.id}>
            <span className="num mr-1.5 text-ink-3">{formatTime(new Date(at).toISOString())}</span>
            <span className="font-semibold text-clay line-through decoration-clay/60">
              {k.name} ×{k.quantity}
            </span>
            <span className="ml-1.5 text-ink-2">{k.tableName !== null ? `桌 ${k.tableName}` : k.deliverRoom ? `房 ${k.deliverRoom}` : (k.tagCode ?? '')}</span>
          </li>
        ))}
        {!list.length && <li className="text-ink-3">这个档口这会儿没有退的；还没做好就退了的菜在这里留 {CANCELLED_KEEP_MINUTES} 分钟</li>}
      </ul>
    </div>
  );
}

/** 出品设置的操作记录（总控、设置右栏）：改菜去哪个档口、改档口以后让它重新取 */
export const CFG_LOG_KEY = ['frontline', 'kitchen', 'cfg-log'] as const;
const CFG_LOG_ACTIONS = 'items_station_updated,kitchen_station_saved';

/**
 * 能看操作审计的（「查看操作审计」：店主、店长，恰好就是能改出品设置的人）用现成的 GET /api/audit 按两类动作列最近 20 条：
 * 时间、谁、改了什么（服务端写好的「菜名 → 档口」）。别人（厨师）读不了审计，列出来暂未开放；记下哪位店长授权也暂未开放
 */
export function CfgLogCard({ canRead }: { canRead: boolean }) {
  const q = useQuery({
    queryKey: CFG_LOG_KEY,
    queryFn: () => api.get<AuditRecord[]>(`/api/audit?actions=${CFG_LOG_ACTIONS}&limit=20`),
    enabled: canRead,
    staleTime: 30_000,
  });
  return (
    <div className={card} data-testid="kitchen-cfg-log">
      <h2 className="text-[13px] font-bold">出品设置的操作记录</h2>
      {!canRead ? (
        <p className="mt-1 text-[12.5px] text-ink-2">改菜去哪个档口记进柚子的操作记录（店长在后台「操作记录」能查）。在这里列给厨房看、记下哪位店长授权暂未开放</p>
      ) : q.isError ? (
        <p className="mt-1 text-[12.5px] text-clay">没取到（{errorMessage(q.error)}）；后台「操作记录」照样能查</p>
      ) : !q.data ? (
        <p className="mt-1 text-[12.5px] text-ink-3">正在取…</p>
      ) : q.data.length ? (
        <ul className="mt-1 grid gap-1 text-[12.5px]" data-testid="kitchen-cfg-log-list">
          {q.data.map((a, i) => (
            <li key={a.id} className={cn(i > 0 && 'border-t border-dashed border-line pt-1')}>
              <span className="num mr-1.5 text-ink-3">{formatDateTime(a.createdAt)}</span>
              <span className="font-semibold">{a.staffName ?? '系统'}</span>
              <span className="block text-ink-2">{typeof a.detail.summary === 'string' ? a.detail.summary : a.action === 'items_station_updated' ? '改了菜去哪个档口' : '改了出品档口'}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-[12.5px] text-ink-3">还没有改过出品设置</p>
      )}
      {canRead && <p className="mt-1.5 text-[12px] text-ink-3">最近 20 条（改菜去哪个档口、改档口）；记下哪位店长授权暂未开放</p>}
    </div>
  );
}

export function PassRuleCard({ trackServed }: { trackServed: boolean }) {
  return (
    <div className={card} data-testid="kitchen-pass-rule">
      <h2 className="text-[13px] font-bold">送出以后</h2>
      <p className="mt-1 text-[12.5px] text-ink-2">
        后台「出餐即算上菜」：<b className="text-ink">{trackServed ? '关' : '开'}</b>
        {trackServed ? '（默认）：做好的菜端到桌上以后，在这里选那一格按 F6 上菜（整道划掉），或服务员在上菜页点「已上」；有点单权限的就能上' : '：做好就算已上，不用划菜'}
      </p>
      <p className="mt-1 text-[12.5px] text-ink-3">传菜口「送出」「同区一趟送」「撤回上一趟」暂未开放；有点单权限的就能送（照需求方定的）。上错了到上菜页撤回</p>
    </div>
  );
}

export function HintCard({ text }: { text: string }) {
  return (
    <div className="rounded-[14px] border border-dashed border-line bg-card px-3.5 py-2.5 text-[12.5px] text-ink-2" data-testid="kitchen-hint">
      <span className="mb-0.5 block text-[12px] font-semibold text-ink-3">就地问一句 · 提示</span>
      {text}
    </div>
  );
}
