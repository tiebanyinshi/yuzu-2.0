// OA-07 后台「考勤设置 → 人脸审核」（docs/OA.md 第 10 节，hr.attendance）：待审核的一份份看 3 张照片，通过或退回（写原因）；
// 已通过的可以停用（写原因）。只列这家门店的员工。审核结果服务端发站内通知、记审计。
// 审核带操作编号、先记在本机再发（sendErpOp）：没收到结果的在页面上方查回、原样重提或确认作废，确认前不让再审核。
// 列表每页 50 份、可按姓名或登录名找（已通过的会越来越多，不能只看最近的）。
// 人脸 2.0（8.3.85）：上方是本机模型的状态与刷脸规则（试运行只记录 / 对不上就拦、比对门槛）；每份录入显示三张的质量与相似度，
// 旧流程录的（没有特征）标出来。
// 批量（店主 2026-12-08）：待审核的每份前面能勾选，「通过选中的」「退回选中的」（同一个原因，员工在员工小程序「人脸录入」看到、重新录入）、
// 「一键全部通过」（已加载出来的这些）。有问题的（旧流程、没量质量、有一张不合格、三张相似度低于 0.6）标「要先看照片」、不进全选；
// 批量通过时它们单独列出，勾了「看过照片」才一起通过。一次批量是一个操作编号（oa_face_review_batch），结果待确认同单份。

import { useState, type ReactNode } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CheckCheck, Undo2, X } from 'lucide-react';
import { FACE_BATCH_MAX, FACE_PHOTO_LABELS, faceReviewFlag, type FaceEnrollment, type FaceEnrollmentPage, type FaceReviewBatchSaved, type FaceReviewSaved, type FaceServiceStatus } from '@shared/oa';
import { FACE_THRESHOLD_MAX, FACE_THRESHOLD_MIN, type FaceRules } from '@shared/oa-face';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useReasons, useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Field, Input, Notice, Segmented, Skeleton } from '../../components/ui';

type Tab = 'pending' | 'approved';
type Decision = 'approve' | 'reject' | 'revoke';
type BatchAsk = { kind: 'approve'; all: boolean } | { kind: 'reject' };
const REVIEW_TYPES = ['oa_face_review', 'oa_face_review_batch'] as const;

const FACE_MODE_TITLE: Record<FaceServiceStatus['mode'], string> = {
  mock: '人脸比对：开发/测试模拟模式',
  unconfigured: '人脸比对：没开（兜底人工核对）',
  local: '人脸比对：本机模型（照片不出门店服务器）',
};
const ENGINE_STATE: Record<NonNullable<FaceServiceStatus['engine']>['state'], string> = {
  idle: '模型没加载（有人刷脸时再加载）',
  loading: '模型加载中',
  ready: '模型加载着',
  missing: '模型文件缺了',
  mock: '模拟',
};

