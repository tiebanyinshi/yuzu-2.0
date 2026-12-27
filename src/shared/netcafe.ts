// 网吧 N1（docs/NETCAFE.md §3）。机位只看门店系统给它的这一台；不把员工看板、整张使用单或价格表发到客人的电脑。
import { partyRoomFee } from './party-room-price';
import { blockUsageFee, usageEstimate, usageMinutes, type UsageDetail } from './usages';

export type NetcafeSeat = { serverTime: string } & (
  | { status: 'unbound' }
  | { status: 'locked' | 'maintenance'; spaceCode: string }
  | {
      status: 'active';
      /** 识别前后两次开台。下机仍需服务端核实绑定和正在使用的单，编号不作凭证。 */
      usageId: number;
      spaceCode: string;
      tagCode: string;
      openedAt: string;
      minutes: number;
      /** 折扣、畅玩券在收银台结账时决定。估不出来给 null，与明确不收费的 0 分分开。 */
      estimate: number | null;
      /** 只在确定下一次会按加钟价计费时提示。 */
      nextExtraAt: string | null;
    }
);

type SeatUsage = Pick<UsageDetail, 'id' | 'spaceId' | 'spaceCode' | 'status' | 'closedAt' | 'visitStatus' | 'tagCode' | 'openedAt' | 'price' | 'catalog' | 'pricing' | 'priced'>;

/** 门店服务端调用。台位来自已核实的绑定，不能用电脑报来的编号。使用单与价格表估价取同一时刻的读数。 */
export function netcafeSeatAt(seat: { spaceId: number; spaceCode: string; maintenance: boolean } | null, usage: SeatUsage | null, at: Date): NetcafeSeat {
  const serverTime = at.toISOString();
  if (!seat) return { status: 'unbound', serverTime };
  const { spaceCode } = seat;
  if (seat.maintenance) return { status: 'maintenance', spaceCode, serverTime };
  if (
    !usage ||
    !Number.isSafeInteger(usage.id) ||
    usage.id <= 0 ||
    usage.spaceId !== seat.spaceId ||
    usage.spaceCode !== spaceCode ||
    usage.status !== 'open' ||
    usage.closedAt !== null ||
    usage.visitStatus !== 'open'
  ) {
    return { status: 'locked', spaceCode, serverTime };
  }
  const { openedAt, tagCode, price, catalog, pricing } = usage;
  const start = Date.parse(openedAt);
  if (!Number.isFinite(start) || start > at.getTime()) return { status: 'locked', spaceCode, serverTime };
  const minutes = usageMinutes(usage, at.getTime());
  const active = { status: 'active', usageId: usage.id, serverTime, spaceCode, tagCode, openedAt, minutes, nextExtraAt: null } as const;

  // JG59：先用服务端按开台快照算出的应收。现价改了、快照算不出都不能回退到规则页。
  if (price) return { ...active, estimate: price.mode === 'free' ? 0 : price.amount };
  if (catalog) return { ...active, estimate: partyRoomFee(catalog.tiers, minutes, catalog.graceMinutes)?.amount ?? null };
  if (!pricing) return { ...active, estimate: usage.priced ? null : 0 };

  const estimate = usageEstimate(minutes, pricing);
  if (pricing.extraPrice == null || pricing.extraPrice <= 0 || pricing.packages?.length) return { ...active, estimate };

  // 使用单按整分钟向下取整，正好起步 120 分 59 秒仍收基础价，到第 121 分钟才加钟。
  const { chargedMinutes } = blockUsageFee(minutes, pricing, pricing.hourPrice, pricing.extraPrice);
  return { ...active, estimate, nextExtraAt: new Date(start + (chargedMinutes + 1) * 60_000).toISOString() };
}

/**
 * 外壳本次启动内的状态，不持久化。断网只保留正在使用的单号供恢复时核对，不再显示手牌和旧估价。
 * 从在用变成别的单（断网期间收银台结束后立即重新开台也算）或不再在用，一律锁屏等待无盘重启清理。
 * 页面刷新或下一次报到不能代替重启。只在外壳冷启动时从 null 开始。
 */
export type NetcafeDisplay = {
  sequence: number;
  seat: NetcafeSeat | { status: 'offline'; activeUsageId: number | null } | { status: 'denied' | 'ended' };
};

/** 轮询在发出时编号。拒绝访问与暂时断网分开处理，旧回复不能恢复上次的解锁状态。 */
export function updateNetcafeDisplay(previous: NetcafeDisplay | null, sequence: number, result: NetcafeSeat | 'offline' | 'denied'): NetcafeDisplay {
  if (previous && (sequence <= previous.sequence || previous.seat.status === 'ended')) return previous;
  const last = previous?.seat;
  const activeUsageId = last?.status === 'active' ? last.usageId : last?.status === 'offline' ? last.activeUsageId : null;
  if (result === 'offline') return { sequence, seat: { status: 'offline', activeUsageId } };
  if (activeUsageId !== null && (result === 'denied' || result.status !== 'active' || result.usageId !== activeUsageId)) {
    return { sequence, seat: { status: 'ended' } };
  }
  return { sequence, seat: result === 'denied' ? { status: 'denied' } : result };
}
