/**
 * 8.3.23 换到原地址之前补的：房内点单记录（输 dj，右栏）与逐行撤点单（输 cd，或点记录里那一行的「撤单」）。
 * 接口、规矩照柚子旧版房态的点单记录（room-center/RoomOrders.tsx）：GET /api/room-center/rooms/:key/orders，最近 100 单；
 * 客人还在店、有前台挂账或这个出品口退菜权限的能逐行撤（要原因），与前台作废明细同一个接口（POST /api/frontdesk/lines/:id/void）。
 * 超过小额退菜上限的请经理当场授权（AuthorizeDialog，这一页唯一自己弹的对话框）后带授权再提；这一行已经退掉的照退成了处理。
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import type { Permission } from '@shared/permissions';
import type { RoomCard as Room } from '@shared/room-center';
import { ROOM_DINING_HISTORY_DAYS, ROOM_ORDER_OUTLET_LABELS, type RoomOrderHistory, type RoomOrderLineView, type RoomOrderView } from '@shared/room-orders';
import { api, ApiError, UncertainError } from '../../lib/api';
import { cn, formatTime } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Kbd } from '../../components/ui';
import { dueText } from './orderDeskCart';
import { canVoidOrder, voidableLines } from './roomDeskMerge';
import { roomName, type RoomTalk } from './roomDeskModel';

/** 与旧版点单记录同一个缓存（看板刷新时一起作废） */
const historyKey = (roomKey: string) => ['room-center', 'orders', roomKey] as const;
const loadHistory = (roomKey: string) => api.get<RoomOrderHistory>(`/api/room-center/rooms/${roomKey}/orders`);

type OrderPick = { o: RoomOrderView; l: RoomOrderLineView };

/** 撤这一样，账上减多少：照实收说；赠的、免费的本来就没收钱（din5-2，试营业前排查 2026-12-31） */
export const offBill = (l: Pick<RoomOrderLineView, 'due'>, tag: string): string => (l.due > 0 ? `${formatYuan(l.due)} 从手牌 ${tag} 的账上减掉` : `这一样没收钱，手牌 ${tag} 的账不变`);

export interface OrderVoidCtx extends RoomTalk {
  can: (p: Permission) => boolean;
  refresh: () => void;
}

