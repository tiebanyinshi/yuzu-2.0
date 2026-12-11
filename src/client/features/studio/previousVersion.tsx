// 右上角「更多 → 返回上一版」（店主 2026-12-11《品牌部电子菜单工作台需求汇总》第 2 条，docs/EMENU_STUDIO_1211.md 第 2 节）：
// 发布以后发现问题，把版面的内容全部换回上一次发布以前的样子（上一版），在草稿里接着改、再发布。
// 「上一版」= 现在用的那一版之前、真的用过的最近一版（撤销了的、还没到点的定时发布不算）；第 1 版之前是内置的默认版面。
// 默认只换草稿（平板、小程序照旧用现在这一版，改好再发布）；有发布权限的可以勾上「平板也马上回到上一版」——照那一版再发一版（历史都留着，与「版本」里的「回到这一版」一样）。
// 草稿里原来的改动换掉以后，点「撤回」或 ⌘/Ctrl+Z 能找回来。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { defaultStudioDoc, type StudioDoc, type StudioSurface, type StudioVersionView } from '@shared/studio';
import { api, errorMessage } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { uuid } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Notice, Skeleton } from '../../components/ui';
import { SHOWN_ON } from './shownOn';

const when = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 现在用的那一版之前、真的用过的最近一版（列表是从新到旧）；没有给 null（第 1 版之前是默认版面） */
export function previousVersion(list: readonly StudioVersionView[], now = Date.now()): { current: StudioVersionView; previous: StudioVersionView | null } | null {
  const current = list.find((v) => v.current);
  if (!current) return null;
  const previous = list.find((v) => v.version < current.version && !v.cancelledAt && (!v.effectiveAt || new Date(v.effectiveAt).getTime() <= now)) ?? null;
  return { current, previous };
}

export function PreviousVersionDialog({
  surface,
  canPublish,
  staffName,
  onClose,
  onUse,
}: {
  surface: StudioSurface;
  canPublish: boolean;
  staffName: string;
  onClose: () => void;
  /** 换进草稿（label：哪一版） */
  onUse: (doc: StudioDoc, label: string) => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['studio', 'versions', surface], queryFn: () => api.get<StudioVersionView[]>(`/api/studio/${surface}/versions`) });
  const [alsoLive, setAlsoLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const found = q.data ? previousVersion(q.data) : null;
  const where = SHOWN_ON[surface].where;

  const go = async () => {
    if (!found) return;
    setBusy(true);
    setError(null);
    try {
      const prev = found.previous;
      const doc = prev ? (await api.get<{ doc: StudioDoc }>(`/api/studio/${surface}/versions/${prev.version}`)).doc : defaultStudioDoc(surface);
      const label = prev ? `第 ${prev.version} 版` : '内置的默认版面';
      if (alsoLive && prev && canPublish) {
        const key = uuid();
        const r = await sendErpOp<StudioVersionView>({
          key,
          type: 'studio_publish',
          url: `/api/studio/${surface}/rollback`,
          body: { clientKey: key, version: prev.version, note: '返回上一版' },
          summary: `返回上一版（第 ${prev.version} 版）`,
          staffName,
        });
        void qc.invalidateQueries({ queryKey: ['studio'] });
        toast({ tone: 'success', title: `${where}回到了第 ${prev.version} 版（发成第 ${r.version} 版）`, body: SHOWN_ON[surface].when });
      }
      onUse(doc, label);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="返回上一版"
      description="发布以后发现问题：把版面的内容全部换回上一次发布以前的样子，在草稿里接着改、再发布。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!found} onClick={() => void go()} data-testid="studio-prev-go">
            返回上一版
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-[13.5px] leading-relaxed text-ink-2" data-testid="studio-prev">
        {q.isPending ? (
          <Skeleton className="h-20" />
        ) : q.isError && !q.data ? (
          <LoadFailed title="版本列表取不回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : !found ? (
          <p data-testid="studio-prev-none">
            还没发布过（或这家店用的是总店的版面）：没有「上一版」可以回。{where}现在用的是{q.data?.length ? '总店发布的版面' : '内置的默认版面'}。
          </p>
        ) : (
          <>
            <div className="rounded-md border border-line bg-paper-2/60 px-3 py-2">
              <p>
                {where}现在用的：<b className="text-ink">第 {found.current.version} 版</b>
                <span className="text-[12.5px] text-ink-3">
                  （{found.current.publishedBy} {when(found.current.publishedAt)} 发布）
                </span>
              </p>
              <p data-testid="studio-prev-target">
                上一版：
                {found.previous ? (
                  <>
                    <b className="text-ink">第 {found.previous.version} 版</b>
                    <span className="text-[12.5px] text-ink-3">
                      （{found.previous.publishedBy} {when(found.previous.publishedAt)} 发布{found.previous.note ? `：${found.previous.note}` : ''}）
                    </span>
                  </>
                ) : (
                  <b className="text-ink">内置的默认版面</b>
                )}
              </p>
            </div>
            <p>
              草稿换成上一版的内容（每一屏、卡片模板、单独改过的页都换），{where}照旧用第 {found.current.version} 版，改好以后再点「发布」。
            </p>
            <Notice tone="info" title="草稿里现在的内容会被换掉">
              换了以后点右边的「撤回」（或 ⌘/Ctrl+Z）能找回来。
            </Notice>
            {canPublish && found.previous && (
              <label className="flex items-start gap-2 text-[13px]">
                <input type="checkbox" className="mt-1" checked={alsoLive} onChange={(e) => setAlsoLive(e.target.checked)} data-testid="studio-prev-live" />
                <span>
                  {where}也马上回到第 {found.previous.version} 版（照它再发一版，历史都留着）——问题急、等不及改好再发布时勾上。
                </span>
              </label>
            )}
            {error && <Notice tone="error" title={error} data-testid="studio-prev-error" />}
          </>
        )}
      </div>
    </Dialog>
  );
}
