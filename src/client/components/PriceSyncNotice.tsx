// 价目表与房间、台位没同步上的提示（店主 2026-12-26，docs/PRICE_CATALOG.md 第 18 节）：改价、切换生效这些已经生效，跟着做的同步没成时亮出来——
// 哪一样、哪一步之后、为什么、现在照什么在用，能点「重新同步」。没有的不画。
// 放在后台「房间」「全品类价目表」「按摩项目分类」和前台台位、房态上；前台只给管价目或系统设置的人看，收银、只看房态的岗位不打扰。

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PRICE_SYNC_HINTS, PRICE_SYNC_LABELS, type PriceSyncKind, type PriceSyncRetryResult, type PriceSyncStatus } from '@shared/price-sync';
import { api, errorMessage } from '../lib/api';
import { useStaleRefetch } from '../lib/queries';
import { invalidateDomain } from '../lib/queryDomains';
import { useCan } from '../lib/session';
import { formatDateTime } from '../lib/utils';
import { Dialog, DialogActions } from './Overlay';
import { useToast } from './Toast';
import { Button, Notice } from './ui';

/** 挂在全品类价目表的键下面：prices、rooms 两个领域一刷，它跟着刷（lib/queryDomains.ts） */
const syncStatusKey = ['admin', 'price-catalog', 'sync-status'] as const;

export function PriceSyncNotice({ kinds, className }: { kinds?: readonly PriceSyncKind[]; className?: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const allowed = can('settings.manage') || can('catalog.manage');
  const status = useQuery({ queryKey: syncStatusKey, queryFn: () => api.get<PriceSyncStatus>('/api/admin/price-catalog/sync-status'), staleTime: 60_000, enabled: allowed });
  // 前台那几页一直开着：半分钟看一眼、过期才取，别处修好了提示自己消失
  useStaleRefetch(syncStatusKey, allowed);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = (status.data?.failures ?? []).filter((f) => !kinds || kinds.includes(f.kind));
  if (!allowed || list.length === 0) return null;
  // 台位计费写在开单即占用的规则里，要「系统设置」；别的管价目的人就能补
  const mine = list.filter((f) => f.kind !== 'leisure' || can('settings.manage'));
  const labels = [...new Set(list.map((f) => PRICE_SYNC_LABELS[f.kind]))];

  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<PriceSyncRetryResult>('/api/admin/price-catalog/sync-status/retry', { ids: mine.map((f) => f.id) });
      setOpen(false);
      const left = r.failures.filter((f) => !kinds || kinds.includes(f.kind)).length;
      toast({ tone: left ? 'error' : 'success', title: left ? `还有 ${left} 样没同步上` : '都同步好了', body: r.skipped.join('；') || undefined });
    } catch (e) {
      // 重做一遍结果一样，不怕重复：断网、超时的照实说，看一眼提示还在不在再决定要不要再点
      setError(errorMessage(e));
    } finally {
      setBusy(false);
      await invalidateDomain(qc, ['prices', 'rooms']);
    }
  };

  return (
    <div className={className} data-testid="price-sync-notice">
      <Notice
        tone="warning"
        title={labels.length === 1 ? `没同步上：${labels[0]}` : `有 ${labels.length} 样没同步上`}
        action={
          mine.length > 0 ? (
            <Button size="sm" onClick={() => setOpen(true)} data-testid="price-sync-retry">
              重新同步
            </Button>
          ) : undefined
        }
      >
        <ul className="space-y-0.5">
          {list.map((f) => (
            <li key={f.id}>
              {labels.length > 1 && <b className="font-semibold">{PRICE_SYNC_LABELS[f.kind]}：</b>}
              <span className="num">{formatDateTime(f.at)}</span> {`${f.staffName ?? '系统'} ${f.source}以后没做成，${f.reason}`}
            </li>
          ))}
        </ul>
        {mine.length < list.length && <p className="mt-1">台位计费要有「系统设置」权限的人来点重新同步。</p>}
      </Notice>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="重新同步"
        footer={
          <DialogActions onCancel={() => setOpen(false)} loading={busy} onClick={() => void retry()} data-testid="price-sync-confirm">
            重新同步
          </DialogActions>
        }
      >
        <ul className="space-y-3 text-[13px] text-ink-2">
          {[...new Set(mine.map((f) => f.kind))].map((k) => (
            <li key={k}>
              <p className="font-semibold text-ink">{PRICE_SYNC_LABELS[k]}</p>
              <p className="mt-0.5">{PRICE_SYNC_HINTS[k]}</p>
            </li>
          ))}
        </ul>
        {error && <Notice tone="error" className="mt-3" title={error} />}
      </Dialog>
    </div>
  );
}