/** 撤点单：先问哪一样（没指定时）、再问原因；要授权的弹柚子的当场授权。dialog 放在页面里 */
export function useOrderVoid(c: OrderVoidCtx) {
  const qc = useQueryClient();
  const [grantAsk, setGrantAsk] = useState<{ x: OrderPick; reason: string; answer: (grantId: string | null) => void } | null>(null);
  const askGrant = (x: OrderPick, reason: string) => new Promise<string | null>((answer) => setGrantAsk({ x, reason, answer }));
  const settle = (grantId: string | null) => {
    grantAsk?.answer(grantId);
    setGrantAsk(null);
  };

  const choose = async (r: Room): Promise<OrderPick | null> => {
    let h: RoomOrderHistory;
    try {
      h = await qc.fetchQuery({ queryKey: historyKey(r.key), queryFn: () => loadHistory(r.key), staleTime: 0 });
    } catch (e) {
      c.fail('点单记录没取到', e);
      return null;
    }
    const list = voidableLines(h, c.can);
    if (!list.length) {
      const paid = h.orders.some((o) => !o.visitOpen && o.lines.some((l) => l.status === 'posted'));
      const dishes = h.dining.some((o) => o.visitOpen && o.lines.some((l) => l.status === 'posted'));
      c.no(
        `${roomName(r)}没有能撤的点单`,
        dishes ? '餐饮的菜是在点单页下的，要退请到「点单」页退' : paid ? '客人已结账，要退请到前台反结账' : '只有客人还在店、还没退的能撤；要「前台挂账」或这个出品口的退菜权限',
      );
      return null;
    }
    if (list.length === 1) return list[0]!;
    const v = await c.kit.askFor({
      title: `撤点单 · ${roomName(r)}`,
      prompt: list.length > 9 ? `撤哪一样？只列最近 9 样，别的在点单记录（输 dj）里点那一行的「撤单」` : '撤哪一样？',
      options: list.slice(0, 9).map((x, k) => ({
        label: `手牌 ${x.o.tagCode} · ${x.l.name} × ${x.l.quantity}`,
        sub: `${dueText(x.l.due)} · ${ROOM_ORDER_OUTLET_LABELS[x.o.outlet]} ${formatTime(x.o.createdAt)}${x.l.note ? ` · ${x.l.note}` : ''}`,
        value: String(k),
      })),
    });
    return v === null ? null : (list[Number(v)] ?? null);
  };

  const voidLine = async (r: Room, only?: OrderPick) => {
    const x = only ?? (await choose(r));
    if (!x) return;
    const { o, l } = x;
    const reason = await c.kit.askFor({
      title: `撤点单 · ${l.name} × ${l.quantity}`,
      prompt: `${offBill(l, o.tagCode)}，出品单改为已退。写原因（至少 2 个字）`,
      placeholder: '撤单原因',
      tooShort: '撤单原因至少写 2 个字',
    });
    if (reason === null) return;
    const why = reason.trim().slice(0, 200);
    if (why.length < 2) return c.no('写一下原因，至少 2 个字');
    const post = (grantId?: string) => api.post(`/api/frontdesk/lines/${l.lineId}/void`, { reason: why, ...(grantId ? { grantId } : {}) });
    const after = () => {
      void qc.invalidateQueries({ queryKey: historyKey(r.key) });
      c.refresh();
    };
    try {
      try {
        await post();
      } catch (e) {
        if (!(e instanceof ApiError && e.code === 'VOID_NEEDS_GRANT')) throw e;
        const grantId = await askGrant(x, why);
        if (!grantId) return c.no('没有授权，这一样没撤', e.message);
        await post(grantId);
      }
    } catch (e) {
      // 上一次的回复丢了或别的终端刚退：一条明细只能作废一次，照退成了处理（照柚子）
      if (!(e instanceof ApiError && e.code === 'ALREADY_VOIDED')) {
        after();
        if (e instanceof UncertainError) return c.no(`${e.message}，这次撤单可能已经生效`, '再撤一次同一样核对：已经退掉的直接完成，不会重复冲减');
        return c.fail(`「${l.name}」没撤成`, e);
      }
    }
    after();
    c.say(`已撤单：${l.name} × ${l.quantity}`, `${offBill(l, o.tagCode)}，出品单改为已退`, r.key);
  };

  const g = grantAsk;
  const dialog = (
    <AuthorizeDialog<LineVoidGrantRequest>
      open={!!g}
      request={{ purpose: 'line_void', scope: { lineId: g?.x.l.lineId ?? 0, amount: g?.x.l.amount ?? 0, name: g?.x.l.name ?? '', reason: g?.reason ?? '' } }}
      lines={g ? [`${g.x.l.name} × ${g.x.l.quantity}`, `金额 ${formatYuan(g.x.l.amount)}${g.x.l.due < g.x.l.amount ? `（实收 ${dueText(g.x.l.due)}）` : ''}`, `原因：${g.reason}`] : []}
      onClose={() => settle(null)}
      onGranted={(granted) => settle(granted.grantId)}
    />
  );
  return { voidLine, dialog };
}

/** 一样菜：名称、份数、口味备注与金额；退掉的划掉 */
const DishText = ({ l }: { l: RoomOrderLineView }) => (
  <>
    <span className={cn('min-w-0 flex-1', l.status === 'voided' && 'text-ink-4 line-through')}>
      {l.name} × {l.quantity}
      {l.note && <span className="ml-1 text-ink-3">（{l.note}）</span>}
    </span>
    {/* 赠的那一杯写 ¥0，和账单一样（din5-2，试营业前排查 2026-12-31）；退掉的写原来的价 */}
    <Money cents={l.status === 'voided' ? l.amount : l.due} className={cn(l.status === 'voided' && 'text-ink-4')} />
  </>
);

/** 退掉的那一行：谁退的、为什么 */
const VoidNote = ({ l }: { l: RoomOrderLineView }) =>
  l.status === 'voided' ? (
    <span className="block text-[12px] text-clay">
      已退：{l.voidReason}（{l.voidedByName ?? '—'}
      {l.voidedAt ? ` · ${formatTime(l.voidedAt)}` : ''}）
    </span>
  ) : null;

