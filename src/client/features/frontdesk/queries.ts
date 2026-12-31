import { useMemo, useRef } from 'react';
import { keepPreviousData, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { REVENUE_REFRESH_MS } from '../../lib/revenue';
import type { CheckoutDaySummary } from '@shared/types';
import type { CheckoutDetail, CheckoutPreview, CheckoutSummary, TicketType } from '@shared/checkout';
import { MAX_BATCH_VISITS, type FrontdeskBoard, type FrontdeskCheck, type PayByLeavePlan, type VisitBatchItem, type VisitDetail } from '@shared/frontdesk';
import { DEFAULT_GUEST_RULES, type GuestRules } from '@shared/frontdesk-v8223';
import type { TeamLeavePlan } from '@shared/group-reception';
import type { PrepayQuote } from '@shared/tag-deposit';
import type { FrontdeskTechnicians } from '@shared/technicians';
import { api, errorMessage } from '../../lib/api';
import { useStaleRefetch } from '../../lib/queries';
import { useServerNow as useServerNowAt } from '../../lib/serverClock';
import {
  activeVisitBatchIndices,
  createConcurrencyGate,
  dedupeVisitIds,
  findFocusChunkIndex,
  MAX_CONCURRENT_VISIT_BATCHES,
  resolveChunkStatus,
  shouldUsePostForIds,
  splitVisitBatches,
  type VisitChunkStatus,
} from './visitBatchPlan';

const visitBatchGate = createConcurrencyGate(MAX_CONCURRENT_VISIT_BATCHES);

export const fk = {
  board: ['frontdesk', 'board'] as const,
  visit: (id: number) => ['frontdesk', 'visit', id] as const,
  visitsBatch: (ids: readonly number[]) => ['frontdesk', 'visit', 'batch', ids.join(',')] as const,
  tags: ['frontdesk', 'tags'] as const,
  checks: ['frontdesk', 'checks'] as const,
  ticketTypes: (all: boolean) => ['frontdesk', 'ticket-types', all] as const,
  checkoutPreview: (ids: number[], at?: string, giftOff = false) => ['frontdesk', 'checkout-preview', ids.join(','), at ?? 'now', giftOff ? 'gift-off' : 'gift'] as const,
  /** CX78：勾的几张团员此刻的离场核对；挂在结账核对下面，结账核对重取时一起重取 */
  teamLeavePlan: (ids: readonly number[]) => ['frontdesk', 'checkout-preview', 'team-leave', ids.join(',')] as const,
  checkouts: (date: string) => ['frontdesk', 'checkouts', date] as const,
  checkout: (id: number) => ['frontdesk', 'checkout', id] as const,
  technicians: ['frontdesk', 'technicians'] as const,
};

/** 结账核对请求：≤ 30 张走原 GET 保持兼容，大团（> 30 张）走 POST 规避浏览器与反代 GET URL 长度限制 */
export function fetchCheckoutPreview(ids: readonly number[], at?: string, giftOff = false): Promise<CheckoutPreview> {
  if (shouldUsePostForIds(ids)) {
    return api.post<CheckoutPreview>('/api/frontdesk/checkout-preview', {
      visitIds: [...ids],
      ...(at ? { at } : {}),
      ...(giftOff ? { massageGift: false } : {}),
    });
  }
  return api.get<CheckoutPreview>(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}${at ? `&at=${encodeURIComponent(at)}` : ''}${giftOff ? '&massageGift=off' : ''}`);
}

/** 团员离场核对：≤ 30 张走 GET，大团走 POST */
export async function fetchTeamLeavePlan(ids: readonly number[]): Promise<TeamLeavePlan | null> {
  if (shouldUsePostForIds(ids)) {
    return (await api.post<{ plan: TeamLeavePlan | null }>('/api/frontdesk/team-leave-plan', { visitIds: [...ids] })).plan;
  }
  return (await api.get<{ plan: TeamLeavePlan | null }>(`/api/frontdesk/team-leave-plan?ids=${ids.join(',')}`)).plan;
}

/** 代付离场核对：≤ 30 张走 GET，大团走 POST */
export async function fetchPayByLeavePlan(ids: readonly number[]): Promise<PayByLeavePlan> {
  if (shouldUsePostForIds(ids)) {
    return (await api.post<{ plan: PayByLeavePlan }>('/api/frontdesk/pay-by-leave-plan', { visitIds: [...ids] })).plan;
  }
  return (await api.get<{ plan: PayByLeavePlan }>(`/api/frontdesk/pay-by-leave-plan?ids=${ids.join(',')}`)).plan;
}

/** 汇总预付建议金额（带同结的 also 手牌）：also 超过 29 张时走 POST 规避 GET URL 超长 */
export function fetchPrepayQuote(visitId: number, also: readonly number[] = []): Promise<PrepayQuote> {
  if (also.length > MAX_BATCH_VISITS - 1) {
    return api.post<PrepayQuote>(`/api/frontdesk/visits/${visitId}/prepay-quote`, { also: [...also] });
  }
  return api.get<PrepayQuote>(`/api/frontdesk/visits/${visitId}/prepay-quote${also.length ? `?also=${also.join(',')}` : ''}`);
}

/** 多张手牌各自的预付建议金额：1 张沿用单张 GET，≥ 2 张走单个批量 POST 避免并发风暴触发 429/503 */
export async function fetchPrepayQuotes(visitIds: readonly number[]): Promise<PrepayQuote[]> {
  const unique = dedupeVisitIds(visitIds);
  if (unique.length === 0) return [];
  if (unique.length === 1) return [await api.get<PrepayQuote>(`/api/frontdesk/visits/${unique[0]}/prepay-quote`)];
  const r = await api.post<{ quotes: PrepayQuote[] }>('/api/frontdesk/prepay-quotes', { visitIds: unique });
  return r.quotes;
}

/** 技师规则与在职技师（加项目时选技师；含今日已上的钟数） */
export const useFrontdeskTechnicians = (enabled = true) =>
  useQuery({ queryKey: fk.technicians, queryFn: () => api.get<FrontdeskTechnicians>('/api/frontdesk/technicians'), staleTime: 15_000, enabled });

/** 票种（接待时选择；管理页看全部） */
export function useTicketTypes(all = false) {
  useStaleRefetch(fk.ticketTypes(all), !all);
  return useQuery({ queryKey: fk.ticketTypes(all), queryFn: () => api.get<TicketType[]>(`/api/frontdesk/ticket-types${all ? '?all=1' : ''}`), staleTime: 60_000 });
}

/** 核对里的来访正好是这几张（不看先后、不看重复） */
export function previewCovers(p: Pick<CheckoutPreview, 'visits'>, ids: readonly number[]): boolean {
  const want = new Set(ids);
  const got = new Set(p.visits.map((x) => x.visitId));
  return want.size === got.size && [...want].every((id) => got.has(id));
}

/**
 * 换了键时拿什么先顶着：只有来访还是这几张（改了补录时间、按摩礼遇开关）才留着上一次的核对；换了手牌、勾选变了就不顶，等新的回来。
 * #537 P1（2026-12-14 验收）：切到下一张手牌、新核对还没回来时按 F12，收款区按上一单的核对带出了上一单的押金抵扣（应收 ¥1,646 显示待收 ¥1,098）。
 */
export const samePreviewPlaceholder =
  (ids: readonly number[]) =>
  (prev: CheckoutPreview | undefined): CheckoutPreview | undefined =>
    prev && previewCovers(prev, ids) ? prev : undefined;

/** 结账前核对：按此刻计算门票；每 30 秒刷新一次，跳档时员工能看到新金额 */
/** 结账前核对；at 为补录纸质单时的实际离店时间（按这个时间计价，不随时间刷新）；giftOff：收银员点了「不用按摩礼遇」（AY7） */
export const checkoutPreviewOptions = (ids: number[], enabled: boolean, at?: string, giftOff = false) => ({
  queryKey: fk.checkoutPreview(ids, at, giftOff),
  queryFn: () => fetchCheckoutPreview(ids, at, giftOff),
  enabled: enabled && ids.length > 0,
  placeholderData: samePreviewPlaceholder(ids),
  refetchInterval: at ? (false as const) : 30_000,
});
/**
 * 换了一起结的几张（换牌、改勾选）以后，缓存里那份是换之前取的、新的还在路上：先当没取到（#638，TY14：09「先取到新账再让收款」扩到平常换牌）——
 * 不显示旧应收、不按旧的带抵扣，收款区里回车说「应收还没取到」。定时重取、写了以后的重取不算（那份是换过来以后取的）；
 * 换补录时间、礼遇开关时先顶着的（来访没变，samePreviewPlaceholder）照旧
 */
export const previewFromBefore = (q: { data?: unknown; dataUpdatedAt: number; isFetching: boolean; isPlaceholderData: boolean }, since: number): boolean =>
  q.data !== undefined && !q.isPlaceholderData && q.isFetching && q.dataUpdatedAt < since;

export function useCheckoutPreview(ids: number[], enabled: boolean, at?: string, giftOff = false) {
  const q = useQuery(checkoutPreviewOptions(ids, enabled, at, giftOff));
  const key = ids.join(',');
  const since = useRef({ key, at: Date.now() });
  if (since.current.key !== key) since.current = { key, at: Date.now() };
  return previewFromBefore(q, since.current.at) ? ({ ...q, data: undefined } as typeof q) : q;
}
/** 手上的核对；写操作以后正在重取的等它回来，不拿改之前的 */
export const freshPreviewOf = async (q: ReturnType<typeof useCheckoutPreview>): Promise<CheckoutPreview | undefined> => (q.isFetching ? (await q.refetch({ cancelRefetch: false })).data : q.data);

/** CX78、CX82：只勾了团员时，这几张此刻的离场核对（自己付多少、转给主手牌多少、拦着的原因）；没勾或不走离场时不取（定时重取见 cashierDeskTeamLeave 的 useLeaveView） */
export const useTeamLeavePlan = (ids: readonly number[], enabled: boolean) =>
  useQuery({
    queryKey: fk.teamLeavePlan(ids),
    queryFn: () => fetchTeamLeavePlan(ids),
    enabled: enabled && ids.length > 0,
  });

/** live（8.0.8，A02）：看的是今天时每 15 秒刷新，别的电脑结的账也会出现 */
export const useCheckouts = (date: string, enabled = true, live = false) =>
  useQuery({
    queryKey: fk.checkouts(date),
    queryFn: () => api.get<CheckoutSummary[]>(`/api/frontdesk/checkouts?date=${date}`),
    enabled,
    refetchInterval: live ? REVENUE_REFRESH_MS : false,
  });

/** 结账记录的合计（8.0.8，A02）：与日结同一个口径；没开班时收的结账单列 */
export const useCheckoutDaySummary = (date: string, enabled = true, live = false) =>
  useQuery({
    queryKey: ['frontdesk', 'checkouts-summary', date],
    queryFn: () => api.get<CheckoutDaySummary>(`/api/frontdesk/checkouts/summary?date=${date}`),
    enabled,
    refetchInterval: live ? REVENUE_REFRESH_MS : false,
  });

export const useCheckout = (id: number | null) => useQuery({ queryKey: fk.checkout(id ?? 0), queryFn: () => api.get<CheckoutDetail>(`/api/frontdesk/checkouts/${id}`), enabled: !!id });

/** 状态板每 10 秒刷新一次；多台前台终端同时使用时能看到彼此的发牌与挂账 */
export const useBoard = () =>
  useQuery({
    queryKey: fk.board,
    queryFn: () => api.get<FrontdeskBoard>('/api/frontdesk/board'),
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });

/** 批量取回的手牌详情（useVisitsBatch，不带操作记录）里最新的那一份；没有就是 undefined */
export function batchedVisit(qc: QueryClient, id: number): VisitBatchItem | undefined {
  let best: { at: number; d: VisitBatchItem } | undefined;
  for (const q of qc.getQueryCache().findAll({ queryKey: ['frontdesk', 'visit', 'batch'] })) {
    const d = (q.state.data as VisitBatchItem[] | undefined)?.find((x) => x.id === id);
    if (d && (!best || q.state.dataUpdatedAt > best.at)) best = { at: q.state.dataUpdatedAt, d };
  }
  return best?.d;
}

/**
 * 一张手牌的详情（每 15 秒重取）。fromBatch：这张还没取过时，先拿同组批量取回的那份顶上（isPlaceholderData，操作记录是空的），
 * 取回来再换成完整的——收银台在同组里换焦点（Tab、点左栏的牌）时整页不再闪成「在店手牌」、勾选不再跳（店主 2026-12-12「闪屏、选中乱跳」）
 */
export const useVisit = (id: number | null, opts: { fromBatch?: boolean } = {}) => {
  const qc = useQueryClient();
  return useQuery({
    queryKey: fk.visit(id ?? 0),
    queryFn: () => api.get<VisitDetail>(`/api/frontdesk/visits/${id}`),
    enabled: !!id,
    refetchInterval: 15_000,
    placeholderData: opts.fromBatch && id ? () => batchedVisit(qc, id) : undefined,
  });
};

export interface UseVisitsBatchOptions {
  /** 当前焦点手牌 ID：含它的批次排在最高优先级第一时间取回 */
  focusId?: number | null;
  /** 超大团（> 90 张）是否仅自动加载焦点邻域窗口，其余批次按需解锁 */
  lazy?: boolean;
  /** 用户滚动或点击解锁的批次下标集合 */
  unlockedChunks?: ReadonlySet<number>;
  /** 无论是否在焦点窗口内都需要加载的来访 ID（如「加入本单」的外部手牌） */
  pinnedIds?: ReadonlySet<number>;
}

export interface VisitBatchChunkState {
  index: number;
  ids: number[];
  status: VisitChunkStatus;
  errorMessage: string | null;
  retry: () => void;
}

/**
 * 一次取同组几张手牌的详情（8.3.26 I22 收银台中栏连续账单，I14 / I15 会员条）：不带操作记录；不另开定时取（这台写了以后跟着重取）。
 * 大团支持（店主 2026-12-31）：自动按 MAX_BATCH_VISITS（30）分片，全局并发 ≤ 2，焦点批次优先，超大团支持窗口按需加载，并暴露每批错误态与重试。
 * 键在 ['frontdesk', 'visit', 'batch'] 下面：写操作刷新手牌账单时跟着重取，多处调用（中栏、锁单、代付、外出）自动共享同一份分片缓存。
 */
export function useVisitsBatch(ids: readonly number[], enabled = true, opts: UseVisitsBatchOptions = {}) {
  const idsKey = ids.join(',');
  const chunks = useMemo(() => splitVisitBatches(ids), [idsKey]);
  const focusChunk = useMemo(() => findFocusChunkIndex(chunks, opts.focusId), [chunks, opts.focusId]);
  const activeSet = useMemo(
    () =>
      activeVisitBatchIndices(chunks, {
        focusId: opts.focusId,
        lazy: opts.lazy,
        unlockedChunks: opts.unlockedChunks,
        pinnedIds: opts.pinnedIds,
      }),
    [chunks, opts.focusId, opts.lazy, opts.unlockedChunks, opts.pinnedIds],
  );
  const singleChunk = chunks.length === 1;

  const qs = useQueries({
    queries: chunks.map((chunk, index) => {
      const chunkEnabled = enabled && activeSet.has(index);
      const priority = index === focusChunk;
      return {
        queryKey: fk.visitsBatch(chunk),
        queryFn: ({ signal }) => visitBatchGate.run(() => api.get<VisitBatchItem[]>(`/api/frontdesk/visits/batch?ids=${chunk.join(',')}&includeHistory=0`), priority, signal),
        enabled: chunkEnabled,
        // 仅单批（≤ 30 张）沿用 keepPreviousData；多批大团不做跨批占位，确保每批状态与报错精确对应
        ...(singleChunk ? { placeholderData: keepPreviousData } : {}),
        // 不另开定时取：这台写了以后 useRefreshFrontdesk 让它重取；焦点手牌自己的详情照旧定时取
        staleTime: 5_000,
      };
    }),
  });

  const data = useMemo<VisitBatchItem[] | undefined>(() => {
    const out: VisitBatchItem[] = [];
    let any = false;
    for (const q of qs) {
      if (q.data) {
        any = true;
        out.push(...q.data);
      }
    }
    return any ? out : undefined;
  }, [qs]);

  const byId = useMemo(() => new Map((data ?? []).map((d) => [d.id, d])), [data]);
  const chunkOfId = useMemo(() => {
    const m = new Map<number, number>();
    chunks.forEach((c, idx) => {
      for (const id of c) m.set(id, idx);
    });
    return m;
  }, [chunks]);

  const chunkStates: VisitBatchChunkState[] = chunks.map((chunk, index) => {
    const q = qs[index]!;
    const chunkEnabled = enabled && activeSet.has(index);
    const status = resolveChunkStatus({
      enabled: chunkEnabled,
      hasData: !!q.data,
      isError: q.isError,
      isPending: q.isPending,
      isFetching: q.isFetching,
    });
    return {
      index,
      ids: chunk,
      status,
      errorMessage: status === 'error' ? errorMessage(q.error) : null,
      retry: () => {
        void q.refetch();
      },
    };
  });

  const retryFailed = () => {
    for (const cs of chunkStates) {
      if (cs.status === 'error') cs.retry();
    }
  };

  return {
    data,
    byId,
    chunks,
    chunkOfId,
    chunkStates,
    isPending: enabled && qs.some((q, i) => activeSet.has(i) && q.isPending),
    isFetching: qs.some((q) => q.isFetching),
    isError: chunkStates.some((c) => c.status === 'error'),
    retryFailed,
    refetch: () => Promise.all(qs.filter((_, i) => activeSet.has(i)).map((q) => q.refetch())),
  };
}

export const useFrontdeskChecks = (enabled: boolean) => useQuery({ queryKey: fk.checks, queryFn: () => api.get<FrontdeskCheck[]>('/api/frontdesk/checks'), enabled });

/** 写操作后刷新状态板与相关手牌账单 */
export function useRefreshFrontdesk() {
  const qc = useQueryClient();
  return (visitIds: number[] = []) => {
    void qc.invalidateQueries({ queryKey: fk.board });
    // 手牌待处理（锁牌、找回、丢牌换牌以后）
    void qc.invalidateQueries({ queryKey: ['frontdesk', 'tag-exceptions'] });
    // 8.1.44 起收银台上就能加项目、作废：结账核对（权益与优惠、结账对话框的应收）跟着重取，不拿加项目以前的金额
    void qc.invalidateQueries({ queryKey: ['frontdesk', 'checkout-preview'] });
    void qc.invalidateQueries({ queryKey: fk.checks });
    // 客人待处理处理过、结过账：餐饮点单、康美养生的提醒，和两个「已处理」页签跟着重取
    for (const k of ['guest-notes', 'guest-handled', 'tag-handled']) void qc.invalidateQueries({ queryKey: ['frontdesk', k] });
    for (const id of visitIds) void qc.invalidateQueries({ queryKey: fk.visit(id) });
    if (visitIds.length) void qc.invalidateQueries({ queryKey: ['frontdesk', 'visit', 'batch'] });
    if (visitIds.length === 0) void qc.invalidateQueries({ queryKey: ['frontdesk', 'visit'] });
  };
}

/**
 * 以服务器时间为准的「现在」：在店时长、作废与转单的时限按服务器时钟判断，避免前台电脑时间不准（每 30 秒刷新显示）。
 * 时差在接口响应收到时记下，第一次显示就按服务器时间（v0.7.7，见 lib/serverClock.ts）。
 */
export const useServerNow = (serverTime: string | undefined) => useServerNowAt(serverTime, 30_000);

/** 在店时长："45分" / "2时05分" */
export function stayText(checkedInAt: string, now: number): string {
  const min = Math.max(0, Math.floor((now - new Date(checkedInAt).getTime()) / 60_000));
  if (min < 60) return `${min}分`;
  return `${Math.floor(min / 60)}时${String(min % 60).padStart(2, '0')}分`;
}

export const stayMinutes = (checkedInAt: string, now: number) => Math.max(0, Math.floor((now - new Date(checkedInAt).getTime()) / 60_000));

/** 客人规则（8.2.3：客人类别、偏好字段、区域拥挤与客人待处理的门槛）；全店各处共用一份缓存，取不到时按默认规则显示，不挡操作 */
export function useGuestRules(): GuestRules {
  const q = useQuery({ queryKey: ['frontdesk', 'guest-rules'], queryFn: () => api.get<GuestRules>('/api/frontdesk/guest-rules'), staleTime: 60_000 });
  return q.data ?? DEFAULT_GUEST_RULES;
}
