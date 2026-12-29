import { loadWorkspace, pendingRequests } from './api';
import { announceRevision } from './live';
import { useSubmit } from '../../lib/useSubmit';
import { downloadBlob } from '../../lib/utils';
import { conciergeFetch as fetch } from './api';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkspaceData, CatalogItem } from './types';
import { connectionSnapshot, onReconnect } from '../../lib/connection';
import { uid } from './WorkspaceParts';
import { createWorkspaceRequestIds } from './workspace-request';

// 轮询、保存后强制刷新与目录回读共享同一个版本和请求序号。
export function useWorkspaceSync(initialData: WorkspaceData) {
  const [data, setData] = useState(initialData);
  const [busy, setBusy] = useState(false);
  const [success, setSuccess] = useState('');
  const [lastSync, setLastSync] = useState(initialData.sync?.serverTime || '');
  const [syncError, setSyncError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const { busy: backupBusy, error, setError, submit } = useSubmit((e) => (e instanceof Error ? e.message : '备份导出失败'));
  const [requestIdFor] = useState(() => createWorkspaceRequestIds((id) => pendingRequests().some((p) => p.requestId === id), uid));
  const currentData = useRef(initialData);
  const request = useRef(0);
  const mounted = useRef(true);
  const saving = useRef(false);
  // 自动同步（整改）：上一次还没回来不再发下一次；连不上时逐步放慢（最多隔 30 秒），连上就恢复；
  // 同步版本号没变就不换数据——原来每 3 秒不管变没变都整个换一遍，整页重新渲染、开着的编辑器跟着重算。
  const polling = useRef(false);
  const pollSkip = useRef(0);
  const pollFailures = useRef(0);
  const refresh = useCallback(async (quiet = false, force = false) => {
    if (saving.current && !force) return;
    if (quiet && !force) {
      if (polling.current) return;
      if (pollSkip.current > 0) {
        pollSkip.current -= 1;
        return;
      }
    }
    if (!quiet) setRefreshing(true);
    const id = ++request.current;
    polling.current = true;
    try {
      const { data: loaded, changed } = await loadWorkspace(force);
      pollFailures.current = 0;
      pollSkip.current = 0;
      if (mounted.current && id === request.current) {
        // 版本号或原生指纹变了：告诉页面里各自取数的部件（会员名单、扣费明细、好评……）跟着取一次
        if (changed) announceRevision();
        if (changed || currentData.current !== loaded) {
          // 换一个新的对象引用，页面才会重新渲染
          const next = { ...loaded };
          currentData.current = loaded;
          setData(next);
        }
        setLastSync(loaded.sync?.serverTime || new Date().toISOString());
        setSyncError('');
      }
    } catch (e) {
      pollFailures.current = Math.min(pollFailures.current + 1, 4);
      // 3 秒一拍：失败 1、2、3、4 次以后分别隔 1、3、5、9 拍再试
      pollSkip.current = [0, 1, 3, 5, 9][pollFailures.current]!;
      if (mounted.current) setSyncError(e instanceof Error ? e.message : '网络连接失败');
    } finally {
      polling.current = false;
      if (mounted.current && !quiet) setRefreshing(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    const sync = () => {
      if (document.visibilityState === 'visible' && connectionSnapshot().state !== 'offline') void refresh(true);
    };
    // 回到页面、数据有变、重新联网：马上同步一次，不等放慢的那几拍
    const now = () => {
      pollSkip.current = 0;
      sync();
    };
    const timer = setInterval(sync, 3000);
    window.addEventListener('concierge-data-changed', now);
    window.addEventListener('focus', now);
    window.addEventListener('online', now);
    document.addEventListener('visibilitychange', now);
    // 网络恢复（8.1.3，按连接状态判断、不只看网卡）：马上同步一次
    const offReconnect = onReconnect(now);
    return () => {
      mounted.current = false;
      offReconnect();
      clearInterval(timer);
      window.removeEventListener('concierge-data-changed', now);
      window.removeEventListener('focus', now);
      window.removeEventListener('online', now);
      document.removeEventListener('visibilitychange', now);
    };
  }, [refresh]);
  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(''), 4500);
    return () => clearTimeout(t);
  }, [success]);
  async function mutate(action: string, payload: Record<string, unknown>, operationKey = uid()) {
    if (saving.current) return false;

    const requestId = requestIdFor(operationKey, action, payload);
    if (requestId === null) {
      setError('上一次操作结果待确认，请先查回或确认不再执行，不能改内容另建同一笔。');
      return false;
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/concierge/workspace', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, payload, requestId }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(body.error || '保存失败，请稍后重试。');
      await refresh(true, true);
      setSuccess('记录已保存');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请检查网络后重试。');
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  async function saveCatalogItem(payload: Record<string, unknown>, operationKey: string): Promise<CatalogItem[] | null> {
    if (!(await mutate('saveCatalogItem', payload, operationKey))) return null;
    const list = currentData.current.catalog || [];
    const saved = payload.id
      ? list.find((i) => i.id === payload.id && i.version > Number(payload.version || 0))
      : list.find((i) => i.name === String(payload.name || '').trim() && i.spec === String(payload.spec || '').trim());
    if (!saved) {
      setError('名称已提交，目录暂未同步。当前小票与输入保留，请稍后重试。');
      return null;
    }
    return list;
  }
  async function backup(today: string) {
    await submit(async () => {
      const res = await fetch('/api/concierge/backup', { cache: 'no-store' });
      if (!res.ok) {
        const b = (await res.json()) as { error?: string };
        throw new Error(b.error || '备份导出失败');
      }
      downloadBlob(await res.blob(), `汤崎管家_完整备份_${today}.json`);
      setSuccess('备份文件已生成，请妥善保存');
      void refresh(true);
    });
  }

  return { data, setData, busy, success, lastSync, syncError, refreshing, refresh, error, setError, mutate, saveCatalogItem, backup, backupBusy };
}
export type WorkspaceSync = ReturnType<typeof useWorkspaceSync>;
