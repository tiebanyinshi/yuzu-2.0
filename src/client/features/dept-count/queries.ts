import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CountAsset, CountDetail, CountFill, CountOverviewRow, CountResult, CountSpotDetail, DeptCounts, MissingAsset } from '@shared/dept-count';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useLivePoll } from '../../lib/livePoll';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';

// 部门按位置盘点（docs/DEPT_ASSETS.md 第 5.1 节）。查询键挂在 'dept' 下：单据、结存变了一起刷新

export const COUNT_API = '/api/erp/dept-count';
const ck = ['dept', 'count'] as const;

export const useDeptCounts = (deptId: number | null) => useQuery({ queryKey: [...ck, 'dept', deptId], queryFn: () => api.get<DeptCounts>(`${COUNT_API}/departments/${deptId}`), enabled: !!deptId });
/** 正在盘的时候几个人一起走，隔一会儿刷新看别人盘到哪 */
export function useCount(id: number) {
  const q = useQuery({ queryKey: [...ck, 'one', id], queryFn: () => api.get<CountDetail>(`${COUNT_API}/${id}`) });
  const open = q.data?.status === 'open';
  useLivePoll(
    async () => {
      if (open) await q.refetch();
    },
    [id, open],
    { intervalMs: 20_000 },
  );
  return q;
}
export const useCountResult = (id: number) => useQuery({ queryKey: [...ck, 'result', id], queryFn: () => api.get<CountResult>(`${COUNT_API}/${id}/result`), staleTime: 0 });

export const useCountOverview = (enabled: boolean) => useQuery({ queryKey: [...ck, 'overview'], queryFn: () => api.get<CountOverviewRow[]>(`${COUNT_API}/overview`), enabled });
export const useMissingAssets = (enabled: boolean) => useQuery({ queryKey: [...ck, 'missing'], queryFn: () => api.get<MissingAsset[]>(`${COUNT_API}/missing`), enabled });
/** 扫码、输编号找一件设备，不管哪个部门的 */
export const findAsset = (no: string) =>
  api.get<{ id: number; no: string; name: string; departmentId: number | null; departmentName: string | null; keeper: string; location: string }>(
    `${COUNT_API}/find-asset?no=${encodeURIComponent(no)}`,
  );

/** 打开一处就是领下它；别人正在盘的会被拒绝，点「我来接着盘」再领 */
export const claimSpot = (id: number, placeId: number, takeover: boolean) => api.post<CountSpotDetail>(`${COUNT_API}/${id}/spots/${placeId}/claim`, { takeover });

export type SendOutcome = { ok: true; count: CountDetail } | { ok: false; uncertain: boolean; code: string | null; materialIds: number[] };

/** 带操作编号的提交：没收到结果的记在页面上方「结果待确认」；被拒绝的把原因留在 error 里 */
export function useCountSend() {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (o: { url: string; body: Record<string, unknown>; summary: string }): Promise<SendOutcome> => {
    const body = { ...o.body, clientKey: uuid() };
    setBusy(true);
    setError(null);
    try {
      const r = await sendErpOp<{ count: CountDetail }>({
        key: body.clientKey,
        type: 'stock_count',
        url: `${COUNT_API}${o.url}`,
        body,
        summary: o.summary,
        staffName: session.staff.displayName,
        timeoutMs: 60_000,
      });
      return { ok: true, count: r.count };
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'error', title: '没收到结果', body: '记在页面上方的「结果待确认」里，查回或按原内容重新提交' });
        return { ok: false, uncertain: true, code: null, materialIds: [] };
      }
      setError(errorMessage(e));
      const details = e instanceof ApiError ? (e.details as { materialIds?: number[] } | undefined) : undefined;
      return { ok: false, uncertain: false, code: e instanceof ApiError ? e.code : null, materialIds: details?.materialIds ?? [] };
    } finally {
      setBusy(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ['dept'] }), qc.invalidateQueries({ queryKey: ['inv'] })]);
    }
  };
  return { send, busy, error, clearError: () => setError(null) };
}

// ───────────────────────── 填到一半的内容随手存在本机 ─────────────────────────

export interface SpotDraft {
  /** 物料 → 填的字与当时的账面；空字符串 = 把原来填的数改回「对的」 */
  fills: Record<number, CountFill>;
  /** 这里有、没列出来的 */
  adds: number[];
  /** 不在这里的 */
  removed: number[];
  /** 设备、虚拟资产点了什么：键是 fixed-12、virtual-3 */
  marks: Record<string, { state: 'here' | 'missing' | 'broken' | 'unused'; note: string }>;
  /** 扫到的、这一处原来没列的设备 */
  scanned: CountAsset[];
}
export const EMPTY_DRAFT: SpotDraft = { fills: {}, adds: [], removed: [], marks: {}, scanned: [] };
const draftKey = (id: number, placeId: number) => `yuzu.deptCount.${id}.${placeId}`;

export function readSpotDraft(id: number, placeId: number): SpotDraft {
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(id, placeId)) ?? 'null') as SpotDraft | null;
    return d && typeof d.fills === 'object' && Array.isArray(d.adds) && Array.isArray(d.removed) ? { ...EMPTY_DRAFT, ...d } : EMPTY_DRAFT;
  } catch {
    return EMPTY_DRAFT;
  }
}
export function writeSpotDraft(id: number, placeId: number, d: SpotDraft | null) {
  try {
    if (!d || (Object.keys(d.fills).length === 0 && d.adds.length === 0 && d.removed.length === 0 && Object.keys(d.marks).length === 0 && d.scanned.length === 0))
      localStorage.removeItem(draftKey(id, placeId));
    else localStorage.setItem(draftKey(id, placeId), JSON.stringify(d));
  } catch {
    // 本机存不了就只在这一页记着，不影响提交
  }
}
