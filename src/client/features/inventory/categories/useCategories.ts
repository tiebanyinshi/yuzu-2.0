// 物品分类的取数与写入（docs/DEPT_ASSETS.md 第 3.1 节）。写入都带操作编号：先存本机读回核对再发，没收到结果的在页面上方查回、原样重提或作废。
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { ErpOpType } from '@shared/erp';
import type { MaterialCategoryList, UnclassifiedItem } from '@shared/material-categories';
import { api, errorMessage, UncertainError } from '../../../lib/api';
import { sendErpOp, useErpRecorded } from '../../../lib/erpPending';
import { useSession } from '../../../lib/session';
import { uuid } from '../../../lib/utils';
import { useToast } from '../../../components/Toast';
import { useInvalidateInventory } from '../queries';

export const CATEGORY_API = '/api/inventory/material-categories';

export const useMaterialCategories = (enabled = true) => useQuery({ queryKey: ['inv', 'material-categories'], queryFn: () => api.get<MaterialCategoryList>(CATEGORY_API), staleTime: 60_000, enabled });

export const useUnclassified = (enabled: boolean) =>
  useQuery({ queryKey: ['inv', 'material-categories', 'unclassified'], queryFn: () => api.get<UnclassifiedItem[]>(`${CATEGORY_API}/unclassified`), enabled });

export type WriteOutcome<T> = { status: 'ok'; result: T } | { status: 'uncertain' } | { status: 'error'; error: unknown };

/** 分类、SKU 归类的写入：上一笔没结论之前不发新的（blocked） */
export function useCategoryWrite(type: Extract<ErpOpType, 'material_category' | 'material_save' | 'material_merge'>) {
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateInventory();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const blocked = useErpRecorded([type]).some((op) => op.staffId === session.staff.id);
  const run = async <T>(op: { method?: 'POST' | 'PUT'; url: string; body: Record<string, unknown>; summary: string; timeoutMs?: number }): Promise<WriteOutcome<T>> => {
    const key = uuid();
    setBusy(true);
    setError(null);
    try {
      const result = await sendErpOp<T>({ ...op, key, type, body: { ...op.body, clientKey: key }, staffName: session.staff.displayName, staffId: session.staff.id });
      await invalidate();
      return { status: 'ok', result };
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '结果待确认', body: '没收到服务器的回答，已记在本机。请在页面上方查回结果、按原内容重新提交或作废。' });
        return { status: 'uncertain' };
      }
      setError(errorMessage(e));
      return { status: 'error', error: e };
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, blocked, error, setError };
}