export function FaceReviewTab() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('pending');
  const [search, setSearch] = useState('');
  const [term, setTerm] = useState('');
  const statusQ = useQuery({ queryKey: ['oa', 'face-service-status'], queryFn: () => api.get<FaceServiceStatus>('/api/oa/face/status') });
  const q = useInfiniteQuery({
    queryKey: ['oa', 'face-enrollments', tab, term],
    queryFn: ({ pageParam }) => api.get<FaceEnrollmentPage>(`/api/oa/face/enrollments?status=${tab}${term ? `&q=${encodeURIComponent(term)}` : ''}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const [asking, setAsking] = useState<{ row: FaceEnrollment; decision: Exclude<Decision, 'approve'> } | null>(null);
  const { busy, decide, decideBatch, blocked } = useDecide();
  // 批量：勾选的录入（只在待审核里）；换页签、换搜索词时清空
  const [selected, setSelected] = useState<ReadonlySet<number>>(new Set());
  const [batchAsk, setBatchAsk] = useState<BatchAsk | null>(null);
  const pendingRows = tab === 'pending' ? rows : [];
  const selectedRows = pendingRows.filter((r) => selected.has(r.id));
  const toggle = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const rejectReasons = useReasons('faceRejectReasons');
  const revokeReasons = useReasons('faceRevokeReasons');
  const svc = statusQ.data;
  return (
    <Card className="p-5" data-testid="att-faces">
      {svc && (
        <Notice tone={svc.mode === 'local' ? 'success' : 'info'} title={FACE_MODE_TITLE[svc.mode]} className="mb-4" data-testid="face-service-status">
          {svc.note}
          {svc.engine && svc.mode === 'local' && (
            <span className="mt-1 block text-[12px]">
              {ENGINE_STATE[svc.engine.state]}
              {svc.engine.lastLoadMs !== null ? `；上次加载用了 ${(svc.engine.lastLoadMs / 1000).toFixed(1)} 秒` : ''}
              {svc.engine.lastError ? `；最近的问题：${svc.engine.lastError}` : ''}
            </span>
          )}
        </Notice>
      )}
      {svc && <FaceRulesForm rules={svc.rules} />}
      <ErpPendingPanel types={REVIEW_TYPES} className="mb-4 space-y-2" onFound={() => void qc.invalidateQueries({ queryKey: ['oa', 'face-enrollments'] })} />
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<Tab>
          value={tab}
          onChange={(v) => {
            setTab(v);
            setSelected(new Set());
          }}
          ariaLabel="人脸录入"
          options={[
            { value: 'pending', label: '待审核' },
            { value: 'approved', label: '已通过' },
          ]}
        />
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            setTerm(search.trim());
            setSelected(new Set());
          }}
        >
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="姓名或登录名" fullWidth={false} className="w-40" aria-label="找员工" data-testid="face-search" />
          <Button type="submit" variant="ghost" size="sm">
            找
          </Button>
        </form>
      </div>
      {pendingRows.length > 0 && (
        <BatchBar
          rows={pendingRows}
          selected={selectedRows}
          disabled={busy || blocked}
          onSelectClean={(on) => setSelected(on ? new Set(pendingRows.filter((r) => !faceReviewFlag(r)).map((r) => r.id)) : new Set())}
          onClear={() => setSelected(new Set())}
          onApprove={() => setBatchAsk({ kind: 'approve', all: false })}
          onApproveAll={() => setBatchAsk({ kind: 'approve', all: true })}
          onReject={() => setBatchAsk({ kind: 'reject' })}
        />
      )}
      {blocked && (
        <Notice tone="warning" className="mt-3">
          上一次审核结果待确认：请先在上方查回、按原内容重新提交或作废，再审核。
        </Notice>
      )}
      <div className="mt-4">
        {q.isPending ? (
          <Skeleton className="h-40" />
        ) : q.isError && !q.data ? (
          <LoadFailed title="人脸录入没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
        ) : rows.length === 0 ? (
          <EmptyState title={term ? '没有找到' : tab === 'pending' ? '没有待审核的人脸录入' : '还没有已通过的人脸录入'} />
        ) : (
          <ul className="space-y-3">
            {rows.map((row) => (
              <li
                key={row.id}
                className={`flex gap-3 rounded-lg border p-4 ${selected.has(row.id) && tab === 'pending' ? 'border-pine bg-pine-tint' : faceReviewFlag(row) && tab === 'pending' ? 'border-ember-soft' : 'border-line'}`}
                data-testid={`face-row-${row.staffId}`}
              >
                {tab === 'pending' && (
                  <label className="tap relative -mt-2 -ml-2 flex size-11 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      className="size-5 accent-[var(--color-pine)]"
                      aria-label={`选中${row.staffName}`}
                      checked={selected.has(row.id)}
                      onChange={() => toggle(row.id)}
                      data-testid={`face-select-${row.staffId}`}
                    />
                  </label>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-semibold text-ink">{row.staffName}</span>
                      {tab === 'pending' && faceReviewFlag(row) && (
                        <span data-testid={`face-flag-${row.staffId}`}>
                          <Badge tone="ember">要先看照片</Badge>
                        </span>
                      )}
                      <span className="ml-2 text-[13px] text-ink-3">提交于 {formatDateTime(row.submittedAt)}</span>
                      {row.reviewerName && <span className="ml-2 text-[13px] text-ink-3">· {row.reviewerName} 审核</span>}
                    </p>
                    <div className="flex gap-2">
                      {tab === 'pending' ? (
                        <>
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<X className="size-4" />}
                            disabled={busy}
                            onClick={() => setAsking({ row, decision: 'reject' })}
                            data-testid={`face-reject-${row.staffId}`}
                          >
                            退回
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            icon={<Check className="size-4" />}
                            loading={busy}
                            disabled={blocked}
                            onClick={() => void decide(row, 'approve')}
                            data-testid={`face-approve-${row.staffId}`}
                          >
                            通过
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={<Undo2 className="size-4" />}
                          disabled={busy}
                          onClick={() => setAsking({ row, decision: 'revoke' })}
                          data-testid={`face-revoke-${row.staffId}`}
                        >
                          停用
                        </Button>
                      )}
                    </div>
                  </div>
                  {tab === 'pending' && faceReviewFlag(row) && <p className="mt-2 text-[12px] text-ember-deep">批量通过前请先看照片：{faceReviewFlag(row)}</p>}
                  <FaceQualityLine row={row} />
                  <div className="mt-3 grid max-w-md grid-cols-3 gap-2">
                    {row.photos.map((p, i) => {
                      const qy = row.quality?.photos[i];
                      return (
                        <a key={p.id} href={p.url} target="_blank" rel="noreferrer" className="block">
                          <img src={p.thumbUrl ?? p.url} alt={FACE_PHOTO_LABELS[i] ?? '人脸'} className="aspect-square w-full rounded-md object-cover" />
                          <span className="mt-1 block text-center text-[12px] text-ink-3">{FACE_PHOTO_LABELS[i] ?? ''}</span>
                          {qy && <span className={`block text-center text-[12px] ${qy.ok ? 'text-pine' : 'text-clay'}`}>{qy.ok ? `清晰度 ${qy.sharpness}` : qy.issues.join('、')}</span>}
                        </a>
                      );
                    })}
                    {row.photos.length === 0 && <p className="col-span-3 text-[12px] text-ink-3">照片已按保留期删掉（审核通过 30 天后只留加密的人脸特征）</p>}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {q.hasNextPage && (
          <Button variant="ghost" className="mt-3" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} data-testid="face-more">
            更早的
          </Button>
        )}
      </div>
      <ReasonDialog
        open={!!asking}
        title={asking ? `${asking.decision === 'revoke' ? '停用' : '退回'}${asking.row.staffName}的人脸录入` : ''}
        description={asking?.decision === 'revoke' ? '停用以后，考勤组要人脸的打不了卡，要重新录入、审核。' : '员工会收到通知，看到原因后重新录入。'}
        confirmLabel={asking?.decision === 'revoke' ? '停用' : '退回'}
        danger={asking?.decision === 'revoke'}
        busy={busy}
        reasons={asking?.decision === 'revoke' ? revokeReasons : rejectReasons}
        testId="face-note"
        onClose={() => setAsking(null)}
        onConfirm={async (note) => {
          if (asking && (await decide(asking.row, asking.decision, note))) setAsking(null);
        }}
      />
      <BatchApproveDialog
        ask={batchAsk?.kind === 'approve' ? batchAsk : null}
        rows={batchAsk?.kind === 'approve' && batchAsk.all ? pendingRows : selectedRows}
        busy={busy}
        onClose={() => setBatchAsk(null)}
        onConfirm={async (list) => {
          if (await decideBatch(list, 'approve')) {
            setBatchAsk(null);
            setSelected(new Set());
          }
        }}
      />
      <ReasonDialog
        open={batchAsk?.kind === 'reject'}
        title={`退回 ${selectedRows.length} 份人脸录入`}
        description={
          <>
            {names(selectedRows)}
            <span className="mt-1 block">每位员工都会收到站内通知，在员工小程序「人脸录入」看到这个原因，重新录入、提交。</span>
          </>
        }
        label="原因（员工会看到）"
        confirmLabel={`退回 ${selectedRows.length} 份`}
        danger
        busy={busy}
        reasons={rejectReasons}
        testId="face-batch-note"
        onClose={() => setBatchAsk(null)}
        onConfirm={async (note) => {
          if (await decideBatch(selectedRows, 'reject', note)) {
            setBatchAsk(null);
            setSelected(new Set());
          }
        }}
      />
    </Card>
  );
}

/** 批量对话框里列名字：多了只列前 20 个 */
function names(list: readonly FaceEnrollment[]): ReactNode {
  const shown = list.slice(0, 20).map((r) => r.staffName);
  return list.length > 20 ? `${shown.join('、')} 等 ${list.length} 人` : shown.join('、');
}

/** 待审核上方的批量操作条：全选可直接通过的、已选几份、退回选中的、通过选中的、一键全部通过 */
function BatchBar({
  rows,
  selected,
  disabled,
  onSelectClean,
  onClear,
  onApprove,
  onApproveAll,
  onReject,
}: {
  rows: readonly FaceEnrollment[];
  selected: readonly FaceEnrollment[];
  disabled: boolean;
  onSelectClean: (on: boolean) => void;
  onClear: () => void;
  onApprove: () => void;
  onApproveAll: () => void;
  onReject: () => void;
}) {
  const clean = rows.filter((r) => !faceReviewFlag(r));
  const flagged = rows.length - clean.length;
  const ids = new Set(selected.map((r) => r.id));
  const allClean = clean.length > 0 && clean.every((r) => ids.has(r.id));
  const none = selected.length === 0;
  const tooMany = selected.length > FACE_BATCH_MAX;
  return (
    <div className="sticky top-0 z-10 mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-yuzu-soft bg-yuzu-tint px-3 py-2" data-testid="face-batch-bar">
      <label className="tap relative flex min-h-11 cursor-pointer items-center gap-2 text-[14px] font-semibold text-ink">
        <input
          type="checkbox"
          className="size-5 accent-[var(--color-pine)]"
          checked={allClean}
          disabled={clean.length === 0}
          onChange={(e) => onSelectClean(e.target.checked)}
          data-testid="face-select-clean"
        />
        全选可直接通过的（<span className="num">{clean.length}</span> 份）
      </label>
      <span className="text-[13px] text-ink-3">
        已选 <strong className="num text-ink">{selected.length}</strong> 份{flagged > 0 && <span className="text-ember-deep">；{flagged} 份要先看照片，不在全选里</span>}
        {tooMany && <span className="text-clay">；一次最多 {FACE_BATCH_MAX} 份</span>}
      </span>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" disabled={none} onClick={onClear}>
          清空
        </Button>
        <Button variant="secondary" size="sm" icon={<X className="size-4" />} disabled={none || tooMany || disabled} onClick={onReject} data-testid="face-batch-reject">
          退回选中的（{selected.length}）
        </Button>
        <Button variant="secondary" size="sm" icon={<Check className="size-4" />} disabled={none || tooMany || disabled} onClick={onApprove} data-testid="face-batch-approve">
          通过选中的（{selected.length}）
        </Button>
        <Button variant="primary" size="sm" icon={<CheckCheck className="size-4" />} disabled={disabled || rows.length > FACE_BATCH_MAX} onClick={onApproveAll} data-testid="face-approve-all">
          一键全部通过（{rows.length}）
        </Button>
      </div>
    </div>
  );
}

/** 批量通过的确认：列出要通过的；要先看照片的单独列出，勾了「看过照片」才一起通过 */
function BatchApproveDialog({
  ask,
  rows,
  busy,
  onClose,
  onConfirm,
}: {
  ask: { all: boolean } | null;
  rows: readonly FaceEnrollment[];
  busy: boolean;
  onClose: () => void;
  onConfirm: (list: FaceEnrollment[]) => void;
}) {
  const [includeFlagged, setIncludeFlagged] = useState(false);
  // 每次打开都从「不含要先看照片的」开始
  useResetOnOpen(!!ask, () => setIncludeFlagged(false));
  const clean = rows.filter((r) => !faceReviewFlag(r));
  const flagged = rows.filter((r) => faceReviewFlag(r));
  const list = includeFlagged ? [...clean, ...flagged] : clean;
  return (
    <Dialog
      open={!!ask}
      onClose={onClose}
      title={`通过 ${list.length} 份人脸录入？`}
      description={ask?.all ? '「一键全部通过」只处理页面上已经加载出来的待审核录入。' : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={list.length === 0} loading={busy} onClick={() => onConfirm(list)} data-testid="face-batch-confirm">
            通过 {list.length} 份
          </Button>
        </>
      }
    >
      <p className="text-[14px] leading-6 text-ink-2">{list.length ? names(list) : '没有可直接通过的；要通过下面这几份，先勾选「看过照片」。'}</p>
      <p className="mt-2 text-[13px] leading-6 text-ink-3">通过后员工各自收到站内通知；每个人原来已通过的那份记为「已换新」。已经被别人处理过的会跳过。</p>
      {flagged.length > 0 && (
        <div className="mt-3 space-y-2 rounded-lg bg-ember-soft p-3">
          <p className="text-[13px] leading-6 text-ember-deep">
            <strong>还有 {flagged.length} 份要先看照片：</strong>
            {flagged
              .slice(0, 20)
              .map((r) => `${r.staffName}（${faceReviewFlag(r)}）`)
              .join('；')}
            {flagged.length > 20 ? ` 等 ${flagged.length} 份` : ''}
          </p>
          <ConfirmCheck checked={includeFlagged} onChange={setIncludeFlagged} tone="clay">
            <span data-testid="face-batch-include-flagged">我看过照片了，这几份也一起通过</span>
          </ConfirmCheck>
        </div>
      )}
    </Dialog>
  );
}

/** 一份录入是新流程还是旧的、三张像不像同一个人 */
function FaceQualityLine({ row }: { row: FaceEnrollment }) {
  if (!row.v2) {
    return (
      <p className="mt-2 text-[12px] text-ink-3" data-testid={`face-legacy-${row.staffId}`}>
        <Badge tone="neutral">旧流程</Badge> 8.3.85 以前录的：没有人脸特征，打卡只能记「人脸待人工核对」，请员工重新录入
      </p>
    );
  }
  const sim = row.quality?.minPairSimilarity;
  return (
    <p className="mt-2 text-[12px] text-ink-3" data-testid={`face-quality-${row.staffId}`}>
      {row.quality ? (
        <>
          三张两两相似度最低 <span className="num">{sim === null || sim === undefined ? '—' : sim.toFixed(2)}</span>（同一个人一般在 0.6 以上）
        </>
      ) : (
        '录入时人脸核对服务不可用：没量质量，请看照片核对'
      )}
    </p>
  );
}

/** 刷脸规则：试运行（只记录不拦）/ 对不上就拦，比对门槛 */
function FaceRulesForm({ rules }: { rules: FaceRules }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [enforce, setEnforce] = useState(rules.enforce);
  const [threshold, setThreshold] = useState(String(rules.threshold));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const value = Number(threshold);
  const changed = enforce !== rules.enforce || value !== rules.threshold;
  const save = async () => {
    if (!Number.isFinite(value) || value < FACE_THRESHOLD_MIN || value > FACE_THRESHOLD_MAX) {
      setError(`门槛要在 ${FACE_THRESHOLD_MIN}–${FACE_THRESHOLD_MAX} 之间`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const st = await api.put<FaceServiceStatus>('/api/oa/face/rules', { enforce, threshold: value });
      qc.setQueryData(['oa', 'face-service-status'], st);
      toast({ tone: 'success', title: enforce ? '刷脸规则已改成：对不上就拦' : '刷脸规则已改成：试运行（只记录不拦）' });
    } catch (e) {
      // 规则按结果幂等：没收到结果的照原样再存一次就行
      setError(e instanceof UncertainError ? '没收到保存结果：刷新页面看规则是不是已经改了，没改就再存一次' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-4 rounded-lg border border-line p-4" data-testid="face-rules">
      <p className="text-[13px] font-semibold text-ink">刷脸规则</p>
      <p className="mt-1 text-[12px] text-ink-3">
        先「试运行」两周：对不上、没看到转头动作的照常打卡，打卡记录里标出来；用真实打卡看准门槛以后再改成「拦」。门槛越高越严（会多拦本人），SFace 推荐 0.363。
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Segmented<'trial' | 'enforce'>
          value={enforce ? 'enforce' : 'trial'}
          onChange={(v) => setEnforce(v === 'enforce')}
          ariaLabel="刷脸规则"
          options={[
            { value: 'trial', label: '试运行（只记录）' },
            { value: 'enforce', label: '对不上就拦' },
          ]}
        />
        <Field label="比对门槛" htmlFor="face-threshold-input">
          <Input id="face-threshold-input" value={threshold} onChange={(e) => setThreshold(e.target.value)} inputMode="decimal" fullWidth={false} className="w-24" data-testid="face-threshold" />
        </Field>
        <Button variant="secondary" loading={busy} disabled={!changed} onClick={() => void save()} data-testid="face-rules-save">
          保存规则
        </Button>
      </div>
      {error && (
        <Notice tone="error" className="mt-3">
          {error}
        </Notice>
      )}
    </div>
  );
}

function useDecide() {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const pending = useErpRecorded(REVIEW_TYPES);
  const [busy, setBusy] = useState(false);
  const decide = async (row: FaceEnrollment, decision: Decision, note?: string): Promise<boolean> => {
    if (pending.length) return false;
    setBusy(true);
    const verb = decision === 'approve' ? '通过' : decision === 'reject' ? '退回' : '停用';
    try {
      const key = uuid();
      await sendErpOp<FaceReviewSaved>({
        key,
        type: 'oa_face_review',
        url: `/api/oa/face/enrollments/${row.id}/review`,
        body: { clientKey: key, storeId: session.store.id, decision, ...(note ? { note } : {}) },
        summary: `${verb}${row.staffName}的人脸录入`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: `${row.staffName}的人脸录入已${verb}` });
      return true;
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '审核结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废。' });
        return true;
      }
      toast({ tone: 'error', title: e instanceof ErpPendingStoreError ? e.message : errorMessage(e) });
      return false;
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['oa', 'face-enrollments'] });
    }
  };
  const decideBatch = async (list: readonly FaceEnrollment[], decision: 'approve' | 'reject', note?: string): Promise<boolean> => {
    if (pending.length || list.length === 0) return false;
    setBusy(true);
    const verb = decision === 'approve' ? '通过' : '退回';
    try {
      const key = uuid();
      const out = await sendErpOp<FaceReviewBatchSaved>({
        key,
        type: 'oa_face_review_batch',
        url: '/api/oa/face/enrollments/review-batch',
        body: { clientKey: key, storeId: session.store.id, decision, ids: list.map((r) => r.id), ...(note ? { note } : {}) },
        summary: `批量${verb} ${list.length} 份人脸录入（${list
          .slice(0, 5)
          .map((r) => r.staffName)
          .join('、')}${list.length > 5 ? ' 等' : ''}）`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      const skipped = out.skipped.length ? `跳过 ${out.skipped.length} 份：${out.skipped.map((x) => `${x.staffName ?? `#${x.id}`}（${x.reason}）`).join('；')}` : undefined;
      toast({ tone: 'success', title: out.replayed ? `这次批量${verb}之前已经提交过` : `${out.done} 份人脸录入已${verb}`, ...(skipped ? { body: skipped } : {}) });
      return true;
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '审核结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废。' });
        return true;
      }
      toast({ tone: 'error', title: e instanceof ErpPendingStoreError ? e.message : errorMessage(e) });
      return false;
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: ['oa', 'face-enrollments'] });
    }
  };
  return { busy, decide, decideBatch, blocked: pending.length > 0 };
}
