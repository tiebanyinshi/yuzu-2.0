// 万能卡手牌分类与独立实时操作日志（店主 2026-12-21 上传《前厅手牌需求》）：
// 同时供 CRM 设置「手牌与前台 → 万能卡」（/admin/tags/master）与前台发卡台「万能卡」（/crm/frontdesk?tab=master）复用。
//   · 管理万能卡主档（新增、编辑、停用/启用、软删除、已删除历史）与芯片号录入（支持读卡器自动读取、发卡器读卡、手输）；
//   · 权限可开启全部锁柜（衣物柜、VIP 柜、手机柜、其他柜），支持前台/后台直接刷万能卡应急开柜并调用柜锁控制器；
//   · 独立操作使用日志：长轮询（/api/frontdesk/master-tags/logs/live）0.5 秒内实时刷新，支持按卡、事件分类、营业日、柜号筛选、游标翻页与导出 CSV。

import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DoorOpen, Download, History, KeyRound, Nfc, Pencil, Plus, Radio, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import { LOCKER_LOCK_KIND_LABELS, LOCKER_LOCK_KINDS, type LockerCardReadView, type LockerControllerInfo, type LockerLockKind } from '@shared/lockers';
import {
  isMasterOpenEvent,
  maskMasterCardUid,
  MASTER_TAG_CODE_PATTERN,
  MASTER_TAG_LOG_EVENT_LABELS,
  MASTER_TAG_LOG_RESULT_LABELS,
  MASTER_TAG_LOG_SOURCE_LABELS,
  MASTER_TAG_OPEN_REASONS,
  masterTagLabel,
  normalizeMasterTagCode,
  type MasterHandTag,
  type MasterTagListView,
  type MasterTagLogItem,
  type MasterTagLogsPage,
  type MasterTagSwipeResult,
} from '@shared/master-tags';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, downloadUrl, formatFullDateTime, relativeTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import type { PickablePerson } from '../../components/StaffBrowser';
import { StaffPicker } from '../../components/StaffPicker';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { MasterSwipePendingBanner } from '../frontdesk/MasterSwipePendingBanner';
import { startMasterSwipe, useMasterSwipePending, type MasterSwipePending } from '../frontdesk/masterSwipePending';
import { ReaderStatusLine, useCardReader, type CardMessage } from '../frontdesk/TagCardInput';
import { NEED_TAGS } from '../frontline/tagPoolAccess';
import { DialogActions, OnOffSwitch, optionList } from './formParts';
import { useSaving } from './useSaving';

const MASTER_TAGS_KEY = ['frontdesk', 'master-tags'] as const;

type StatusFilter = 'active' | 'inactive' | 'all';
type LogCategory = 'all' | 'open' | 'manage';

function resultTone(result: MasterTagLogItem['result']): 'pine' | 'clay' | 'yuzu' {
  if (result === 'ok') return 'pine';
  if (result === 'uncertain') return 'yuzu';
  return 'clay';
}

function eventTone(eventType: MasterTagLogItem['eventType']): 'ember' | 'lake' | 'pine' | 'clay' | 'neutral' {
  if (isMasterOpenEvent(eventType)) return 'ember';
  if (eventType === 'card_sync') return 'lake';
  if (eventType === 'card_created') return 'pine';
  if (eventType === 'card_deleted') return 'clay';
  return 'neutral';
}

