// 技师漏起钟钟单后台补录时长（店主 2026-12-22 拍板方案 B，迁移 1074–1075）：
//   · 收银结账自动收尾未上钟钟单时仍记 0 分钟以防漏打卡乱算提成；
//   · 事后由有「技师提成绩效」（technician.performance）权限的管理人员在此查出原始 0 分钟的已结束钟单，
//     填写核实原因并审批补录服务分钟数；只追加留痕，全口径提成与反结账冲回统一按最新补录时长实时重算。
//   · 到点忘了点下钟、多出「下钟超时分钟数」以上的，也在这里把时长改小（店主 2027-01-02，JD2）：只能改小、不低于计划；
//     走同一个接口、同一套操作编号与留痕，所以和补录共用下面的弹窗与「结果待确认」。
//   · 结果待确认（AGENTS.md）：提交前将操作编号与原请求写入 localStorage 并读回核对（存不了则不发）；
//     超时、断网、5xx 或回包中断时保留本机记录（关窗、刷新不丢），只允许查回结果或原样重提，绝不换新编号重复审批。

import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock } from 'lucide-react';
import {
  DURATION_ADJUST_LIST_MAX,
  DURATION_ADJUST_MAX_MINUTES,
  DURATION_ADJUST_MIN_MINUTES,
  DURATION_ADJUST_REASON_MAX,
  DURATION_ADJUST_REASON_MIN,
  overrunAdjustRange,
  type DurationAdjustLookup,
  type DurationAdjustRecord,
  type ZeroMinuteSessionRow,
  type ZeroMinuteSessionsView,
} from '@shared/technician-duration-adjust';
import { COMMISSION_OVERRUN_MINUTES } from '@shared/clockroom';
import { CALL_TYPE_LABELS } from '@shared/technicians';
import { api, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { PENDING_NOT_SENT } from '../../lib/pendingStorage';
import { createLocalList } from '../../lib/localList';
import { formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Skeleton, Textarea } from '../../components/ui';

interface PendingDurationAdjust {
  clientKey: string;
  sessionId: number;
  sessionNo: string;
  techNo: string;
  techName: string;
  adjustedMinutes: number;
  reason: string;
  createdAt: string;
}

const STORAGE_KEY = 'yuzu.techDurationAdjust.pending.v1';

const { readAll: readPendingList, persist: persistPendingList } = createLocalList(STORAGE_KEY, (v): v is PendingDurationAdjust => {
  const x = v as PendingDurationAdjust;
  return !!x && typeof x === 'object' && typeof x.clientKey === 'string' && typeof x.sessionId === 'number' && typeof x.adjustedMinutes === 'number' && typeof x.reason === 'string';
});

/** 发请求以前存进本机并读回核对：存储已满或被禁用时返回 false，调用方不得发出请求 */
function savePendingOp(op: PendingDurationAdjust): boolean {
  const list = readPendingList();
  if (list.some((x) => x.clientKey === op.clientKey)) return true;
  return persistPendingList([...list, op]);
}

/** 下钟超时的（有真实计时）是改小，漏起钟的（原始 0 分钟）是补录 */
const isOverrun = (r: ZeroMinuteSessionRow) => r.originalMinutes > 0;

function removePendingOp(clientKey: string) {
  const list = readPendingList();
  if (!list.some((x) => x.clientKey === clientKey)) return;
  persistPendingList(list.filter((x) => x.clientKey !== clientKey));
}

export function DurationAdjustPanel({ from, to, enabled, onAdjusted }: { from: string; to: string; enabled: boolean; onAdjusted: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ['technician-admin', 'duration-adjustments', from, to],
    queryFn: () => api.get<ZeroMinuteSessionsView>(`/api/technician-admin/duration-adjustments?from=${from}&to=${to}`),
    enabled,
  });
  const [target, setTarget] = useState<ZeroMinuteSessionRow | null>(null);
  const [pendingList, setPendingList] = useState<PendingDurationAdjust[]>(() => readPendingList());
  const [busyKey, setBusyKey] = useState('');

  const syncPending = () => setPendingList(readPendingList());

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) setPendingList(readPendingList());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  if (!enabled) return null;
  const rows = q.data?.rows ?? [];
  const overrunRows = q.data?.overrunRows ?? [];
  const pendingCount = rows.filter((r) => !r.latestAdjustment).length;
  const pendingBySession = new Map(pendingList.map((p) => [p.sessionId, p]));

  const refreshAll = () => {
    syncPending();
    void qc.invalidateQueries({ queryKey: ['technician-admin', 'duration-adjustments'] });
    onAdjusted();
  };

  const lookupPending = async (p: PendingDurationAdjust) => {
    setBusyKey(`lookup-${p.clientKey}`);
    try {
      const res = await api.get<DurationAdjustLookup>(`/api/technician-admin/duration-adjustments/lookup?clientKey=${encodeURIComponent(p.clientKey)}`);
      if (res.found && res.record) {
        removePendingOp(p.clientKey);
        toast({
          tone: 'success',
          title: `已查回：${p.sessionNo} 已按 ${res.record.adjustedMinutes} 分钟算`,
          body: '这一笔已经生效，不用再提交。',
        });
        refreshAll();
      } else {
        toast({
          tone: 'info',
          title: '暂未查到已生效记录',
          body: `${p.sessionNo} 可能尚未送达或仍在处理中；如需继续请点「原样重提」（使用同一操作编号，不会重复入账）。`,
        });
      }
    } catch (e) {
      toast({ tone: 'error', title: '查询结果失败', body: errorMessage(e) });
    } finally {
      setBusyKey('');
    }
  };

  const replayPending = async (p: PendingDurationAdjust) => {
    setBusyKey(`replay-${p.clientKey}`);
    try {
      // 重提绝不用 notSentAsRejection：原请求可能已在服务端生效，必须保留本机记录直到成功或查回确认
      const saved = await api.post<DurationAdjustRecord>('/api/technician-admin/duration-adjustments', {
        clientKey: p.clientKey,
        sessionId: p.sessionId,
        adjustedMinutes: p.adjustedMinutes,
        reason: p.reason,
      });
      removePendingOp(p.clientKey);
      toast({
        tone: 'success',
        title: `已按 ${saved.adjustedMinutes} 分钟算`,
        body: `${p.sessionNo}（${p.techNo} 号 ${p.techName}）提成与绩效已实时重算`,
      });
      refreshAll();
    } catch (e) {
      toast({
        tone: 'error',
        title: '原样重提未返回成功（结果仍待确认）',
        body: `${errorMessage(e)}。请先点「查询结果」核实原操作编号是否已生效。`,
      });
    } finally {
      setBusyKey('');
    }
  };

  const columns: DataColumn<ZeroMinuteSessionRow>[] = [
    {
      key: 'session',
      header: '钟单 / 账单',
      cell: (r) => (
        <div>
          <span className="num font-bold text-ink">{r.sessionNo}</span>
          <span className="ml-1.5 text-[12px] text-ink-3">{r.businessDate}</span>
          <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[12px] text-ink-3">
            <span>手牌 {r.tagCode}</span>
            {r.settled ? <Badge tone="pine">已结账 {r.checkoutNo}</Badge> : <Badge tone="yuzu">待结账</Badge>}
          </div>
        </div>
      ),
    },
    {
      key: 'tech',
      header: '技师',
      cell: (r) => (
        <span className="whitespace-nowrap">
          <span className="num font-bold">{r.techNo}</span> <span className="font-semibold">{r.techName}</span>
        </span>
      ),
    },
    {
      key: 'item',
      header: '项目与计划时长',
      cell: (r) => (
        <div>
          <span className="font-semibold text-ink">{r.itemName}</span>
          <div className="text-[12px] text-ink-3">
            {CALL_TYPE_LABELS[r.callType]} · {r.clocks} 钟 · 计划 {r.plannedMinutes} 分钟 · 结束 {formatDateTime(r.endedAt)}
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: '时长状态',
      cell: (r) =>
        pendingBySession.has(r.sessionId) ? (
          <div>
            <Badge tone="ember">结果待确认</Badge>
            <div className="mt-0.5 text-[12px] text-ink-2">待核对时长 {pendingBySession.get(r.sessionId)!.adjustedMinutes} 分钟 · 请先查回或原样重提</div>
          </div>
        ) : r.latestAdjustment ? (
          <div>
            <Badge tone="pine">
              {isOverrun(r) ? `实际 ${r.originalMinutes} 分钟，已改为` : '已补录'} {r.latestAdjustment.adjustedMinutes} 分钟
            </Badge>
            {r.adjustmentCount > 1 && <span className="ml-1 text-[12px] text-ink-3">（共 {r.adjustmentCount} 次，以最新为准）</span>}
            <div className="mt-0.5 text-[12px] text-ink-2">
              {r.latestAdjustment.reason}
              <span className="ml-1.5 text-ink-3">
                · {r.latestAdjustment.adjustedByName ?? '管理员'} {formatDateTime(r.latestAdjustment.createdAt)}
              </span>
            </div>
          </div>
        ) : isOverrun(r) ? (
          <div>
            <Badge tone="yuzu">实际 {r.originalMinutes} 分钟</Badge>
            <div className="mt-0.5 text-[12px] text-ink-3">比计划多 {r.originalMinutes - r.plannedMinutes} 分钟</div>
          </div>
        ) : (
          <div>
            <Badge tone="ember">未补录（0 分钟）</Badge>
            <div className="mt-0.5 text-[12px] text-ink-3">按分钟计提时当前提成为 ¥0.00</div>
          </div>
        ),
    },
    {
      key: 'action',
      header: '操作',
      align: 'right',
      cell: (r) => {
        const hasPending = pendingBySession.has(r.sessionId);
        return (
          <Button
            size="sm"
            variant={hasPending ? 'accent' : r.latestAdjustment || isOverrun(r) ? 'secondary' : 'primary'}
            onClick={() => setTarget(r)}
            data-testid={`duration-adjust-btn-${r.sessionId}`}
          >
            {hasPending ? '核对待确认' : isOverrun(r) ? (r.latestAdjustment ? '重新改' : '改小时长') : r.latestAdjustment ? '重新补录' : '补录时长'}
          </Button>
        );
      },
    },
  ];

  return (
    <Card className="p-5" data-testid="duration-adjust-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Clock className="size-4 text-pine" aria-hidden />
          <h3 className="text-[15px] font-bold text-ink">漏起钟补录时长</h3>
          {rows.length > 0 && <Badge tone={pendingCount > 0 ? 'ember' : 'pine'}>{pendingCount > 0 ? `待补录 ${pendingCount} 单 / 共 ${rows.length} 单` : `共 ${rows.length} 单已补录`}</Badge>}
        </div>
        <span className="text-[12.5px] text-ink-3">收银直接结账自动收尾的 0 分钟钟单可在此审批补录时长，全口径提成与反结账冲回实时生效</span>
      </div>

      {pendingList.length > 0 && (
        <Notice tone="warning" className="mt-3" title={`有 ${pendingList.length} 笔时长补录「结果待确认」`} data-testid="duration-adjust-pending">
          <p className="mb-2">上一次提交超时、断网或回包中断，原操作编号与内容已保存在本机。请先「查询结果」或「原样重提」，切勿另起新单重复提交：</p>
          <ul className="space-y-2">
            {pendingList.map((p) => (
              <li key={p.clientKey} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-card px-3 py-2 text-[12.5px]">
                <div className="text-ink">
                  <b>{p.sessionNo}</b>（{p.techNo} 号 {p.techName}）· 改为 <b>{p.adjustedMinutes} 分钟</b> · {p.reason}
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="secondary" loading={busyKey === `lookup-${p.clientKey}`} disabled={!!busyKey} onClick={() => void lookupPending(p)}>
                    查询结果
                  </Button>
                  <Button size="sm" variant="primary" loading={busyKey === `replay-${p.clientKey}`} disabled={!!busyKey} onClick={() => void replayPending(p)}>
                    原样重提
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Notice>
      )}

      {q.isPending ? (
        <Skeleton className="mt-3 h-24" />
      ) : q.isError && !q.data ? (
        <div className="mt-3">
          <LoadFailed title="漏起钟钟单没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
        </div>
      ) : rows.length === 0 ? (
        <p className="mt-3 text-[13px] text-ink-3" data-testid="duration-adjust-empty">
          当前时段没有原始 0 分钟的已结束钟单。
        </p>
      ) : (
        <DataTable
          className="mt-3"
          tableClassName="min-w-[820px]"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.sessionId}
          rowTestId={(r) => `duration-adjust-row-${r.sessionId}`}
          testId="duration-adjust-table"
        />
      )}

      {overrunRows.length > 0 && (
        <div className="mt-5 border-t border-line pt-4" data-testid="duration-overrun">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[15px] font-bold text-ink">超时钟单改小时长</h3>
              <Badge>{overrunRows.length >= DURATION_ADJUST_LIST_MAX ? `只列最近 ${DURATION_ADJUST_LIST_MAX} 单，缩短日期看更早的` : `共 ${overrunRows.length} 单`}</Badge>
            </div>
            <span className="text-[12.5px] text-ink-3">比计划多做 {q.data?.overrunMinutes} 分钟以上的列在这里；到点忘了点下钟的，核实后改成真正做了的分钟</span>
          </div>
          <DataTable
            className="mt-3"
            tableClassName="min-w-[820px]"
            columns={columns}
            rows={overrunRows}
            rowKey={(r) => r.sessionId}
            rowTestId={(r) => `duration-overrun-row-${r.sessionId}`}
            testId="duration-overrun-table"
          />
        </div>
      )}

      {target && (
        <AdjustDialog
          row={target}
          pending={pendingBySession.get(target.sessionId) ?? null}
          onClose={() => setTarget(null)}
          onPendingChange={syncPending}
          onDone={() => {
            setTarget(null);
            refreshAll();
          }}
        />
      )}
    </Card>
  );
}

function AdjustDialog({
  row,
  pending,
  onClose,
  onPendingChange,
  onDone,
}: {
  row: ZeroMinuteSessionRow;
  pending: PendingDurationAdjust | null;
  onClose: () => void;
  onPendingChange: () => void;
  onDone: () => void;
}) {
  const toast = useToast();
  const [draftKey, setDraftKey] = useState(() => uuid());
  const [minutesText, setMinutesText] = useState(() => String(pending?.adjustedMinutes ?? row.latestAdjustment?.adjustedMinutes ?? Math.max(DURATION_ADJUST_MIN_MINUTES, row.plannedMinutes)));
  const [reason, setReason] = useState(() => pending?.reason ?? '');
  const [busy, setBusy] = useState<'submit' | 'lookup' | 'replay' | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'warning'; text: string } | null>(null);

  const locked = pending !== null;
  const shownMinutes = locked ? String(pending.adjustedMinutes) : minutesText;
  const shownReason = locked ? pending.reason : reason;
  const mins = Number(shownMinutes);
  const overrun = isOverrun(row);
  const range = overrun ? overrunAdjustRange(row, row.latestAdjustment !== null) : { min: DURATION_ADJUST_MIN_MINUTES, max: DURATION_ADJUST_MAX_MINUTES };
  const word = overrun ? '改时长' : '补录';
  const minsOk = Number.isInteger(mins) && mins >= range.min && mins <= range.max;
  const trimmed = shownReason.trim();
  const reasonOk = trimmed.length >= DURATION_ADJUST_REASON_MIN && trimmed.length <= DURATION_ADJUST_REASON_MAX;

  const submitFresh = async () => {
    if (!minsOk || !reasonOk || locked) return;
    setNotice(null);
    const op: PendingDurationAdjust = {
      clientKey: draftKey,
      sessionId: row.sessionId,
      sessionNo: row.sessionNo,
      techNo: row.techNo,
      techName: row.techName,
      adjustedMinutes: mins,
      reason: trimmed,
      createdAt: new Date().toISOString(),
    };
    // 发送前先写入 localStorage 并读回核对，保存失败则绝不发出请求
    if (!savePendingOp(op)) {
      setNotice({
        tone: 'error',
        text: PENDING_NOT_SENT,
      });
      return;
    }
    onPendingChange();
    setBusy('submit');
    try {
      const saved = await api.post<DurationAdjustRecord>('/api/technician-admin/duration-adjustments', {
        clientKey: op.clientKey,
        sessionId: op.sessionId,
        adjustedMinutes: op.adjustedMinutes,
        reason: op.reason,
      });
      removePendingOp(op.clientKey);
      toast({
        tone: 'success',
        title: `已按 ${saved.adjustedMinutes} 分钟算`,
        body: `${row.sessionNo}（${row.techNo} 号 ${row.techName}）提成与绩效已实时重算`,
      });
      onDone();
    } catch (e) {
      // 首次提交若为离线未发或服务端明确拒绝（4xx / OVERLOADED），可安全清除本机记录并允许修改
      const checked = notSentAsRejection(e);
      if (isRejected(checked)) {
        removePendingOp(op.clientKey);
        onPendingChange();
        setDraftKey(uuid());
        setNotice({ tone: 'error', text: errorMessage(checked) });
      } else {
        // 超时、断网、5xx：保留本机持久化的原操作编号与请求体，锁定表单供查回或原样重提
        setNotice({
          tone: 'warning',
          text: `结果待确认：${errorMessage(e)}。原操作编号与填写的内容已保存，关窗或刷新不丢失，请点「查询结果」或「原样重提」。`,
        });
      }
    } finally {
      setBusy(null);
    }
  };

  const lookupCurrent = async () => {
    if (!pending) return;
    setBusy('lookup');
    setNotice(null);
    try {
      const res = await api.get<DurationAdjustLookup>(`/api/technician-admin/duration-adjustments/lookup?clientKey=${encodeURIComponent(pending.clientKey)}`);
      if (res.found && res.record) {
        removePendingOp(pending.clientKey);
        toast({
          tone: 'success',
          title: `已查回：${row.sessionNo} 已按 ${res.record.adjustedMinutes} 分钟算`,
          body: '这一笔已经生效，不用再提交。',
        });
        onDone();
      } else {
        setNotice({
          tone: 'warning',
          text: '服务端暂未查到该操作编号已生效记录（可能尚未送达或仍在处理），可点「原样重提」使用同一操作编号安全重试。',
        });
      }
    } catch (e) {
      setNotice({ tone: 'error', text: `查询结果失败：${errorMessage(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const replayCurrent = async () => {
    if (!pending) return;
    setBusy('replay');
    setNotice(null);
    try {
      // 重提不用 notSentAsRejection，严格保留原记录直到返回成功或查回确认
      const saved = await api.post<DurationAdjustRecord>('/api/technician-admin/duration-adjustments', {
        clientKey: pending.clientKey,
        sessionId: pending.sessionId,
        adjustedMinutes: pending.adjustedMinutes,
        reason: pending.reason,
      });
      removePendingOp(pending.clientKey);
      toast({
        tone: 'success',
        title: `已按 ${saved.adjustedMinutes} 分钟算`,
        body: `${row.sessionNo}（${row.techNo} 号 ${row.techName}）提成与绩效已实时重算`,
      });
      onDone();
    } catch (e) {
      setNotice({
        tone: 'warning',
        text: `原样重提未返回成功（结果仍待确认）：${errorMessage(e)}。请先点「查询结果」核实是否已生效。`,
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={locked ? `核对待确认${word} · ${row.sessionNo}` : `${overrun ? '改小时长' : '补录时长'} · ${row.sessionNo}`}
      description={`${row.techNo} 号 ${row.techName} · ${row.itemName}（计划 ${row.plannedMinutes} 分钟，原始实际 ${row.originalMinutes} 分钟）`}
      footer={
        locked ? (
          <>
            <Button variant="ghost" onClick={onClose} disabled={!!busy}>
              稍后处理
            </Button>
            <Button variant="secondary" loading={busy === 'lookup'} disabled={!!busy} onClick={() => void lookupCurrent()} data-testid="duration-adjust-lookup">
              查询结果
            </Button>
            <Button variant="primary" loading={busy === 'replay'} disabled={!!busy} onClick={() => void replayCurrent()} data-testid="duration-adjust-replay">
              原样重提
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={!!busy}>
              取消
            </Button>
            <Button variant="primary" loading={busy === 'submit'} disabled={!minsOk || !reasonOk || !!busy} onClick={() => void submitFresh()} data-testid="duration-adjust-submit">
              {overrun ? '确认改小' : '确认补录'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {locked ? (
          <Notice tone="warning" title={`该钟单有一笔「结果待确认」的${word}`}>
            原操作编号与填写的内容已保存在本机，表单已锁定以防止改写参数或换号重提。请先点「查询结果」，未查到再点「原样重提」。
          </Notice>
        ) : overrun ? (
          <Notice tone="info" title="只改算提成用的分钟，不动上钟、下钟时间，也不动客人的账">
            提成规则重新保存过以后结的账，按分钟的本来就最多算到计划 + {COMMISSION_OVERRUN_MINUTES} 分钟，改得比这更少提成才会变。已经拉进 OA
            工资表的，改完要到工资表重新拉取一次；扩钟已经确认过金额的，到「扩钟提成」重新确认一次。
          </Notice>
        ) : (
          <Notice tone="info" title="只追加审批留痕，不改写原始钟单起止时间">
            提交前会先在本机保存操作编号与原请求；提交后全口径提成与反结账冲回都会按最新一条补录分钟实时计算。
          </Notice>
        )}
        {notice && <Notice tone={notice.tone} title={notice.text} />}
        <Field
          label={overrun ? '真正做了多久（分钟）' : '补录服务时长（分钟）'}
          hint={overrun ? `只能改小，也不能低于计划：填 ${range.min} 至 ${range.max} 之间的整数分钟` : `填写 ${range.min} 至 ${range.max} 之间的整数分钟；本项目计划时长为 ${row.plannedMinutes} 分钟`}
        >
          <Input
            type="number"
            inputMode="numeric"
            min={range.min}
            max={range.max}
            step={1}
            disabled={locked}
            value={shownMinutes}
            onChange={(e) => setMinutesText(e.target.value)}
            data-testid="duration-adjust-minutes"
          />
        </Field>
        <Field label={`${overrun ? '改小' : '补录'}原因（必填）`} hint={`${DURATION_ADJUST_REASON_MIN}–${DURATION_ADJUST_REASON_MAX} 个字，写入审计与补录流水`}>
          <Textarea
            disabled={locked}
            value={shownReason}
            maxLength={DURATION_ADJUST_REASON_MAX}
            placeholder={overrun ? '例如：60 分钟做完就走了，忘了点下钟，已与当班经理核实' : '例如：客人已完整体验 60 分钟，技师忘刷手牌起钟，已与当班经理核实'}
            onChange={(e) => setReason(e.target.value)}
            data-testid="duration-adjust-reason"
          />
        </Field>
      </div>
    </Dialog>
  );
}
