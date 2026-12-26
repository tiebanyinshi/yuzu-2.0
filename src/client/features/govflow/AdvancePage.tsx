import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { GfDocDetail, GfMeta } from '@shared/govflow';
import { ADVANCE_LABELS, type AdvanceAction, type AdvanceBoard, type AdvanceRow } from '@shared/govflow-advances';
import { formatAmount } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { sendErpOp, useErpRecorded, type ErpPendingOp } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Money } from '../../components/Money';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Dialog, DialogActions } from '../../components/Overlay';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, Options, Select, Skeleton, Textarea } from '../../components/ui';
import { yuanToCents } from './money';

const base = '/api/gf/advances';
const types = ['gf_create', 'gf_advance'] as const;
const titles = { ...ADVANCE_LABELS, standing: '申请常设备用金', loan: '申请临时借款' };
type Task = { kind: 'standing' | 'loan'; row?: undefined } | { kind: AdvanceAction; row: AdvanceRow };

export function AdvanceInfo({ doc }: { doc: GfDocDetail }) {
  const loan = doc.payload.kind === 'loan';
  return (
    <Card className="space-y-2 p-4 text-sm">
      <p>
        {loan ? '借款人' : '保管人'} {String(doc.payload.holderName)} · 申请日 {String(doc.payload.appliedOn)}
      </p>
      <p>{loan ? `到期日 ${String(doc.payload.dueOn)}，审批通过后由出纳登记实际发放。` : '财总复核后开立，实际打款按 ERP 登记。'}</p>
      <Link className="font-semibold text-pine" to="/oa/gov?box=advances">
        查看备用金与借款台账
      </Link>
    </Card>
  );
}