/** 万能卡手牌分类与独立实时日志面板（供后台设置页与前台万能卡页签共用） */
export function MasterTagsPanel({ mode = 'admin' }: { mode?: 'admin' | 'frontdesk' }) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const can = useCan();
  const canManage = can('frontdesk.tags');
  const canSwipeOpen = can('frontdesk.tags') || can('frontdesk.operate');
  const storeId = session.store.id;
  const staffId = session.staff.id;
  const staffName = session.staff.displayName;
  const pendingOps = useMasterSwipePending(storeId);

  const listQ = useQuery({
    queryKey: MASTER_TAGS_KEY,
    queryFn: () => api.get<MasterTagListView>('/api/frontdesk/master-tags'),
  });
  const ctlQ = useQuery({
    queryKey: ['lockers', 'controller'],
    queryFn: () => api.get<LockerControllerInfo>('/api/lockers/controller'),
    enabled: can('frontdesk.lockers') || can('frontdesk.tags'),
    staleTime: 60_000,
  });
  const ctl = ctlQ.data ?? null;

  // ── 列表状态筛选（默认只列在用，历史停用 / 已删除按需展开） ──
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<MasterHandTag | null>(null);
  const [bindingCard, setBindingCard] = useState<MasterHandTag | null>(null);
  const [deleting, setDeleting] = useState<MasterHandTag | null>(null);
  const [showDeleted, setShowDeleted] = useState(false);
  const [openModal, setOpenModal] = useState<{ tag: MasterHandTag | null } | null>(null);
  const [syncingId, setSyncingId] = useState<number | null>(null);

  // ── 独立操作日志筛选与游标分页 ──
  const [logMasterId, setLogMasterId] = useState<string>('');
  const [logCategory, setLogCategory] = useState<LogCategory>('all');
  const [logDate, setLogDate] = useState<string>('');
  const [logLocker, setLogLocker] = useState<string>('');
  const [extraLogs, setExtraLogs] = useState<MasterTagLogItem[]>([]);
  const [extraNextCursor, setExtraNextCursor] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [liveState, setLiveState] = useState<'connected' | 'reconnecting'>('connected');

  const buildLogUrl = (before?: number, csv = false) => {
    const params = new URLSearchParams();
    if (logMasterId) params.set('masterTagId', logMasterId);
    if (logCategory !== 'all') params.set('category', logCategory);
    if (logDate) params.set('date', logDate);
    if (logLocker.trim()) params.set('lockerCode', logLocker.trim());
    if (!csv) {
      params.set('limit', '50');
      if (before) params.set('before', String(before));
    }
    const qs = params.toString();
    return `/api/frontdesk/master-tags/logs${csv ? '.csv' : ''}${qs ? `?${qs}` : ''}`;
  };

  const logsQ = useQuery({
    queryKey: [...MASTER_TAGS_KEY, 'logs', logMasterId, logCategory, logDate, logLocker.trim()],
    queryFn: () => api.get<MasterTagLogsPage>(buildLogUrl()),
  });

  // 筛选条件变化时清空已加载的下一页
  useEffect(() => {
    setExtraLogs([]);
    setExtraNextCursor(null);
  }, [logMasterId, logCategory, logDate, logLocker]);

  const latestIdRef = useRef(0);
  if (logsQ.data && logsQ.data.latestId > latestIdRef.current) {
    latestIdRef.current = logsQ.data.latestId;
  }

  // 长轮询实时记录：新刷卡开柜或维护入库后 ≤ 0.5 秒自动刷新日志与统计（页签不可见时暂停）
  useEffect(() => {
    let alive = true;
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const clearPending = () => {
      if (ctrl) ctrl.abort();
      ctrl = null;
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const loop = async () => {
      while (alive) {
        if (document.hidden) return;
        ctrl = new AbortController();
        try {
          const res = await fetch(`/api/frontdesk/master-tags/logs/live?sinceId=${latestIdRef.current}&timeoutMs=20000`, {
            credentials: 'same-origin',
            signal: ctrl.signal,
          });
          if (!alive) return;
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = (await res.json()) as { changed: boolean; latestId: number };
          setLiveState('connected');
          if (data.latestId > latestIdRef.current) latestIdRef.current = data.latestId;
          if (data.changed) {
            void qc.invalidateQueries({ queryKey: MASTER_TAGS_KEY });
          }
        } catch {
          if (!alive || document.hidden) return;
          setLiveState('reconnecting');
          await new Promise<void>((resolve) => {
            timer = setTimeout(resolve, 3_000);
          });
        }
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        clearPending();
        void qc.invalidateQueries({ queryKey: MASTER_TAGS_KEY });
        void loop();
      } else {
        clearPending();
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    void loop();
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisibility);
      clearPending();
    };
  }, [qc]);

  const refreshAll = () => {
    setExtraLogs([]);
    setExtraNextCursor(null);
    void qc.invalidateQueries({ queryKey: MASTER_TAGS_KEY });
  };
  /** 弹窗里做成了：关掉它、刷新列表、弹一句 */
  const done = (close: () => void) => (message: string) => {
    close();
    refreshAll();
    toast({ tone: 'success', title: message });
  };

  const tags = listQ.data?.tags ?? [];
  const deletedTags = listQ.data?.deleted ?? [];
  const holders = listQ.data?.staffOptions.map((s) => ({ id: s.id, name: s.displayName, note: s.roleLabel }));
  const activeCount = tags.filter((t) => t.active).length;
  const boundCount = tags.filter((t) => t.active && t.cardUid).length;

  const visibleTags = useMemo(() => {
    if (statusFilter === 'active') return tags.filter((t) => t.active);
    if (statusFilter === 'inactive') return tags.filter((t) => !t.active);
    return tags;
  }, [tags, statusFilter]);

  const mergedLogs = useMemo(() => {
    const first = logsQ.data?.items ?? [];
    if (!extraLogs.length) return first;
    const seen = new Set(first.map((x) => x.id));
    return [...first, ...extraLogs.filter((x) => !seen.has(x.id))];
  }, [logsQ.data?.items, extraLogs]);

  const nextCursor = extraLogs.length ? extraNextCursor : (logsQ.data?.nextCursor ?? null);

  const loadMoreLogs = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.get<MasterTagLogsPage>(buildLogUrl(nextCursor));
      setExtraLogs((prev) => [...prev, ...page.items]);
      setExtraNextCursor(page.nextCursor);
    } catch (e) {
      toast({ tone: 'error', title: '加载更多日志失败', body: errorMessage(e) });
    } finally {
      setLoadingMore(false);
    }
  };

  const syncToEncoder = async (tag: MasterHandTag) => {
    if (!tag.cardUid) {
      toast({ tone: 'info', title: '请先录入芯片号', body: '给这张万能卡录入芯片号后再写入发卡器' });
      return;
    }
    setSyncingId(tag.id);
    try {
      const r = await api.post<{ ok: boolean; uncertain: boolean; message: string }>(`/api/lockers/master-tags/${tag.id}/card/write`, {
        uid: tag.cardUid,
        reason: `写入万能卡 ${tag.code} 全锁柜权限`,
      });
      refreshAll();
      toast({
        tone: r.ok ? 'success' : r.uncertain ? 'info' : 'error',
        title: r.ok ? `发卡器写入成功：${tag.code}` : r.uncertain ? `写卡结果待确认：${tag.code}` : `写卡未成功：${tag.code}`,
        body: r.message,
      });
    } catch (e) {
      refreshAll();
      toast({ tone: 'error', title: '发卡器写卡失败', body: errorMessage(e) });
    } finally {
      setSyncingId(null);
    }
  };

  const tagColumns: DataColumn<MasterHandTag>[] = [
    {
      key: 'code',
      header: '万能卡',
      cell: (t) => (
        <div className="flex flex-wrap items-center gap-2">
          <span className="num text-[14px] font-bold text-ink">{t.code}</span>
          {t.name && <span className="text-[13px] text-ink-2">{t.name}</span>}
          <Badge tone="ember">全部锁柜</Badge>
        </div>
      ),
    },
    {
      key: 'cardUid',
      header: '芯片号',
      cell: (t) =>
        t.cardUid ? (
          <span className="num inline-flex items-center gap-1 rounded-md border border-line bg-paper px-2 py-0.5 text-[13px] font-semibold text-ink" data-testid={`master-tag-uid-${t.code}`}>
            <Nfc className="size-3.5 text-pine" />
            {t.cardUid}
          </span>
        ) : (
          <span className="text-[12.5px] text-ink-3" data-testid={`master-tag-uid-empty-${t.code}`}>
            未录芯片号
          </span>
        ),
    },
    {
      key: 'holder',
      header: '保管人',
      cell: (t) => <span className="text-[13px] text-ink-2">{t.holderName ?? '未指定'}</span>,
    },
    {
      key: 'usage',
      header: '刷开统计',
      cell: (t) => (
        <div className="text-[12.5px] text-ink-2">
          <span className="num font-semibold text-ink">{t.openCount}</span> 次<span className="ml-2 text-ink-3">{t.lastOpenedAt ? `最近 ${relativeTime(t.lastOpenedAt)}` : '尚无开柜'}</span>
        </div>
      ),
    },
    {
      key: 'active',
      header: '状态',
      cell: (t) => <Badge tone={t.active ? 'pine' : 'neutral'}>{t.active ? '在用' : '已停用'}</Badge>,
    },
    {
      key: 'actions',
      header: '操作',
      align: 'right',
      cell: (t) => (
        <div className="flex flex-wrap justify-end gap-1.5">
          {canManage && (
            <Button size="sm" variant="secondary" icon={<Nfc className="size-3.5" />} onClick={() => setBindingCard(t)} data-testid={`master-tag-bind-${t.code}`}>
              {t.cardUid ? '换芯片' : '录入芯片'}
            </Button>
          )}
          {canManage && ctl?.canCard && t.cardUid && (
            <Button size="sm" variant="ghost" loading={syncingId === t.id} onClick={() => void syncToEncoder(t)} data-testid={`master-tag-sync-${t.code}`}>
              写发卡器
            </Button>
          )}
          {canSwipeOpen && t.active && (
            <Button size="sm" variant="accent" icon={<DoorOpen className="size-3.5" />} onClick={() => setOpenModal({ tag: t })} data-testid={`master-tag-open-${t.code}`}>
              刷开锁柜
            </Button>
          )}
          {canManage && (
            <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(t)} data-testid={`master-tag-edit-${t.code}`}>
              编辑
            </Button>
          )}
          {canManage && (
            <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={() => setDeleting(t)} data-testid={`master-tag-delete-${t.code}`}>
              删除
            </Button>
          )}
        </div>
      ),
    },
  ];

  const logColumns: DataColumn<MasterTagLogItem>[] = [
    {
      key: 'time',
      header: '时间',
      cell: (row) => (
        <div className="whitespace-nowrap">
          <div className="num text-[13px] font-semibold text-ink">{formatFullDateTime(row.happenedAt)}</div>
          <div className="num text-[12px] text-ink-3">营业日 {row.businessDate}</div>
        </div>
      ),
    },
    {
      key: 'master',
      header: '万能卡',
      cell: (row) => (
        <div>
          <div className="flex items-center gap-1.5">
            <span className="num text-[13px] font-bold text-ink">{row.masterCode}</span>
            {row.masterName && <span className="text-[12.5px] text-ink-2">{row.masterName}</span>}
          </div>
          {row.cardUid && <div className="num text-[12px] text-ink-3">芯片 {row.cardUid}</div>}
        </div>
      ),
    },
    {
      key: 'event',
      header: '操作类型',
      cell: (row) => <Badge tone={eventTone(row.eventType)}>{MASTER_TAG_LOG_EVENT_LABELS[row.eventType]}</Badge>,
    },
    {
      key: 'locker',
      header: '开启锁柜',
      cell: (row) =>
        row.lockerCode ? (
          <div>
            <div className="flex items-center gap-1.5">
              <span className="num text-[13.5px] font-bold text-ink">{row.lockerCode}</span>
              {row.lockerKind && <Badge tone="neutral">{LOCKER_LOCK_KIND_LABELS[row.lockerKind]}</Badge>}
            </div>
            {row.visitNo && <div className="num text-[12px] text-ink-3">在店来访 {row.visitNo}</div>}
          </div>
        ) : (
          <span className="text-[12.5px] text-ink-3">—</span>
        ),
    },
    {
      key: 'source',
      header: '来源 / 结果',
      cell: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={resultTone(row.result)}>{MASTER_TAG_LOG_RESULT_LABELS[row.result]}</Badge>
          <span className="text-[12px] text-ink-3">{MASTER_TAG_LOG_SOURCE_LABELS[row.source]}</span>
        </div>
      ),
    },
    {
      key: 'who',
      header: '保管人 / 经办人',
      cell: (row) => (
        <div className="text-[12.5px] text-ink-2">
          <div>经办：{row.operatorName ?? (row.source === 'bridge' ? '柜锁桥自动' : '—')}</div>
          {row.holderName && <div className="text-ink-3">保管：{row.holderName}</div>}
        </div>
      ),
    },
    {
      key: 'reason',
      header: '说明',
      cell: (row) => <span className="text-[13px] text-ink-2">{row.reason || '—'}</span>,
    },
  ];

  return (
    <div className="space-y-5" data-testid="master-tags-panel">
      {/* 结果待确认提醒：关闭弹窗或刷新页面后仍持久保留原操作编号 */}
      <MasterSwipePendingBanner list={pendingOps} staffId={staffId} canManage={canManage} onSettled={refreshAll} onMessage={(m) => toast(m)} />

      {/* 概览条 */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="p-4">
          <p className="text-[12.5px] text-ink-3">在用万能卡</p>
          <p className="num mt-1 text-[20px] font-bold text-ink" data-testid="master-stat-active">
            {activeCount}
          </p>
          <p className="mt-0.5 text-[12px] text-ink-3">独立分类 · 权限开启全部锁柜</p>
        </Card>
        <Card className="p-4">
          <p className="text-[12.5px] text-ink-3">已录入芯片号</p>
          <p className="num mt-1 text-[20px] font-bold text-pine" data-testid="master-stat-bound">
            {boundCount}
          </p>
          <p className="mt-0.5 text-[12px] text-ink-3">与客人手牌 / 工牌全局互斥</p>
        </Card>
        <Card className="p-4">
          <p className="text-[12.5px] text-ink-3">今日刷开锁柜</p>
          <p className="num mt-1 text-[20px] font-bold text-ember" data-testid="master-stat-today-opens">
            {logsQ.data?.todayOpenCount ?? 0}
          </p>
          <p className="mt-0.5 text-[12px] text-ink-3">单列记录，不与普通手牌混排</p>
        </Card>
        <Card className="p-4">
          <p className="text-[12.5px] text-ink-3">实时日志通道</p>
          <div className="mt-1.5 flex items-center gap-1.5">
            <Radio className={cn('size-4', liveState === 'connected' ? 'text-pine' : 'text-yuzu-deep')} />
            <span className={cn('text-[14px] font-bold', liveState === 'connected' ? 'text-pine' : 'text-yuzu-deep')} data-testid="master-live-status">
              {liveState === 'connected' ? '实时记录中' : '重连中…'}
            </span>
          </div>
          <p className="mt-0.5 text-[12px] text-ink-3">刷卡开锁自动实时写入并刷新</p>
        </Card>
      </div>

      {/* 万能卡手牌分类列表 */}
      <Card className="p-5" data-testid="master-tags-list">
        <SectionTitle
          aside={
            <div className="flex flex-wrap items-center gap-2">
              <Segmented<StatusFilter>
                value={statusFilter}
                onChange={setStatusFilter}
                ariaLabel="万能卡状态筛选"
                options={[
                  { value: 'active', label: `在用 (${activeCount})` },
                  { value: 'inactive', label: `已停用 (${tags.length - activeCount})` },
                  { value: 'all', label: `全部 (${tags.length})` },
                ]}
              />
              {canSwipeOpen && (
                <Button variant="accent" icon={<DoorOpen className="size-4" />} onClick={() => setOpenModal({ tag: null })} data-testid="master-swipe-open-btn">
                  刷万能卡开柜
                </Button>
              )}
              {canManage && (
                <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)} data-testid="master-tag-add-btn">
                  新增万能卡
                </Button>
              )}
            </div>
          }
        >
          <span className="inline-flex items-center gap-2">
            <KeyRound className="size-4 text-ember" />
            万能卡手牌分类
          </span>
        </SectionTitle>
        <p className="mt-1 text-[12.5px] text-ink-3">
          {mode === 'frontdesk'
            ? '前厅应急专用：万能卡不参与客人发牌与计费，权限可开启全部男宾 / 女宾衣物柜、VIP 柜与手机柜；在「柜况」页或下方点「刷万能卡开柜」刷卡即可立即开柜并实时记入独立日志。'
            : '万能卡手牌独立于客人手牌池，绝不进入接待发牌与计费；录入芯片号后可开启全店全部锁柜，每次刷开与维护操作均单独记入下方独立操作日志。'}
        </p>

        <div className="mt-4">
          {listQ.isPending ? (
            <Skeleton className="h-36" />
          ) : (
            <DataTable
              variant="plain"
              columns={tagColumns}
              rows={visibleTags}
              rowKey={(t) => t.id}
              rowTestId={(t) => `master-tag-row-${t.code}`}
              failed={listQ.isError}
              onRetry={() => void listQ.refetch()}
              retrying={listQ.isFetching}
              empty={statusFilter === 'active' ? '还没有在用的万能卡手牌' : '当前筛选下没有万能卡'}
              emptyDescription={canManage ? '点击右上角「新增万能卡」建卡并录入芯片号，应急时可刷开全部锁柜。' : '请联系值班经理或店长在 CRM 设置手牌中新增万能卡。'}
              testId="master-tags-table"
            />
          )}
        </div>

        {deletedTags.length > 0 && (
          <div className="mt-3 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => setShowDeleted(true)}
              className="tap relative inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink-3 hover:text-ink"
              data-testid="master-tags-deleted-btn"
            >
              <History className="size-3.5" />
              查看已删除的万能卡（{deletedTags.length}）
            </button>
          </div>
        )}
      </Card>

      {/* 万能卡独立操作使用日志（实时更新） */}
      <Card className="p-5" data-testid="master-tag-logs">
        <SectionTitle
          aside={
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} loading={logsQ.isFetching} onClick={refreshAll} data-testid="master-logs-refresh">
                刷新
              </Button>
              {canManage && (
                <Button size="sm" variant="secondary" icon={<Download className="size-3.5" />} onClick={() => downloadUrl(buildLogUrl(undefined, true))} data-testid="master-logs-export">
                  导出 CSV
                </Button>
              )}
            </div>
          }
        >
          <span className="inline-flex items-center gap-2">
            <ShieldCheck className="size-4 text-pine" />
            万能卡独立操作使用日志
          </span>
        </SectionTitle>
        <p className="mt-1 text-[12.5px] text-ink-3">单独划分万能卡的刷开锁柜与维护记录（只追加、不可改删）；当万能卡在前台或柜前刷开任意锁柜时，下方列表实时出现记录。</p>

        <div className="mt-3 flex flex-wrap items-center gap-2.5">
          <Segmented<LogCategory>
            value={logCategory}
            onChange={setLogCategory}
            ariaLabel="日志类型筛选"
            options={[
              { value: 'all', label: '全部记录' },
              { value: 'open', label: '刷开锁柜' },
              { value: 'manage', label: '卡片维护' },
            ]}
          />
          <Select fullWidth={false} value={logMasterId} onChange={(e) => setLogMasterId(e.target.value)} aria-label="按万能卡筛选" className="w-44" data-testid="master-logs-filter-card">
            <option value="">全部万能卡</option>
            {optionList([...tags, ...deletedTags], (t) => [String(t.id), `${masterTagLabel(t)}${t.deletedAt ? '（已删除）' : !t.active ? '（已停用）' : ''}`])}
          </Select>
          <Input fullWidth={false} type="date" value={logDate} onChange={(e) => setLogDate(e.target.value)} aria-label="按营业日筛选" className="h-10 w-40" data-testid="master-logs-filter-date" />
          <Input
            fullWidth={false}
            value={logLocker}
            onChange={(e) => setLogLocker(e.target.value.toUpperCase())}
            placeholder="搜锁柜号（如 A001 / P001）"
            aria-label="按锁柜号搜索"
            className="num h-10 w-52"
            data-testid="master-logs-filter-locker"
          />
          {(logMasterId || logCategory !== 'all' || logDate || logLocker) && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setLogMasterId('');
                setLogCategory('all');
                setLogDate('');
                setLogLocker('');
              }}
            >
              清空筛选
            </Button>
          )}
        </div>

        <div className="mt-4">
          <DataTable
            variant="plain"
            columns={logColumns}
            rows={mergedLogs}
            rowKey={(r) => r.id}
            rowTestId={(r) => `master-log-row-${r.id}`}
            loading={logsQ.isPending}
            failed={logsQ.isError}
            onRetry={() => void logsQ.refetch()}
            retrying={logsQ.isFetching}
            empty="暂无万能卡操作使用日志"
            emptyDescription="新增万能卡、录入芯片号，或使用万能卡刷开任意锁柜后，这里将实时展示完整记录。"
            testId="master-logs-table"
            tableClassName="min-w-[820px]"
          />
        </div>

        {nextCursor !== null && (
          <div className="mt-3 flex justify-center">
            <Button variant="secondary" loading={loadingMore} onClick={() => void loadMoreLogs()} data-testid="master-logs-more">
              加载更早记录
            </Button>
          </div>
        )}
      </Card>

      {/* 弹窗：新增万能卡 */}
      {creating && <MasterTagFormDialog holders={holders} canEncoder={!!ctl?.canCard} onClose={() => setCreating(false)} onDone={done(() => setCreating(false))} />}

      {/* 弹窗：编辑万能卡 */}
      {editing && <MasterTagEditDialog tag={editing} holders={holders} onClose={() => setEditing(null)} onDone={done(() => setEditing(null))} />}

      {/* 弹窗：录入 / 更换 / 解绑芯片号 */}
      {bindingCard && <MasterCardUidDialog tag={bindingCard} canEncoder={!!ctl?.canCard} onClose={() => setBindingCard(null)} onDone={done(() => setBindingCard(null))} />}

      {/* 弹窗：删除万能卡 */}
      {deleting && <MasterTagDeleteDialog tag={deleting} onClose={() => setDeleting(null)} onDone={done(() => setDeleting(null))} />}

      {/* 弹窗：万能卡刷开全部锁柜 */}
      {openModal && (
        <MasterSwipeOpenDialog
          initialTag={openModal.tag}
          activeTags={tags.filter((t) => t.active)}
          canPickByTag={canManage}
          ctl={ctl}
          storeId={storeId}
          staffId={staffId}
          staffName={staffName}
          pendingOps={pendingOps}
          onSettled={refreshAll}
          onPendingMessage={(m) => toast(m)}
          onClose={() => setOpenModal(null)}
          onDone={(res) => {
            setOpenModal(null);
            refreshAll();
            toast({ tone: res.opened ? 'success' : res.uncertain ? 'info' : 'error', title: res.message });
          }}
        />
      )}

      {/* 弹窗：已删除的万能卡只读历史 */}
      <Dialog open={showDeleted} onClose={() => setShowDeleted(false)} title="已删除的万能卡" description="软删除后的万能卡芯片号已释放、不能再刷开锁柜，历史使用日志仍保留可查。" width="max-w-2xl">
        <DataTable
          variant="plain"
          columns={[
            { key: 'code', header: '编号', cell: (t) => <span className="num font-bold">{t.code}</span> },
            { key: 'name', header: '名称', cell: (t) => t.name || '—' },
            { key: 'opens', header: '历史开柜', numeric: true, cell: (t) => `${t.openCount} 次` },
            { key: 'by', header: '删除人', cell: (t) => t.deletedByName ?? '—' },
            { key: 'at', header: '删除时间', cell: (t) => (t.deletedAt ? formatFullDateTime(t.deletedAt) : '—') },
          ]}
          rows={deletedTags}
          rowKey={(t) => t.id}
          empty="没有已删除的万能卡"
        />
      </Dialog>
    </div>
  );
}