/** 点单记录（输 dj）：这间房最近的点单，逐行写有没有退、谁退的；能撤的那一行有「撤单」。点单页送到这间房的（餐饮）列在后面，只看 */
export function RoomOrdersBox({ room, can, onVoid, onClose }: { room: Room; can: (p: Permission) => boolean; onVoid: (x: OrderPick) => void; onClose: () => void }) {
  const q = useQuery({ queryKey: historyKey(room.key), queryFn: () => loadHistory(room.key) });
  return (
    <div className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="room-orders-box">
      <div className="flex items-baseline gap-2">
        <h2 className="min-w-0 flex-1 truncate text-[13px] font-bold">点单记录 · {roomName(room)}</h2>
        <button type="button" onClick={onClose} className="tap relative text-[12.5px] font-semibold text-ink-3 hover:text-ink">
          收起 <Kbd>dj</Kbd>
        </button>
      </div>
      {q.isPending ? (
        <p className="mt-1 text-[12.5px] text-ink-3">正在取……</p>
      ) : q.isError && !q.data ? (
        <LoadFailed title="点单记录没取到" onRetry={() => void q.refetch()} retrying={q.isFetching} className="mt-1" />
      ) : (
        <>
          <p className="text-[12px] text-ink-3">
            房里现在的客人点了 {q.data.current.count} 单、{formatYuan(q.data.current.amount)}（退掉的不算）
          </p>
          <ul className="mt-1 grid max-h-[360px] gap-2 overflow-y-auto text-[12.5px] text-ink-2">
            {q.data.orders.map((o) => (
              <li key={o.id} className="rounded-md bg-paper-2 px-2 py-1.5" data-testid="room-orders-row">
                <p className="flex flex-wrap gap-x-2">
                  <span className="font-semibold text-ink">
                    {ROOM_ORDER_OUTLET_LABELS[o.outlet]} · 手牌 {o.tagCode}
                  </span>
                  <span className="num text-ink-3">{formatTime(o.createdAt)}</span>
                  <span className="text-ink-3">{o.staffName}</span>
                  <Money cents={o.due} className="ml-auto font-semibold" />
                </p>
                {o.note && <p>整单备注：{o.note}</p>}
                <ul className="mt-0.5 grid gap-0.5">
                  {o.lines.map((l) => (
                    <li key={l.lineId} data-testid="room-orders-line" data-status={l.status}>
                      <span className="flex items-center gap-2">
                        <DishText l={l} />
                        {l.status === 'posted' && o.visitOpen && canVoidOrder(o, can) && (
                          <button
                            type="button"
                            onClick={() => onVoid({ o, l })}
                            className="tap relative h-7 rounded-full border border-line bg-card px-2.5 font-semibold text-ink-2 hover:border-line-strong"
                            data-testid={`room-orders-void-${l.lineId}`}
                          >
                            撤单
                          </button>
                        )}
                      </span>
                      <VoidNote l={l} />
                    </li>
                  ))}
                </ul>
                {!o.visitOpen && o.lines.some((l) => l.status === 'posted') && <p className="text-[12px] text-ink-3">客人已结账，要退请到前台反结账</p>}
              </li>
            ))}
            {!q.data.orders.length && !q.data.dining.length && <li className="text-ink-3">这间房还没点过单</li>}
            {q.data.truncated && <li className="text-[12px] text-ink-3">只列最近 {q.data.limit} 单</li>}
            {/* 从房间点餐饮走的是点单页（RF98）：送到这间房的照出品单列在后面，只看不改（试营业前排查，2026-12-31） */}
            {q.data.dining.length > 0 && <li className="text-[12px] text-ink-3">点单页下的、送到这间房的（最近 {ROOM_DINING_HISTORY_DAYS} 天；要退到「点单」页）</li>}
            {q.data.dining.map((o) => (
              <li key={o.orderNo} className="rounded-md bg-paper-2 px-2 py-1.5" data-testid="room-orders-dining">
                <p className="flex flex-wrap gap-x-2">
                  <span className="font-semibold text-ink">点单页 · 手牌 {o.tagCode}</span>
                  <span className="num text-ink-3">{formatTime(o.createdAt)}</span>
                  <span className="text-ink-3">{o.staffName}</span>
                  <Money cents={o.total} className="ml-auto font-semibold" />
                </p>
                <ul className="mt-0.5 grid gap-0.5">
                  {o.lines.map((l) => (
                    <li key={l.lineId} data-status={l.status}>
                      <span className="flex items-center gap-2">
                        <DishText l={l} />
                      </span>
                      <VoidNote l={l} />
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