export function AdvancePage({ meta }: { meta: GfMeta }) {
  const { staff, store, permissions } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [task, setTask] = useState<Task | null>(null);
  const q = useQuery({ queryKey: ['gf', 'advances', store.id, staff.id], queryFn: () => api.get<AdvanceBoard>(base) });
  const mine = (o: ErpPendingOp) => o.staffId === staff.id && ((o.url === base && o.type === 'gf_create') || (o.url === base + '/operations' && o.type === 'gf_advance'));
  const blocked = useErpRecorded(types).some(mine);
  const refresh = () => {
    setTask(null);
    void qc.invalidateQueries({ queryKey: ['gf'] });
    void qc.invalidateQueries({ queryKey: ['inv'] });
  };
  const data = q.data;
  const dept = meta.departments.find((d) => d.id === data?.myDepartmentId);
  const hasAccess = !!dept && data?.storeId === store.id;
  return (
    <div className="space-y-3" data-testid="gf-advances">
      <ErpPendingPanel types={types} filter={mine} onFound={refresh} />
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto text-[17px] font-bold">备用金与借款</h2>
          <Button variant="secondary" disabled={!hasAccess || blocked} onClick={() => setTask({ kind: 'standing' })}>
            申请常设备用金
          </Button>
          <Button variant="primary" disabled={!hasAccess || blocked} onClick={() => setTask({ kind: 'loan' })}>
            申请临时借款
          </Button>
        </div>
        <p className="text-sm text-ink-2">
          {store.name} · {dept?.name ?? '请核对员工所属部门'} · {staff.displayName}
        </p>
        <p className="text-[13px] text-ink-3">逾期仍可还款和核销，结清后由财总逐笔复核。离岗前请结清个人借款并交接部门余额。</p>
        {blocked && <p role="status">请先处理上方的待确认记录。</p>}
        {permissions.includes('expense.read') && (
          <Link className="text-sm font-semibold text-pine" to="/erp/petty">
            查看 ERP 备用金打款与退回
          </Link>
        )}
      </Card>
      {q.isPending ? (
        <Skeleton className="h-48" />
      ) : q.isError || !data ? (
        <LoadFailed title="台账未取回" onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : data.rows.length === 0 ? (
        <Card className="p-5 text-sm text-ink-3">本店暂无可查看的台账。常设开立进度请在“我发起的”查看。</Card>
      ) : (
        data.rows.map((row) => (
          <Card key={row.dueOn ? 'loan' + row.docId : 'dept' + row.departmentId} className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">
                {row.dueOn ? '临时借款' : '常设备用金'} · {row.holderName}
              </h3>
              <Badge tone={row.status.includes('逾期') ? 'clay' : 'lake'}>{row.status}</Badge>
              {row.docId && row.canOpenDoc ? (
                <Link to={`/oa/gov/${row.docId}`} className="num break-all text-sm font-semibold text-pine">
                  {row.bizNo}
                </Link>
              ) : (
                <span className="num break-all text-sm text-ink-3">{row.bizNo}</span>
              )}
            </div>
            <p className="text-sm break-words">
              {row.departmentName} · {row.purpose || '部门日常周转'}
            </p>
            <p className="text-[13px] text-ink-3">
              {row.appliedOn && '申请日 ' + row.appliedOn}
              {row.dueOn && ' · 到期日 ' + row.dueOn}
            </p>
            <div className="flex flex-wrap items-center gap-3 text-sm">
              {row.amountCents !== null && (
                <span>
                  {row.dueOn ? '申请额' : '定额'} <Money cents={row.amountCents} />
                </span>
              )}
              <span>
                {row.dueOn ? '未清' : '部门净余额'} <Money cents={row.balanceCents} size="key" className="font-bold" />
              </span>
              {row.actions.map((kind) => (
                <Button key={kind} variant="secondary" disabled={blocked} onClick={() => setTask({ kind, row })}>
                  {ADVANCE_LABELS[kind]}
                </Button>
              ))}
            </div>
            {row.events.length > 0 && (
              <details className="text-[13px]">
                <summary className="cursor-pointer font-semibold text-pine">操作记录（{row.events.length}）</summary>
                <ul className="divide-y divide-line">
                  {row.events.map((e) => (
                    <li key={e.id} className="space-y-1 py-2 break-words">
                      <p>
                        {e.bizDate} · {ADVANCE_LABELS[e.kind]}
                        {e.voided && '（已冲销）'} · {e.actorName} <Money cents={e.amountCents} />
                      </p>
                      <p>
                        {e.holderName}
                        {e.successorName ? ' → ' + e.successorName : ''} · {e.evidence}
                      </p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Card>
        ))
      )}
      {data && task && (
        <AdvanceDialog
          task={task}
          data={data}
          blocked={blocked}
          onClose={() => setTask(null)}
          onDone={(id) => {
            refresh();
            if (id) navigate(`/oa/gov/${id}`);
          }}
        />
      )}
    </div>
  );
}

function AdvanceDialog({ task, data, blocked, onDone, onClose }: { task: Task; data: AdvanceBoard; blocked: boolean; onDone: (docId?: number) => void; onClose: () => void }) {
  const { staff } = useSession();
  const toast = useToast();
  const { kind, row } = task;
  const [amount, setAmount] = useState('');
  const [dueOn, setDueOn] = useState('');
  const [person, setPerson] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const needsAmount = !row || kind === 'repay' || kind === 'writeoff';
  const needsPerson = kind === 'handover' || kind === 'standing';
  const cents = yuanToCents(amount);
  const evidenceLabel = kind === 'handover' ? '双方交接签收凭证号' : kind === 'release' ? '结清复核说明' : kind === 'cancel' ? '取消原因' : kind === 'writeoff' ? '核销发票号码' : '实际收付凭证号';
  const reason =
    needsAmount && (!cents || cents > 1_000_000_000)
      ? '请填写有效金额，最多两位小数。'
      : row && needsAmount && cents && cents > row.balanceCents
        ? '金额超过未清余额。'
        : kind === 'loan' && dueOn < data.today
          ? '请填写不早于今天的到期日。'
          : needsPerson && !person
            ? '请选择本部门在职员工。'
            : note.trim().length < 2
              ? '请完整填写' + (row ? evidenceLabel : '用途') + '。'
              : '';
  async function submit() {
    if (sending.current || reason || blocked) return;
    sending.current = true;
    setBusy(true);
    setError('');
    const key = uuid();
    const body = {
      clientKey: key,
      storeId: data.storeId,
      kind,
      ...(needsAmount ? { amountCents: cents } : {}),
      ...(row
        ? {
            evidence: note.trim(),
            ...(kind === 'handover' ? { departmentId: row.departmentId, version: row.version, successorId: Number(person), balanceCents: row.balanceCents } : { docId: row.docId }),
          }
        : { departmentId: data.myDepartmentId, purpose: note.trim(), ...(kind === 'standing' ? { holderId: Number(person) } : { dueOn }) }),
    };
    try {
      const result = await sendErpOp<{ docId?: number }>({
        key,
        type: row ? 'gf_advance' : 'gf_create',
        url: row ? base + '/operations' : base,
        body,
        summary: [titles[kind], row?.bizNo, row?.holderName, cents ? '¥' + formatAmount(cents) : null].filter(Boolean).join(' · '),
        staffId: staff.id,
        staffName: staff.displayName,
      });
      toast({ tone: 'success', title: row ? '已登记' : '已提交审批' });
      onDone(result.docId);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={titles[kind]}
      dismissible={!busy}
      onClose={onClose}
      footer={
        <DialogActions onCancel={onClose} cancelText="关闭" cancelVariant="secondary" cancelDisabled={busy} loading={busy} disabled={!!reason || blocked} onClick={() => void submit()}>
          {row ? '确认登记' : '提交审批'}
        </DialogActions>
      }
    >
      <div className="space-y-3">
        {row ? (
          <div className="space-y-1 text-sm">
            <p>
              {row.departmentName} · {row.holderName} · {row.bizNo}
            </p>
            <p>
              {kind === 'issue' ? '按审批全额登记实付' : kind === 'handover' ? '交接净余额' : '未清余额'} <Money size="key" cents={kind === 'issue' ? row.amountCents! : row.balanceCents} />
            </p>
            {kind === 'issue' && <p>请核对实际付款凭证。登记不会发起银行转账。</p>}
          </div>
        ) : (
          <p className="text-sm">部门负责人 → {kind === 'standing' ? '财总复核开立，打款另在 ERP 登记' : '财务审核人 → 出纳登记发放'}</p>
        )}
        {needsPerson && (
          <Field label={row ? '接任保管人' : '保管人'} htmlFor="advance-holder">
            <Select id="advance-holder" value={person} onChange={(e) => setPerson(e.target.value)}>
              <option value="">请选择本部门员工</option>
              <Options of={data.candidates.filter((s) => s.departmentId === (row?.departmentId ?? data.myDepartmentId) && s.id !== row?.holderId && (!row || s.id !== staff.id))} />
            </Select>
          </Field>
        )}
        {needsAmount && (
          <Field label={kind === 'standing' ? '定额（元）' : '金额（元）'} htmlFor="advance-amount">
            <MoneyInput id="advance-amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
        )}
        {kind === 'loan' && (
          <Field label="到期日" htmlFor="advance-due">
            <Input type="date" id="advance-due" min={data.today} value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
          </Field>
        )}
        <Field label={row ? evidenceLabel : '用途'} htmlFor="advance-note">
          <Textarea id="advance-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {reason && <p className="text-[13px] text-ink-3">{reason}</p>}
        {error && <Notice tone="error" title={blocked ? '结果待确认，请关闭后查回原操作' : error} />}
      </div>
    </Dialog>
  );
}