/** 后台「手牌与前台 → 万能卡」二级页签 */
export function MasterTagsTab() {
  return <MasterTagsPanel mode="admin" />;
}

// ───────────────────────── 芯片号一格：新增、录入两个弹窗共用 ─────────────────────────

/** 芯片号：放到读卡器上、点「从发卡器读卡」或手输都填进来，读到了写一句（readText 是读卡器读到的那一句，encoderTail 接在发卡器那一句后面） */
function useCardUid(initial: string, readText: (uid: string) => string, encoderTail = '') {
  const [uid, setUid] = useState(initial);
  const [note, setNote] = useState<CardMessage | null>(null);
  const [reading, setReading] = useState(false);
  useCardReader(true, {
    onCard: (card) => {
      const next = normalizeCardUid(card);
      setUid(next);
      setNote({ tone: 'ok', text: readText(next) });
    },
    onReadError: (text) => setNote({ tone: 'error', text }),
  });
  const readFromEncoder = async () => {
    setReading(true);
    setNote(null);
    try {
      const c = await api.post<LockerCardReadView>('/api/lockers/card/read', {});
      if (!c.ok || !c.uid) return setNote({ tone: 'error', text: c.message || '发卡器上未读到芯片号' });
      setUid(c.uid);
      setNote({ tone: 'ok', text: `已从发卡器读到芯片号 ${c.uid}${encoderTail}` });
    } catch (e) {
      setNote({ tone: 'error', text: errorMessage(e) });
    } finally {
      setReading(false);
    }
  };
  return { uid, setUid, note, setNote, reading, readFromEncoder };
}

