import { keepPreviousData, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { REVENUE_REFRESH_MS } from '../../lib/revenue';
import type { CheckoutDaySummary } from '@shared/types';
import type { CheckoutDetail, CheckoutPreview, CheckoutSummary, TicketType } from '@shared/checkout';
import type { FrontdeskBoard, FrontdeskCheck, VisitBatchItem, VisitDetail } from '@shared/frontdesk';
import type { IncidentTodoList } from '@shared/frontdesk-risk';
import { DEFAULT_GUEST_RULES, type GuestRules } from '@shared/frontdesk-v8223';
import type { FrontdeskTechnicians } from '@shared/technicians';
import { api } from '../../lib/api';
import { useServerNow as useServerNowAt } from '../../lib/serverClock';

export const fk = {
  board: ['frontdesk', 'board'] as const,
  visit: (id: number) => ['frontdesk', 'visit', id] as const,
  visitsBatch: (ids: number[]) => ['frontdesk', 'visit', 'batch', ids.join(',')] as const,
  tags: ['frontdesk', 'tags'] as const,
  checks: ['frontdesk', 'checks'] as const,
  ticketTypes: (all: boolean) => ['frontdesk', 'ticket-types', all] as const,
  checkoutPreview: (ids: number[], at?: string) => ['frontdesk', 'checkout-preview', ids.join(','), at ?? 'now'] as const,
  checkouts: (date: string) => ['frontdesk', 'checkouts', date] as const,
  checkout: (id: number) => ['frontdesk', 'checkout', id] as const,
  technicians: ['frontdesk', 'technicians'] as const,
  todos: ['frontdesk', 'incident-todos'] as const,
};

/** 技师规则与在职技师（加项目时选技师；含今日已上的钟数） */
export const useFrontdeskTechnicians = (enabled = true) =>
  useQuery({ queryKey: fk.technicians, queryFn: () => api.get<FrontdeskTechnicians>('/api/frontdesk/technicians'), staleTime: 15_000, enabled });

/** 票种（接待时选择；管理页看全部） */
export const useTicketTypes = (all = false) =>
  useQuery({ queryKey: fk.ticketTypes(all), queryFn: () => api.get<TicketType[]>(`/api/frontdesk/ticket-types${all ? '?all=1' : ''}`), staleTime: 60_000 });

/** 结账前核对：按此刻计算门票；每 30 秒刷新一次，跳档时员工能看到新金额 */
/** 结账前核对；at 为补录纸质单时的实际离店时间（按这个时间计价，不随时间刷新） */
export const useCheckoutPreview = (ids: number[], enabled: boolean, at?: string) =>
  useQuery({
    queryKey: fk.checkoutPreview(ids, at),
    queryFn: () => api.get<CheckoutPreview>(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}${at ? `&at=${encodeURIComponent(at)}` : ''}`),
    enabled: enabled && ids.length > 0,
    placeholderData: keepPreviousData,
    refetchInterval: at ? false : 30_000,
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

/**
 * 一次取同组几张手牌的详情（8.3.26 I22 收银台中栏连续账单，I14 / I15 会员条）：不带操作记录；不另开定时取（这台写了以后跟着重取）。
 * 键在 ['frontdesk', 'visit'] 下面：写操作刷新手牌账单时跟着重取
 */
export const useVisitsBatch = (ids: number[], enabled = true) =>
  useQuery({
    queryKey: fk.visitsBatch(ids),
    queryFn: () => api.get<VisitBatchItem[]>(`/api/frontdesk/visits/batch?ids=${ids.join(',')}&includeHistory=0`),
    enabled: enabled && ids.length > 0,
    placeholderData: keepPreviousData,
    // 不另开定时取：这台写了以后 useRefreshFrontdesk 让它重取；焦点手牌自己的详情照旧定时取
    staleTime: 5_000,
  });

/** 异常待办（8.1.15）：没处理完的上报、未结离店，与能指派给谁；打开「异常待办」或要选责任人时才取，改动后由写操作刷新 */
export const useIncidentTodos = (enabled: boolean) => useQuery({ queryKey: fk.todos, queryFn: () => api.get<IncidentTodoList>('/api/frontdesk/incidents/todos'), enabled, staleTime: 5_000 });

export const useFrontdeskChecks = (enabled: boolean) => useQuery({ queryKey: fk.checks, queryFn: () => api.get<FrontdeskCheck[]>('/api/frontdesk/checks'), enabled });

/** 写操作后刷新状态板与相关手牌账单 */
export function useRefreshFrontdesk() {
  const qc = useQueryClient();
  return (visitIds: number[] = []) => {
    void qc.invalidateQueries({ queryKey: fk.board });
    void qc.invalidateQueries({ queryKey: ['frontdesk', 'preview'] });
    // 8.2.27 异常手牌清单（锁牌、找回、丢牌换牌以后）
    void qc.invalidateQueries({ queryKey: ['frontdesk', 'tag-exceptions'] });
    // 8.1.44 起收银台上就能加项目、作废：结账核对（权益与优惠、结账对话框的应收）跟着重取，不拿加项目以前的金额
    void qc.invalidateQueries({ queryKey: ['frontdesk', 'checkout-preview'] });
    void qc.invalidateQueries({ queryKey: fk.checks });
    void qc.invalidateQueries({ queryKey: fk.todos });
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

/** 客人规则（8.2.3：客人类别、偏好字段、区域拥挤与高风险的阈值）；全店各处共用一份缓存，取不到时按默认规则显示，不挡操作 */
export function useGuestRules(): GuestRules {
  const q = useQuery({ queryKey: ['frontdesk', 'guest-rules'], queryFn: () => api.get<GuestRules>('/api/frontdesk/guest-rules'), staleTime: 60_000 });
  return q.data ?? DEFAULT_GUEST_RULES;
}
