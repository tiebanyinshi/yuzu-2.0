// 业财法 P07（docs/APPROVAL_V4.md 第 11 节）：HR 付款批次与费用分摊。
//   /oa/gov?box=hr    HR 生成批次（凭证必备、异常批次关联原批次）；财务的分摊规则（版本）、执行与冲正
// 事项详情里（HrBatchPanel）：批次要点、人员明细（最小权限）、出纳复核三项一致后付款。

import { useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GfDocDetail, GfMeta } from '@shared/govflow';
import {
  HR_BATCH_KINDS,
  HR_BATCH_KIND_LABELS,
  HR_EVIDENCE_LABELS,
  isAbnormalBatch,
  requiredEvidence,
  type AllocRuleView,
  type AllocRunView,
  type HrBatchKind,
  type HrBatchView,
} from '@shared/govflow-hr';
import { formatYuan } from '@shared/money';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useMyOps, useResendOp, useSendOp } from '../../lib/myOps';
import { storeToday } from '../../lib/storeTime';
import { formatDate, formatDateTime, uuid } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { Money } from '../../components/Money';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Options, Select, Textarea } from '../../components/ui';
import { yuanToCents } from './money';
import { useStartDoc } from './useStartDoc';

export function HrPanel({ meta }: { meta: GfMeta }) {
  const [open, setOpen] = useState(false);
  const finance = meta.canManageRoles || meta.myRoles.some((r) => r === 'finance_reviewer' || r === 'finance_chief' || r === 'cfo');
  return (
    <div className="space-y-3" data-testid="gf-hr">
      <Card className="space-y-2 p-4 text-[13px] text-ink-2">
        <p>工资 / 提成先由主责部门确认业绩与计算依据，再 HR 复核 → 财务复核 → 财总＋CFO 共同审批（不看金额，异常批次也一样）→ 出纳复核人数、总额、账户三者一致后付款。</p>
        <p>实物福利、福利商品、活动服务走采购合同＋供应商入库；员工个人报销走普通报销。薪资明细只给 HR、财务、出纳看，不做大范围知会。</p>
        {meta.myRoles.includes('hr') && (
          <Button size="sm" onClick={() => setOpen(true)} data-testid="gf-hr-new">
            生成付款批次
          </Button>
        )}
      </Card>
      {finance && <AllocSection meta={meta} />}
      {open && <BatchDialog meta={meta} onClose={() => setOpen(false)} />}
    </div>
  );
}

