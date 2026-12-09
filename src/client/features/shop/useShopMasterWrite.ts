// 采购商城主数据的写操作（8.1.50 起；2026-12-09 从 ShopMasterPages 拿出来，信息管理的物料档案也用：商品图、批量改分类）。
// 统一走操作编号与「结果待确认」：先存本机读回核对再发；断网 / 超时 / 5xx 留在页面顶部查回、原样重提或作废（ErpPendingPanel 的 shop_master）。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';

/** 主数据写操作统一走操作编号与「结果待确认」协议：先存本机读回核对再发；断网/超时/5xx 留在页面顶部查回、原样重提或作废 */
export function useShopMasterWrite() {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const recorded = useErpRecorded(['shop_master']).filter((op) => op.staffId === session.staff.id);
  const blocked = recorded.length > 0;
  const run = async <T>(
    opts: { method: 'PUT' | 'POST'; url: string; body: Record<string, unknown>; summary: string; okTitle: string },
    onSuccess?: (result: T) => void,
  ): Promise<'ok' | 'uncertain' | 'error'> => {
    if (blocked) {
      toast({ tone: 'error', title: '上一次主数据保存还没确认结果', body: '请先在页面顶部查回、按原内容重新提交或确认作废，再发起新的修改' });
      return 'error';
    }
    setBusy(true);
    try {
      const clientKey = uuid();
      const result = await sendErpOp<T>({
        key: clientKey,
        type: 'shop_master',
        method: opts.method,
        url: opts.url,
        body: { ...opts.body, clientKey },
        summary: `采购商城主数据 · ${opts.summary}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: opts.okTitle });
      void qc.invalidateQueries({ queryKey: ['shop'] });
      onSuccess?.(result);
      return 'ok';
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '结果待确认', body: '网络中断或服务器未返回结果，记录已留在本机。请在页面顶部查回结果、按原内容重新提交或确认作废。' });
        void qc.invalidateQueries({ queryKey: ['shop'] });
        return 'uncertain';
      }
      toast({ tone: 'error', title: errorMessage(e) });
      return 'error';
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, blocked };
}
