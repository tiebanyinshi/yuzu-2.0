// 客房的数据（S7）：8.3.22 从 features/rooms/queries.ts 挪来（旧版客房与房态删了），新版房态、收银台退房、平面图、后台、OTA、经营看板共用。
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { RoomKind, RoomsAdmin, RoomsReport, StayCheckoutPreview, StayDetail } from '@shared/rooms';
import { api } from './api';

/** 客房（S7）：房态看板、入住单与退房核对都在 ['rooms'] 下，入住、押金、退房、夜审、改房态后一起刷新 */
export const roomsKey = ['rooms'] as const;
export const stayKey = (id: number | null) => ['rooms', 'stay', id] as const;
export const roomsAdminKey = ['admin', 'rooms'] as const;

export const useStay = (id: number | null) => useQuery({ queryKey: stayKey(id), queryFn: () => api.get<StayDetail>(`/api/rooms/stays/${id}`), enabled: id !== null, refetchInterval: 30_000 });

/** 退房前核对（要补的房费、押金）；30 秒刷新一次，过了退房时间要补的房费会变 */
export const useStayClosePreview = (id: number, enabled: boolean) =>
  useQuery({
    queryKey: ['rooms', 'close-preview', id],
    queryFn: () => api.get<StayCheckoutPreview>(`/api/rooms/stays/${id}/checkout-preview`),
    enabled,
    refetchInterval: 30_000,
  });

export const useRoomsAdmin = () => useQuery({ queryKey: roomsAdminKey, queryFn: () => api.get<RoomsAdmin>('/api/admin/rooms') });

export const useRoomsReport = (from: string, to: string, enabled = true, scopeQ = '') =>
  useQuery({
    queryKey: ['reports', 'rooms', from, to, scopeQ],
    queryFn: () => api.get<RoomsReport>(`/api/reports/rooms?from=${from}&to=${to}${scopeQ}`),
    enabled,
    placeholderData: keepPreviousData,
  });

/** 「几点几分」：规则里的第几分钟 */
export const minuteText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** 房价的写法：「¥288 / 晚」「¥60 / 小时」「¥98 / 段（3 小时）」（8.3.22 从旧版 features/rooms/parts.tsx 挪来） */
export function rateText(kind: RoomKind, price: number, blockMinutes: number | null) {
  const yuan = `¥${(price / 100).toFixed(2).replace(/\.00$/, '')}`;
  if (kind === 'daily') return `${yuan} / 晚`;
  const m = blockMinutes ?? 60;
  if (m === 60) return `${yuan} / 小时`;
  return `${yuan} / 段（${m % 60 === 0 ? `${m / 60} 小时` : `${m} 分钟`}）`;
}

/** 「11月2日」 */
export const dayText = (date: string) => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;

/** 住客的叫法：手牌上登记的会员、入住时的称呼，都没有时写手牌号 */
export const guestOf = (s: { memberName: string | null; guestLabel: string; tagCode?: string | null }) => s.memberName ?? (s.guestLabel || (s.tagCode ? `手牌 ${s.tagCode}` : '散客'));