function BatchDialog({ meta, onClose }: { meta: GfMeta; onClose: () => void }) {
  const [clientKey] = useState(uuid);
  const [f, setF] = useState({
    kind: 'salary' as HrBatchKind,
    period: storeToday().slice(0, 7),
    departmentId: '' as number | '',
    originalBatchNo: '',
    reason: '',
  });
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [lines, setLines] = useState<{ staffId: number | ''; amount: string; account: string; costDeptId: number | '' }[]>([{ staffId: '', amount: '', account: '', costDeptId: '' }]);
  const req = requiredEvidence(f.kind);
  const m = useStartDoc('没有生成', () =>
    api.post<{ docId: number }>('/api/gf/hr-batches', {
      clientKey,
      kind: f.kind,
      period: f.period,
      departmentId: f.departmentId,
      originalBatchNo: f.originalBatchNo,
      reason: f.reason,
      evidence: req.filter((k) => evidence[k]?.trim()).map((k) => ({ kind: k, ref: evidence[k]!.trim() })),
      lines: lines.map((l) => ({ staffId: l.staffId, amountCents: yuanToCents(l.amount), account: l.account, costDeptId: l.costDeptId })),
    }),
  );
  const setLine = (i: number, patch: Partial<(typeof lines)[number]>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-3xl"
      title="生成 HR 付款批次"
      description="批次号系统生成、唯一；凭证按类型必备，不能只有总额表"
      footer={
        <DialogActions onCancel={onClose} variant="secondary" loading={m.isPending} disabled={!f.departmentId || req.some((k) => !evidence[k]?.trim())} onClick={() => m.mutate()}>
          提交审批
        </DialogActions>
      }
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="类型">
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as HrBatchKind })}>
            <Options of={HR_BATCH_KINDS} label={(k) => HR_BATCH_KIND_LABELS[k]} />
          </Select>
        </Field>
        <Field label="期间">
          <Input value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} />
        </Field>
        <Field label="主责部门">
          <Select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value ? Number(e.target.value) : '' })}>
            <option value="">请选择</option>
            <Options of={meta.departments} />
          </Select>
        </Field>
        {isAbnormalBatch(f.kind) && (
          <>
            <Field label="原批次编号">
              <Input value={f.originalBatchNo} onChange={(e) => setF({ ...f, originalBatchNo: e.target.value })} />
            </Field>
            <Field label="异常说明" className="sm:col-span-2">
              <Textarea rows={2} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
            </Field>
          </>
        )}
        {req.map((k) => (
          <Field key={k} label={`凭证：${HR_EVIDENCE_LABELS[k]}`}>
            <Input value={evidence[k] ?? ''} onChange={(e) => setEvidence({ ...evidence, [k]: e.target.value })} placeholder="文件编号或位置" />
          </Field>
        ))}
      </div>
      <div className="mt-3 space-y-1.5">
        <p className="text-[13px] font-semibold text-ink">人员明细</p>
        {lines.map((l, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_0.8fr_1.2fr_1fr_auto]">
            <Select value={l.staffId} onChange={(e) => setLine(i, { staffId: e.target.value ? Number(e.target.value) : '' })}>
              <option value="">员工</option>
              <Options of={meta.staff} />
            </Select>
            <Input inputMode="decimal" placeholder="金额（元）" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} />
            <Input className="num" placeholder="收款账号" value={l.account} onChange={(e) => setLine(i, { account: e.target.value.replace(/\D/g, '') })} />
            <Select value={l.costDeptId} onChange={(e) => setLine(i, { costDeptId: e.target.value ? Number(e.target.value) : '' })}>
              <option value="">成本中心</option>
              <Options of={meta.departments} />
            </Select>
            <Button size="sm" variant="ghost" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, j) => j !== i))}>
              去掉
            </Button>
          </div>
        ))}
        <Button size="sm" variant="secondary" onClick={() => setLines([...lines, { staffId: '', amount: '', account: '', costDeptId: '' }])}>
          再加一人
        </Button>
      </div>
    </Dialog>
  );
}