function CardUidInput({
  card,
  canEncoder,
  testId,
  ...input
}: { card: ReturnType<typeof useCardUid>; canEncoder: boolean; testId: string } & Pick<ComponentProps<typeof Input>, 'autoFocus' | 'onKeyDown' | 'invalid'>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        fullWidth={false}
        value={card.uid}
        onChange={(e) => card.setUid(e.target.value)}
        placeholder="刷万能卡或手输芯片号"
        autoComplete="off"
        className="num min-w-0 flex-1 basis-52"
        data-testid={testId}
        {...input}
      />
      {canEncoder && (
        <Button variant="secondary" loading={card.reading} onClick={() => void card.readFromEncoder()}>
          从发卡器读卡
        </Button>
      )}
    </div>
  );
}

// ───────────────────────── 弹窗：新增万能卡 ─────────────────────────

function MasterTagFormDialog({ holders, canEncoder, onClose, onDone }: { holders: PickablePerson[] | undefined; canEncoder: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [holderId, setHolderId] = useState('');
  const card = useCardUid('', (uid) => `已通过读卡器读取芯片号 ${uid}`);
  const { busy, error, run } = useSaving();

  const normCode = normalizeMasterTagCode(code);
  const codeOk = MASTER_TAG_CODE_PATTERN.test(normCode);
  const normUid = card.uid.trim() ? normalizeCardUid(card.uid) : null;
  const uidOk = normUid === null || CARD_UID_PATTERN.test(normUid);

  const submit = async () => {
    if (!codeOk || !uidOk) return;
    await run(async () => {
      await api.post('/api/frontdesk/master-tags', {
        code: normCode,
        name: name.trim(),
        cardUid: normUid,
        holderStaffId: holderId ? Number(holderId) : null,
      });
      onDone(`已新增万能卡 ${normCode}${normUid ? `（芯片号 ${normUid}）` : ''}`);
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="新增万能卡手牌"
      description="万能卡独立于客人手牌池，拥有开启全店全部锁柜权限，使用记录单列。可直接刷卡录入芯片号，也可稍后录入。"
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={submit} label="确认新增" disabled={!codeOk || !uidOk} testId="master-create-submit" />}
    >
      <div className="space-y-4">
        <Field label="万能卡编号" hint="1–16 位字母、数字、短横线或下划线，例如 M01、WN01" error={code && !codeOk ? '编号格式不正确（如 M01）' : null}>
          <Input autoFocus value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="例如 M01" className="num" data-testid="master-create-code" />
        </Field>
        <Field label="名称 / 用途备注" hint="选填，最多 40 字，例如「值班经理万能卡」「前厅备用万能卡」">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="例如 值班经理万能卡" data-testid="master-create-name" />
        </Field>
        <Field label="保管人（选填）">
          <StaffPicker
            value={Number(holderId)}
            people={holders}
            onChange={(id) => setHolderId(id ? String(id) : '')}
            emptyText="暂不指定保管人"
            title="选保管人"
            label="保管人"
            testId="master-create-holder"
          />
        </Field>
        <Field label="录入芯片号（选填，可直接刷卡）" error={normUid && !uidOk ? '芯片号应为 4–32 位数字或字母' : null}>
          <ReaderStatusLine message={card.note} className="mb-2" />
          <CardUidInput card={card} canEncoder={canEncoder} invalid={!!normUid && !uidOk} testId="master-create-uid" />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 弹窗：编辑万能卡 ─────────────────────────

function MasterTagEditDialog({ tag, holders, onClose, onDone }: { tag: MasterHandTag; holders: PickablePerson[] | undefined; onClose: () => void; onDone: (msg: string) => void }) {
  const [code, setCode] = useState(tag.code);
  const [name, setName] = useState(tag.name);
  const [holderId, setHolderId] = useState(tag.holderStaffId ? String(tag.holderStaffId) : '');
  const [active, setActive] = useState(tag.active);
  const { busy, error, run } = useSaving();

  const normCode = normalizeMasterTagCode(code);
  const codeOk = MASTER_TAG_CODE_PATTERN.test(normCode);

  const save = async () => {
    if (!codeOk) return;
    await run(async () => {
      await api.put(`/api/frontdesk/master-tags/${tag.id}`, {
        code: normCode,
        name: name.trim(),
        holderStaffId: holderId ? Number(holderId) : null,
        active,
      });
      onDone(`已更新万能卡 ${normCode}`);
    });
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`编辑万能卡 ${tag.code}`}
      description="停用后该万能卡刷卡开锁会被拒绝，并记入独立日志。"
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={save} label="保存修改" disabled={!codeOk} testId="master-edit-submit" />}
    >
      <div className="space-y-4">
        <Field label="万能卡编号" hint={tag.openCount > 0 ? '已有开柜记录，编号不可再改' : '1–16 位字母、数字、短横线或下划线'} error={code && !codeOk ? '编号格式不正确' : null}>
          <Input value={code} disabled={tag.openCount > 0} onChange={(e) => setCode(e.target.value.toUpperCase())} className="num" data-testid="master-edit-code" />
        </Field>
        <Field label="名称 / 用途备注">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} data-testid="master-edit-name" />
        </Field>
        <Field label="保管人">
          <StaffPicker
            value={Number(holderId)}
            people={holders}
            onChange={(id) => setHolderId(id ? String(id) : '')}
            emptyText="未指定保管人"
            title="选保管人"
            label="保管人"
            testId="master-edit-holder"
          />
        </Field>
        <Field label="使用状态">
          <OnOffSwitch ariaLabel="万能卡启停" value={active} onChange={setActive} on="在用" />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 弹窗：录入 / 更换 / 解绑芯片号 ─────────────────────────

function MasterCardUidDialog({ tag, canEncoder, onClose, onDone }: { tag: MasterHandTag; canEncoder: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const card = useCardUid(tag.cardUid ?? '', (uid) => `已读到芯片号 ${uid}，核对后点「确认录入」`, '，核对后点「确认录入」');
  const { uid, note, setNote } = card;
  const [busy, setBusy] = useState(false);

  const normalized = normalizeCardUid(uid);
  const ok = CARD_UID_PATTERN.test(normalized);

  const save = async (cardUid: string | null) => {
    setBusy(true);
    setNote(null);
    try {
      await api.put(`/api/frontdesk/master-tags/${tag.id}/card`, { cardUid });
      onDone(cardUid ? `万能卡 ${tag.code} 已录入芯片号 ${cardUid}` : `万能卡 ${tag.code} 已解绑芯片号`);
    } catch (e) {
      setNote({ tone: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`${tag.cardUid ? '更换' : '录入'}芯片号 · 万能卡 ${tag.code}`}
      description="将万能卡贴近读卡器自动读入，或手输 4–32 位芯片号；芯片号与普通手牌、技师工牌、权限卡全局互斥。"
      footer={
        <DialogActions busy={busy} onCancel={onClose} onConfirm={() => void save(normalized)} label="确认录入" disabled={!ok} testId="master-uid-save">
          {tag.cardUid && (
            <Button variant="ghost" disabled={busy} onClick={() => void save(null)} data-testid="master-uid-unbind">
              解绑芯片号
            </Button>
          )}
          <span className="flex-1" />
        </DialogActions>
      }
    >
      <div className="space-y-3">
        <ReaderStatusLine message={note} />
        <Field label="芯片号" error={uid && !ok ? '芯片号应为 4–32 位数字或字母' : null}>
          <CardUidInput
            card={card}
            canEncoder={canEncoder}
            autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Enter' && ok && !busy) {
                e.preventDefault();
                void save(normalized);
              }
            }}
            invalid={!!uid && !ok}
            testId="master-uid-input"
          />
        </Field>
      </div>
    </Dialog>
  );
}

// ───────────────────────── 弹窗：删除万能卡 ─────────────────────────

function MasterTagDeleteDialog({ tag, onClose, onDone }: { tag: MasterHandTag; onClose: () => void; onDone: (msg: string) => void }) {
  const [sure, setSure] = useState(false);
  const { busy, error, run } = useSaving();

  const remove = () =>
    run(async () => {
      await api.post(`/api/frontdesk/master-tags/${tag.id}/delete`);
      onDone(`已删除万能卡 ${tag.code}`);
    });

  return (
    <Dialog
      open
      onClose={onClose}
      title={`删除万能卡 ${tag.code}`}
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={remove} label="确认删除" danger disabled={!sure} testId="master-delete-confirm" />}
    >
      <div className="space-y-3">
        <ConfirmCheck checked={sure} onChange={setSure} tone="clay">
          确认删除万能卡 <b className="num">{masterTagLabel(tag)}</b>：删除后将停用并释放其芯片号，不可再用于刷开锁柜；历史独立操作日志照旧保留可查。
        </ConfirmCheck>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 弹窗：万能卡刷开全部锁柜 ─────────────────────────

function MasterSwipeOpenDialog({
  initialTag,
  activeTags,
  canPickByTag,
  ctl,
  storeId,
  staffId,
  staffName,
  pendingOps,
  onSettled,
  onPendingMessage,
  onClose,
  onDone,
}: {
  initialTag: MasterHandTag | null;
  activeTags: MasterHandTag[];
  canPickByTag: boolean;
  ctl: LockerControllerInfo | null;
  storeId: number;
  staffId: number;
  staffName: string;
  pendingOps: MasterSwipePending[];
  onSettled: () => void;
  onPendingMessage: (m: { tone: 'success' | 'info' | 'error'; title: string; body?: string }) => void;
  onClose: () => void;
  onDone: (res: MasterTagSwipeResult) => void;
}) {
  const [selectedId, setSelectedId] = useState(initialTag ? String(initialTag.id) : activeTags[0] ? String(activeTags[0].id) : '');
  const [cardUid, setCardUid] = useState(canPickByTag ? (initialTag?.cardUid ?? '') : '');
  const [lockerCode, setLockerCode] = useState('');
  const [lockerKind, setLockerKind] = useState<LockerLockKind>('clothes');
  const [reason, setReason] = useState<string>(MASTER_TAG_OPEN_REASONS[0]);
  const [note, setNote] = useState<CardMessage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useCardReader(true, {
    onCard: (card) => {
      const uid = normalizeCardUid(card);
      setCardUid(uid);
      const matched = canPickByTag ? activeTags.find((t) => t.cardUid === uid) : undefined;
      if (matched) {
        setSelectedId(String(matched.id));
        setNote({ tone: 'ok', text: `已识别万能卡 ${masterTagLabel(matched)}（芯片号 ${uid}）` });
      } else {
        setNote({ tone: 'warn', text: `已读到芯片号 ${maskMasterCardUid(uid) ?? uid}（提交时由服务端核对万能卡权限）` });
      }
    },
    onReadError: (text) => setNote({ tone: 'error', text }),
  });

  const normUid = cardUid.trim() ? normalizeCardUid(cardUid) : null;
  const uidValid = normUid !== null && CARD_UID_PATTERN.test(normUid);
  const normLocker = lockerCode.trim().toUpperCase();
  const willHwActuate = (lockerKind === 'clothes' && !!ctl?.canOpen) || (lockerKind === 'phone' && !!ctl?.canSelect);
  const hwBlockedForClerk = !canPickByTag && willHwActuate;
  const hasPending = pendingOps.length > 0;
  const canSubmit = !hasPending && !hwBlockedForClerk && normLocker.length > 0 && (uidValid || (canPickByTag && !!selectedId));

  const submit = async () => {
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const matched =
        (canPickByTag && normUid ? activeTags.find((t) => t.cardUid === normUid) : undefined) ??
        (canPickByTag && selectedId ? activeTags.find((t) => String(t.id) === selectedId) : undefined) ??
        (canPickByTag ? initialTag : null);
      const masterTagId = matched?.id ?? (canPickByTag && selectedId ? Number(selectedId) : null);
      const masterLabel = matched ? masterTagLabel(matched) : normUid ? `芯片 ${maskMasterCardUid(normUid) ?? '****'}` : '万能卡';
      const outcome = await startMasterSwipe({
        storeId,
        staffId,
        staffName,
        masterTagId,
        masterLabel,
        cardUid: uidValid ? normUid : null,
        lockerCode: normLocker,
        lockerKind,
        source: uidValid ? 'reader' : 'web',
        reason: reason.trim(),
      });
      if (outcome.outcome === 'settled') {
        onDone(outcome.result);
      } else {
        setError(outcome.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="万能卡刷开锁柜"
      description="万能卡权限可开启全店全部锁柜（男宾 / 女宾普通柜、VIP 柜、手机柜及其他柜），操作后实时写入万能卡独立操作日志。"
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={submit} label="确认刷开并记录" disabled={!canSubmit} testId="master-open-submit" />}
    >
      <div className="space-y-4" data-testid="master-swipe-open-dialog">
        {hasPending && <MasterSwipePendingBanner list={pendingOps} staffId={staffId} canManage={canPickByTag} compact onSettled={onSettled} onMessage={onPendingMessage} />}
        {hwBlockedForClerk && (
          <Notice tone="warning" title={NEED_TAGS}>
            当前门店已接联网柜锁控制器，经网页触发硬件开柜{NEED_TAGS}（店主在后台「岗位权限」里给）；现场可直接在柜锁终端刷实体万能卡。
          </Notice>
        )}
        <ReaderStatusLine message={note} />
        <Field label="万能卡芯片号（刷卡自动填入）" hint={canPickByTag ? '刷万能卡或手输芯片号；未刷卡时也可在下方直接选万能卡代开' : '请直接刷万能卡或输入其芯片号'}>
          <Input value={cardUid} onChange={(e) => setCardUid(e.target.value)} placeholder="刷万能卡自动读取，或手输芯片号" className="num" data-testid="master-open-uid" />
        </Field>
        {canPickByTag && activeTags.length > 0 && (
          <Field label="或选择在用万能卡">
            <Select
              value={selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
                const t = activeTags.find((x) => String(x.id) === e.target.value);
                if (t?.cardUid) setCardUid(t.cardUid);
              }}
              data-testid="master-open-select"
            >
              <option value="">请选择万能卡</option>
              {optionList(activeTags, (t) => [String(t.id), `${masterTagLabel(t)}${t.cardUid ? ` · 芯片 ${t.cardUid}` : '（未录芯片）'}`])}
            </Select>
          </Field>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="锁柜类型">
            <Select value={lockerKind} onChange={(e) => setLockerKind(e.target.value as LockerLockKind)} data-testid="master-open-kind">
              {optionList(LOCKER_LOCK_KINDS, (k) => [k, LOCKER_LOCK_KIND_LABELS[k]])}
            </Select>
          </Field>
          <Field label="目标锁柜号">
            <Input autoFocus value={lockerCode} onChange={(e) => setLockerCode(e.target.value.toUpperCase())} placeholder="如 A001、V001、P003" className="num" data-testid="master-open-locker" />
          </Field>
        </div>
        <Field label="开柜原因">
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {MASTER_TAG_OPEN_REASONS.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setReason(opt)}
                className={cn(
                  'tap relative rounded-full border px-2.5 py-1 text-[12px] font-semibold',
                  reason === opt ? 'border-pine bg-pine-soft text-pine' : 'border-line bg-paper text-ink-2 hover:border-line-strong',
                )}
              >
                {opt}
              </button>
            ))}
          </div>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="填写开柜说明" data-testid="master-open-reason" />
        </Field>
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}