/** 事项详情里：HR 批次要点、明细（最小权限）、出纳复核与付款 */
export function HrBatchPanel({ doc, meta, onDone }: { doc: GfDocDetail; meta: GfMeta | undefined; onDone: () => void }) {
  const toast = useToast();
  const q = useQuery({ queryKey: ['gf', 'hr', doc.id, doc.version], queryFn: () => api.get<HrBatchView>(`/api/gf/hr-batches/${doc.id}`) });
  const [check, setCheck] = useState({ headcount: '', total: '', accounts: '' });
  const [bankRef, setBankRef] = useState('');
  const onError = (e: unknown) => toast({ tone: 'error', title: '没有办成', body: errorMessage(e) });
  const checkM = useMutation({
    mutationFn: () =>
      api.post(`/api/gf/hr-batches/${doc.id}/cashier-check`, {
        headcount: Number(check.headcount),
        totalCents: yuanToCents(check.total),
        // 每行：员工编号,账号,金额（元）
        accounts: check.accounts
          .split('\n')
          .map((l) => l.split(/[,，\s]+/).filter(Boolean))
          .filter((p) => p.length === 3)
          .map(([staffId, account, amount]) => ({ staffId: Number(staffId), account, amountCents: yuanToCents(amount!) })),
      }),
    onSuccess: () => {
      q.refetch();
      toast({ tone: 'success', title: '三项一致，可以付款' });
    },
    onError: (e) => {
      q.refetch();
      onError(e);
    },
  });
  const payM = useMutation({
    mutationFn: () => api.post(`/api/gf/hr-batches/${doc.id}/pay`, { bankRef }),
    onSuccess: () => {
      q.refetch();
      onDone();
    },
    onError,
  });
  if (!q.data) return null;
  const b = q.data;
  const cashier = !!meta?.myRoles.includes('cashier');
  return (
    <Card className="space-y-2 p-4" data-testid="gf-hr-panel">
      <p className="flex flex-wrap items-center gap-2 text-[14px]">
        <span className="num font-bold text-ink">{b.batchNo}</span>
        <Badge tone={isAbnormalBatch(b.kind) ? 'clay' : 'lake'}>{HR_BATCH_KIND_LABELS[b.kind]}</Badge>
        <span className="text-ink-2">
          {b.period} · {b.headcount} 人 · <Money cents={b.totalCents} className="text-[14px]" />
        </span>
        {b.originalBatchNo && <span className="text-ink-3">原批次 {b.originalBatchNo}</span>}
      </p>
      <p className="text-[13px] text-ink-3">凭证：{b.evidence.map((e) => `${HR_EVIDENCE_LABELS[e.kind]} ${e.ref}`).join('；')}</p>
      {b.lines ? (
        <DataTable
          variant="plain"
          rows={b.lines}
          rowKey={(_, i) => i}
          columns={[
            { key: 'name', header: '员工', cell: (l) => l.staffName },
            { key: 'amount', header: '金额', numeric: true, cell: (l) => <Money cents={l.amountCents} /> },
            { key: 'account', header: '账号', cell: (l) => <span className="num">{l.accountMasked}</span> },
            { key: 'cost', header: '成本中心', cell: (l) => l.costDeptName },
          ]}
        />
      ) : (
        <p className="text-[13px] text-ink-3">人员明细按最小权限，只给 HR、财务、出纳看</p>
      )}
      {b.mismatches.length > 0 && <p className="text-[13px] font-semibold text-clay">出纳复核不一致：{b.mismatches.join('；')}（已退回 HR 与财务核对）</p>}
      {b.paid && (
        <p className="text-[13px] text-ink-2">
          已付款 · 流水 {b.paid.bankRef} · {formatDateTime(b.paid.paidAt)}
        </p>
      )}
      {cashier && !b.paid && doc.status === 'to_execute' && (
        <div className="space-y-2 border-t border-line pt-2">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input inputMode="numeric" placeholder="复核总人数" value={check.headcount} onChange={(e) => setCheck({ ...check, headcount: e.target.value })} />
            <Input inputMode="decimal" placeholder="复核总金额（元）" value={check.total} onChange={(e) => setCheck({ ...check, total: e.target.value })} />
          </div>
          <Textarea rows={3} placeholder="收款账户（每行：员工编号,账号,金额）" value={check.accounts} onChange={(e) => setCheck({ ...check, accounts: e.target.value })} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" loading={checkM.isPending} onClick={() => checkM.mutate()}>
              出纳复核
            </Button>
            <Input className="w-48" placeholder="银行流水号" value={bankRef} onChange={(e) => setBankRef(e.target.value)} />
            <Button size="sm" loading={payM.isPending} disabled={bankRef.length < 4} onClick={() => payM.mutate()}>
              按批次付款
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}

// 「执行分摊」没收到结果的那一笔记在本机（lib/localOps，AGENTS.md「结果待确认」）：发以前先存下操作编号与原请求，超时、断网、5xx 以后只能原样重提。
// 原来每点一次换一个新编号、超时提示「没有办成」：前一次其实已经记上的，再点一次就是另一笔，同一笔费用分摊两次。
type AllocRunOp = Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>;
const ALLOC_RUN_URL = '/api/gf/alloc-runs';
/** 这套记录只认「执行分摊」的请求（本机存储谁都能改，不认的不列、不发） */
const isAllocRun = ({ method, url, key, body }: AllocRunOp): boolean => {
  if (method !== 'POST' || url !== ALLOC_RUN_URL || typeof body !== 'object' || body === null) return false;
  const b = body as Record<string, unknown>;
  const positive = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
  return b.clientKey === key && positive(b.ruleId) && positive(b.amountCents) && Object.keys(b).every((k) => k === 'clientKey' || k === 'ruleId' || k === 'amountCents');
};
/** 列表与提示里怎么称呼这一笔：照请求的内容写，不用存着的说明 */
const allocRunLabel = (op: AllocRunOp): string | null => {
  if (!isAllocRun(op)) return null;
  const b = op.body as { ruleId: number; amountCents: number };
  return `分摊 ${formatYuan(b.amountCents)}（规则 ${b.ruleId}）`;
};
const allocOps = createLocalOps('yuzu.gf.allocRuns.v1', { accept: isAllocRun });

function AllocSection({ meta }: { meta: GfMeta }) {
  const qc = useQueryClient();
  const toast = useToast();
  const rules = useQuery({ queryKey: ['gf', 'alloc-rules'], queryFn: () => api.get<AllocRuleView[]>('/api/gf/alloc-rules') });
  const runs = useQuery({ queryKey: ['gf', 'alloc-runs'], queryFn: () => api.get<AllocRunView[]>('/api/gf/alloc-runs') });
  const [name, setName] = useState('');
  const [splits, setSplits] = useState('');
  const [run, setRun] = useState({ ruleId: '' as number | '', amount: '' });
  const refresh = () => qc.invalidateQueries({ queryKey: ['gf'] });
  const onError = (e: unknown) => toast({ tone: 'error', title: '没有办成', body: errorMessage(e) });
  // 「部门编号:百分比」逗号隔开，如 3:60,5:40
  const parsedSplits = () =>
    splits
      .split(/[,，]/)
      .map((s) => s.split(/[:：]/))
      .filter((p) => p.length === 2)
      .map(([d, pct]) => ({ departmentId: Number(d), bp: Math.round(Number(pct) * 100) }));
  const addRule = useMutation({ mutationFn: () => api.post('/api/gf/alloc-rules', { name, splits: parsedSplits() }), onSuccess: refresh, onError });
  // 执行分摊：先存本机再发（存不了不发）。没收到结果的留在本机、列在下面，只能原样重提（同一个编号，服务端已经记上的原样拿回、不多记一笔）；
  // 有一笔还没确认时不让执行别的分摊——没法在服务端作废原编号，换一个编号再来就可能是两笔
  const sendRun = useSendOp(allocOps);
  const pendingRun = useMyOps(allocOps)[0] ?? null;
  const starting = useRef(false);
  const doRun = useMutation({
    mutationFn: (op: Omit<LocalOp, 'createdAt' | 'staffId'>) => sendRun<AllocRunView>(op),
    onSuccess: refresh,
    onError: (e) => {
      void refresh();
      if (e instanceof UncertainError) toast({ tone: 'error', title: '分摊没收到结果', body: '可能已经记上了：这一笔留在下面「结果待确认」里，点「原样重提」核对（同一笔只会记一次）。' });
      else onError(e);
    },
    onSettled: () => {
      starting.current = false;
    },
  });
  const startRun = () => {
    const amountCents = yuanToCents(run.amount);
    // 连点两下只发一次（按钮转圈要等下一次渲染，第二下可能赶在前面）
    if (!run.ruleId || amountCents === null || pendingRun || starting.current) return;
    starting.current = true;
    const key = uuid();
    doRun.mutate({ key, method: 'POST', url: ALLOC_RUN_URL, body: { clientKey: key, ruleId: run.ruleId, amountCents }, summary: '执行分摊' });
  };
  const { busy: resending, resend } = useResendOp(allocOps, allocRunLabel, refresh);
  // 冲正先弹二次确认（WCP RD-01）：点「冲正」只打开确认框，确认后才发请求；同一个确认框用同一个操作编号，
  // 连点「确认冲正」或结果不确定后重点，服务端按编号认出是同一笔，不会冲两笔。
  const [confirm, setConfirm] = useState<{ run: AllocRunView; clientKey: string } | null>(null);
  const openedAt = useRef(0);
  const reverse = useMutation({
    mutationFn: (c: { run: AllocRunView; clientKey: string }) => api.post(`/api/gf/alloc-runs/${c.run.id}/reverse`, { clientKey: c.clientKey, reason: '财务冲正' }),
    onSuccess: () => {
      setConfirm(null);
      void refresh();
    },
    onError: (e) => {
      // 服务端明确拒绝（已冲正过、没有权限……）：关掉确认框；结果不确定（超时、断网、5xx）：留着确认框与原操作编号，可原样重提
      if (isRejected(e)) setConfirm(null);
      onError(e);
    },
  });
  const openConfirm = (r: AllocRunView) => {
    // 双击「冲正」：第一下打开确认框，第二下落在遮罩上——不能把刚打开的框又关掉，也不另开一个
    if (confirm) return;
    openedAt.current = Date.now();
    setConfirm({ run: r, clientKey: uuid() });
  };
  // 点「取消」照办；遮罩、Esc、右上角关闭在刚打开的 0.5 秒内不算（双击的第二下）
  const closeConfirm = (fromButton: boolean) => {
    if (reverse.isPending || (!fromButton && Date.now() - openedAt.current < 500)) return;
    setConfirm(null);
  };
  const ruleName = (id: number) => (rules.data ?? []).find((x) => x.id === id)?.name;
  return (
    <Card className="space-y-3 p-4" data-testid="gf-alloc">
      <h2 className="text-[15px] font-bold text-ink">费用分摊（规则有版本、结果只追加、冲正不删原分摊）</h2>
      <div className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
        <Input placeholder="规则名称" value={name} onChange={(e) => setName(e.target.value)} />
        <Input placeholder={`部门编号:百分比，如 ${meta.departments[0]?.id ?? 1}:60,${meta.departments[1]?.id ?? 2}:40`} value={splits} onChange={(e) => setSplits(e.target.value)} />
        <Button size="sm" disabled={!name || !splits} onClick={() => addRule.mutate()}>
          加规则
        </Button>
      </div>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <Select value={run.ruleId} onChange={(e) => setRun({ ...run, ruleId: e.target.value ? Number(e.target.value) : '' })}>
          <option value="">选规则</option>
          <Options of={rules.data} label={(r) => `${r.name}（第 ${r.version} 版：${r.splits.map((s) => `${s.departmentName} ${s.bp / 100}%`).join('、')}）`} />
        </Select>
        <Input inputMode="decimal" placeholder="分摊金额（元）" value={run.amount} onChange={(e) => setRun({ ...run, amount: e.target.value })} />
        <Button size="sm" loading={doRun.isPending} disabled={!run.ruleId || yuanToCents(run.amount) === null || !!pendingRun} onClick={startRun} data-testid="gf-alloc-run">
          执行分摊
        </Button>
      </div>
      {pendingRun && (
        <div role="alert" className="space-y-2 rounded-md bg-paper-2 p-3 text-[14px] text-ink-2" data-testid="gf-alloc-pending">
          <p>
            结果待确认：{formatDateTime(pendingRun.createdAt)} 提交的「{allocRunLabel(pendingRun)}」没收到结果，可能已经记上了，也可能没有。
            点「原样重提」用原来的编号再交一次——已经记上的不会再记一笔。确认以前不能执行别的分摊。
          </p>
          <Button size="sm" variant="secondary" loading={resending === pendingRun.key} onClick={() => void resend(pendingRun)} data-testid="gf-alloc-resend">
            原样重提
          </Button>
        </div>
      )}
      <DataTable<AllocRunView>
        variant="plain"
        rows={runs.data}
        loading={runs.isPending}
        rowKey={(r) => r.id}
        empty="还没有分摊记录"
        testId="gf-alloc-table"
        columns={[
          {
            key: 'id',
            header: '编号',
            sticky: 'left',
            className: 'whitespace-nowrap',
            cell: (r) => `#${r.id}${r.kind === 'reverse' ? `（冲正 #${r.reversesRunId}）` : ''}`,
            cellTestId: (r) => `gf-alloc-no-${r.id}`,
          },
          { key: 'ver', header: '规则版本', cell: (r) => `规则 ${r.ruleId} · 第 ${r.ruleVersion} 版` },
          { key: 'amount', header: '金额', numeric: true, cell: (r) => <Money cents={r.amountCents} /> },
          { key: 'lines', header: '各部门', cell: (r) => r.lines.map((l) => `${l.departmentName} ¥${(l.cents / 100).toFixed(2)}`).join('、') },
          {
            key: 'act',
            header: '冲正',
            sticky: 'right',
            align: 'center',
            cell: (r) => {
              // 已冲正、冲正记录本身：按钮置灰并写明原因（WCP RD-02：不隐藏）；能冲的点开二次确认（RD-01）
              const reversedBy = (runs.data ?? []).find((x) => x.reversesRunId === r.id);
              const why = r.kind !== 'run' ? '这是冲正记录，不能再冲正' : reversedBy ? `已冲正（冲正记录 #${reversedBy.id}）` : null;
              const button = (
                <Button
                  size="sm"
                  variant="dangerOutline"
                  disabled={!!why}
                  className={why ? 'pointer-events-none' : undefined}
                  onClick={() => openConfirm(r)}
                  aria-label={why ? `冲正（不可用：${why}）` : `冲正 #${r.id}`}
                  data-testid={`gf-alloc-reverse-${r.id}`}
                >
                  冲正
                </Button>
              );
              return why ? (
                <span className="inline-block cursor-not-allowed" title={why} data-testid={`gf-alloc-reverse-why-${r.id}`}>
                  {button}
                </span>
              ) : (
                button
              );
            },
          },
        ]}
      />
      <ReverseConfirmDialog
        run={confirm?.run ?? null}
        ruleName={confirm ? ruleName(confirm.run.ruleId) : undefined}
        pending={reverse.isPending}
        onCancel={closeConfirm}
        onConfirm={() => confirm && !reverse.isPending && reverse.mutate(confirm)}
      />
    </Card>
  );
}

/** 冲正的二次确认（WCP RD-01）：写清冲的是哪一笔；「取消」默认聚焦，「确认冲正」红色 */
function ReverseConfirmDialog({
  run,
  ruleName,
  pending,
  onCancel,
  onConfirm,
}: {
  run: AllocRunView | null;
  ruleName: string | undefined;
  pending: boolean;
  onCancel: (fromButton: boolean) => void;
  onConfirm: () => void;
}) {
  const rows: [string, string, ReactNode][] = run
    ? [
        ['no', '编号', `#${run.id}`],
        ['date', '日期', formatDate(run.createdAt)],
        ['amount', '金额', <Money key="m" cents={run.amountCents} size="key" />],
        ['depts', '部门 / 项目', run.lines.map((l) => `${l.departmentName} ¥${(l.cents / 100).toFixed(2)}`).join('、')],
        ['summary', '摘要', `${ruleName ?? `规则 ${run.ruleId}`} · 第 ${run.ruleVersion} 版${run.sourceDocId ? ` · 来源事项 #${run.sourceDocId}` : ''}`],
      ]
    : [];
  return (
    <Dialog
      open={!!run}
      onClose={() => onCancel(false)}
      title="确认冲正这笔分摊？"
      description="冲正后该笔分摊将被撤销并生成冲正记录，是否确认？"
      footer={
        <>
          <Button data-autofocus onClick={() => onCancel(true)} disabled={pending} data-testid="gf-alloc-reverse-cancel">
            取消
          </Button>
          <Button variant="danger" loading={pending} onClick={onConfirm} data-testid="gf-alloc-reverse-confirm">
            确认冲正
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="gf-alloc-reverse-dialog">
        <p className="rounded-md border border-clay/40 bg-clay-soft px-3 py-2 text-[13px] font-semibold text-clay">此操作影响付款与分摊数据，请仔细核对编号</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
          {rows.map(([id, k, v]) => (
            <div key={id} className="contents">
              <dt className="text-ink-3">{k}</dt>
              <dd className="min-w-0 break-words text-ink" data-testid={`gf-alloc-reverse-${id}`}>
                {v}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </Dialog>
  );
}
