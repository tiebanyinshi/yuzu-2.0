// 业财法 P05（docs/APPROVAL_V4.md 第 9 节）：付款与紧急特批。
//   /oa/gov?box=payments   发起付款（含税）：按合同 / 无合同 / 紧急特批（原事项三岗顺签）
// 事项详情里（PaymentPanel）：已付与特批剩余、出纳付款（重新输入账号核验、银行流水号）、账户变更后三岗重新授权、后补发票。

import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { GfDocCard, GfDocDetail, GfMeta } from '@shared/govflow';
import {
  type PaymentAuthorityView,
  INVOICE_STATES,
  INVOICE_STATE_LABELS,
  PAYMENT_CATEGORIES,
  PAYMENT_CATEGORY_LABELS,
  type InvoiceState,
  type PaymentCategory,
  type PaymentView,
} from '@shared/govflow-payment';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime, uuid } from '../../lib/utils';
import { Money } from '../../components/Money';
import { Dialog, DialogActions } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Options, Select } from '../../components/ui';
import { AuthorityPanel } from './PaymentAuthority';
import { PaymentPending, usePaymentOp } from './PaymentOps';
import { PayoutRow } from './PaymentEvidence';
import { parseStoreWall } from '../../lib/storeTime';
import { PaymentControls, PaymentNodePicker } from './PaymentControls';
import { yuanToCents } from './money';

const EVENT_LABELS: Record<string, string> = {
  oa: 'OA 顺签',
  wechat: '微信确认登记',
  verify: '原件核验',
  reserve: '申请占用',
  invalidate: '旧授权失效',
  reauthorize: '发起重签',
  grant: '新授权生效',
  pay: '实付',
  evidence: '微信补证',
  return: '退汇待核',
};

const PATH_LABELS: Record<PaymentView['path'], string> = {
  normal: '正常付款（部门负责人 → 财务 → 出纳）',
  no_contract: '无合同付款',
  no_contract_high: '高额 / 异常无合同付款（CFO → CEO → 董事长）',
  emergency: '紧急特批付款（出纳独立核验）',
};

export function PaymentsPanel({ meta }: { meta: GfMeta }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<PaymentAuthorityView | null>(null);
  return (
    <div className="space-y-3" data-testid="gf-payments">
      <Card className="space-y-2 p-4 text-[13px] text-ink-2">
        <p>正常合同付款须关联已签 ERP 合同，按履约节点核对验收、收款账户和含在途的可付余额。无异常时由部门负责人、财务审核人和出纳办理。</p>
        <p>采购、服务、工程到 1 万必须签合同；无合同 5 万以上或异常的走 CFO → CEO → 董事长。未入库供应商或合同未完成的紧急付款，请先建立紧急付款事项，已有业务号请从原单申请。</p>
        <Button size="sm" onClick={() => setOpen(true)} data-testid="gf-payment-new">
          发起付款
        </Button>
      </Card>
      <p className="text-[13px] text-ink-2">ERP 在途付款变户后由财务逐笔核对。紧急特批换户后原授权余款失效，须在对应付款单重新取得三岗授权。</p>
      <PaymentControls meta={meta} />
      <AuthorityPanel
        meta={meta}
        start={(a) => {
          setSource(a);
          setOpen(true);
        }}
      />
      {open && (
        <PaymentDialog
          meta={meta}
          source={source}
          onClose={() => {
            setOpen(false);
            setSource(null);
          }}
        />
      )}
    </div>
  );
}

function PaymentDialog({ meta, source, onClose }: { meta: GfMeta; source: PaymentAuthorityView | null; onClose: () => void }) {
  const navigate = useNavigate();
  const { send, onError } = usePaymentOp();
  const [clientKey] = useState(uuid);
  const mine = useQuery({ queryKey: ['gf', 'docs', 'mine'], queryFn: () => api.get<GfDocCard[]>('/api/gf/docs?box=mine') });
  const contracts = (mine.data ?? []).filter((d) => d.docType === 'contract' && (d.status === 'to_execute' || d.status === 'executing' || d.status === 'backfill_pending' || d.status === 'completed'));
  const [f, setF] = useState({
    title: source?.title ?? '',
    departmentId: source?.departmentId ?? ('' as number | ''),
    category: source?.category ?? ('service' as PaymentCategory),
    contractDocId: source?.contractDocId ?? ('' as number | ''),
    paymentNode: source?.paymentNode ?? '',
    payeeName: source?.payeeName ?? '',
    payeeAccount: '',
    amount: '',
    acceptanceBasis: '',
    prepay: source?.prepay ?? false,
    invoice: 'received' as InvoiceState,
    invoiceNo: '',
    abnormal: false,
  });
  const amountCents = yuanToCents(f.amount);
  const m = useMutation({
    mutationFn: () =>
      send<{ docId: number }>('/api/gf/payments', {
        clientKey,
        title: f.title,
        departmentId: f.departmentId,
        category: f.category,
        contractDocId: f.contractDocId || null,
        paymentNode: f.paymentNode,
        payeeName: f.payeeName,
        payeeAccount: f.payeeAccount || null,
        amountCents,
        acceptanceBasis: f.acceptanceBasis,
        prepay: f.prepay,
        invoice: f.invoice,
        invoiceNo: f.invoiceNo,
        abnormal: f.abnormal,
        authorizationNo: source?.bizNo,
        supplierId: source?.supplierId ?? null,
      }),
    onSuccess: (r) => navigate(`/oa/gov/${r.docId}`),
    onError,
  });
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-2xl"
      title="发起付款"
      description="付款按含税金额；同一合同已付 + 在途不超过合同含税金额，同一收款方同一发票号只付一次"
      footer={
        <DialogActions
          onCancel={onClose}
          variant="secondary"
          loading={m.isPending}
          disabled={!f.title || !f.departmentId || !amountCents || (source ? amountCents > source.availableCents || f.payeeAccount.length < 6 : !!f.contractDocId && !f.paymentNode)}
          onClick={() => m.mutate()}
          data-testid="gf-payment-submit"
        >
          提交
        </DialogActions>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {source ? (
          <div className="space-y-2 text-[14px] sm:col-span-2">
            <p>
              {source.bizNo} · {source.title} · {source.payeeName} · 户名 {source.accountName} {source.accountMasked} · 可申请 <Money cents={source.availableCents} />
            </p>
            <Field label="确认授权收款账号">
              <Input value={f.payeeAccount} inputMode="numeric" maxLength={30} onChange={(e) => set({ payeeAccount: e.target.value.replace(/\D/g, '') })} />
            </Field>
            {source.paymentNode && <p>付款节点 {source.paymentNode}</p>}
          </div>
        ) : (
          <>
            <Field label="付款事项">
              <Input value={f.title} onChange={(e) => set({ title: e.target.value })} />
            </Field>
            <Field label="主责部门">
              <Select value={f.departmentId} onChange={(e) => set({ departmentId: e.target.value ? Number(e.target.value) : '' })}>
                <option value="">请选择</option>
                <Options of={meta.departments} />
              </Select>
            </Field>
            <Field label="类别">
              <Select value={f.category} onChange={(e) => set({ category: e.target.value as PaymentCategory })}>
                <Options of={PAYMENT_CATEGORIES} label={(x) => PAYMENT_CATEGORY_LABELS[x]} />
              </Select>
            </Field>
            <Field label="关联合同">
              <Select
                value={f.contractDocId}
                onChange={(e) => set({ contractDocId: e.target.value ? Number(e.target.value) : '', paymentNode: '', acceptanceBasis: '', prepay: false, payeeName: '', payeeAccount: '' })}
              >
                <option value="">无合同</option>
                <Options of={contracts} label={(d) => `${d.bizNo} ${d.title}`} />
              </Select>
            </Field>
            {f.contractDocId ? (
              <PaymentNodePicker id={f.contractDocId} value={f.paymentNode} onChange={(paymentNode, prepay, acceptanceBasis) => set({ paymentNode, prepay, acceptanceBasis })} />
            ) : (
              <>
                <Field label="收款方">
                  <Input value={f.payeeName} onChange={(e) => set({ payeeName: e.target.value })} />
                </Field>
                <Field label="收款账号">
                  <Input className="num" value={f.payeeAccount} onChange={(e) => set({ payeeAccount: e.target.value.replace(/\D/g, '') })} />
                </Field>
              </>
            )}
          </>
        )}
        <Field label="金额（元，含税）">
          <Input inputMode="decimal" value={f.amount} onChange={(e) => set({ amount: e.target.value })} />
        </Field>
        <Field label="验收 / 对账依据">
          <Input readOnly={!!f.contractDocId && !source} value={f.acceptanceBasis} onChange={(e) => set({ acceptanceBasis: e.target.value })} placeholder="验收单号、对账单号" />
        </Field>
        <Field label="发票">
          <Select value={f.invoice} onChange={(e) => set({ invoice: e.target.value as InvoiceState })}>
            <Options of={INVOICE_STATES} label={(x) => INVOICE_STATE_LABELS[x]} />
          </Select>
        </Field>
        {f.invoice === 'received' && (
          <Field label="发票号">
            <Input value={f.invoiceNo} onChange={(e) => set({ invoiceNo: e.target.value })} />
          </Field>
        )}
        <label className="flex items-center gap-2 text-[14px] text-ink">
          <input type="checkbox" disabled={!!f.contractDocId || !!source} checked={f.prepay} onChange={(e) => set({ prepay: e.target.checked })} />
          预付款
        </label>
        <label className="flex items-center gap-2 text-[14px] text-ink">
          <input type="checkbox" checked={f.abnormal} onChange={(e) => set({ abnormal: e.target.checked })} />
          {source ? '标记异常' : '异常（加 CFO / 走高额链）'}
        </label>
      </div>
    </Dialog>
  );
}

export function PaymentPanel({ doc, onDone }: { doc: GfDocDetail; onDone: () => void }) {
  const toast = useToast();
  const { send, onError: writeError } = usePaymentOp();
  const [name, setName] = useState('');
  const [at, setAt] = useState('');
  const [checked, setChecked] = useState(false);
  const [reauthKey, setReauthKey] = useState(uuid);
  const q = useQuery({ queryKey: ['gf', 'payment', doc.id, doc.version], queryFn: () => api.get<PaymentView>(`/api/gf/payments/${doc.id}`) });
  const [clientKey, setClientKey] = useState(uuid);
  const [amount, setAmount] = useState('');
  const [bankRef, setBankRef] = useState('');
  const [account, setAccount] = useState('');
  const [invoiceNo, setInvoiceNo] = useState('');
  const [reauthReason, setReauthReason] = useState('');
  const [newName, setNewName] = useState('');
  const [newAccount, setNewAccount] = useState('');
  const done = () => {
    setClientKey(uuid());
    setReauthKey(uuid());
    setAt('');
    setChecked(false);
    setName('');
    setAmount('');
    setBankRef('');
    setAccount('');
    q.refetch();
    onDone();
  };
  const onError = (e: unknown) => toast({ tone: 'error', title: '没有办成', body: errorMessage(e) });
  const amountCents = yuanToCents(amount);
  const payM = useMutation({
    mutationFn: () =>
      send(`/api/gf/payments/${doc.id}/pay`, {
        clientKey,
        amountCents,
        bankRef,
        accountConfirm: account,
        paidAt: at ? parseStoreWall(at)?.toISOString() : undefined,
        ...(q.data?.path === 'emergency' ? { consentChecked: checked, nameConfirm: name } : {}),
      }),
    onSuccess: done,
    onError: writeError,
  });
  // 换户以后旧授权失效：发起 部门负责人 → 财总 → CFO 三岗重新授权（业财法 V2.0 第 1 批，原来的「财务一人重新确认」已停用）
  const reM = useMutation({
    mutationFn: () =>
      send(`/api/gf/payments/${doc.id}/reauthorize`, {
        clientKey: reauthKey,
        reason: reauthReason,
        accountName: !q.data?.supplierId && newName.trim() ? newName.trim() : undefined,
        payeeAccount: q.data?.supplierId ? null : newAccount || null,
      }),
    onSuccess: () => {
      setReauthReason('');
      setNewAccount('');
      setNewName('');
      done();
    },
    onError: writeError,
  });
  const invM = useMutation({ mutationFn: () => api.post(`/api/gf/payments/${doc.id}/invoice`, { invoiceNo }), onSuccess: done, onError });
  const v = q.data;
  if (!v) return q.isError ? <p className="text-clay">{errorMessage(q.error)}</p> : null;
  const left = v.amountCents - v.paidCents;
  return (
    <Card className="space-y-2 p-4" data-testid="gf-payment-panel">
      <PaymentPending />
      <p className="flex flex-wrap items-center gap-2 text-[14px]">
        <Badge tone="lake">{PATH_LABELS[v.path]}</Badge>
        {v.contractNo && <span className="num text-ink-2">合同 {v.contractNo}</span>}
        {v.specialNo && <Badge tone="clay">特批 {v.specialNo}</Badge>}
        {v.reauth?.status === 'pending' ? <Badge tone="clay">重新授权中（部门负责人 → 财总 → CFO）</Badge> : v.authStale && <Badge tone="clay">旧授权已失效</Badge>}
        {v.reauth?.status === 'approved' && !v.authStale && <Badge tone="moss">已重新授权</Badge>}
      </p>
      {v.authStale && (
        <p className="text-[13px] text-clay" data-testid="gf-payment-stale">
          {v.authStale}
        </p>
      )}
      {v.reauth && (
        <p className="text-[12.5px] text-ink-3">
          重新授权：尾号 <span className="num">{v.reauth.previousMasked}</span> → {v.reauth.accountName} <span className="num">{v.reauth.accountMasked}</span> · {v.reauth.reason} ·{' '}
          {v.reauth.requestedByName} {formatDateTime(v.reauth.at)}
        </p>
      )}
      <p className="text-[13px] text-ink-2">
        收款方 {v.payeeName} · 户名 {v.accountName} · 账号 <span className="num">{v.payeeAccountMasked}</span> · 申请 <Money cents={v.amountCents} className="text-[13px]" /> · 已付{' '}
        <Money cents={v.paidCents} className="text-[13px]" />
        {v.specialRemainingCents !== null && (
          <>
            {' '}
            · 上限减累计实付 <Money cents={v.specialRemainingCents} className="text-[13px]" />
          </>
        )}
        {' · '}
        {INVOICE_STATE_LABELS[v.invoice]}
        {v.invoiceNo && ` ${v.invoiceNo}`}
      </p>
      {v.authorization && (
        <>
          <p className="text-[14px]">
            <Link to={`/oa/gov/${v.authorization.id}`} className="text-pine underline">
              原授权
            </Link>{' '}
            · {v.authorization.reasons.join(' · ')} · 累计实付 <Money cents={v.authorization.paidCents} /> · 在途 <Money cents={v.authorization.pendingCents} /> · 可新申请{' '}
            <Money cents={v.authorization.availableCents} />
          </p>
        </>
      )}
      {v.history.length > 0 && (
        <details className="text-[13px]">
          <summary>授权与执行历史</summary>
          {v.history.map((h, i) => (
            <p key={i}>
              {formatDateTime(h.at)} · {h.by} · {EVENT_LABELS[h.action] ?? h.action} {h.note}
            </p>
          ))}
        </details>
      )}
      {v.payouts.map((o) => (
        <PayoutRow key={o.id} view={v} o={o} done={done} />
      ))}
      {v.canPay &&
        !doc.paused &&
        !doc.authorizationIssue &&
        left > 0 &&
        !v.needsReconfirm &&
        !v.authStale &&
        (doc.status === 'to_execute' || doc.status === 'executing' || doc.status === 'special_backfill') && (
          <div className="grid gap-2 sm:grid-cols-4" data-testid="gf-pay-form">
            <Input inputMode="decimal" placeholder={`金额（最多 ¥${(left / 100).toFixed(2)}）`} value={amount} onChange={(e) => setAmount(e.target.value)} />
            <Input placeholder="银行流水号" value={bankRef} onChange={(e) => setBankRef(e.target.value)} />
            <Input className="num" placeholder="重新输入收款账号核验" value={account} onChange={(e) => setAccount(e.target.value.replace(/\D/g, ''))} />
            <Field label="实付时间（留空按当前）">
              <Input type="datetime-local" step={1} value={at} onChange={(e) => setAt(e.target.value)} />
            </Field>
            {v.path === 'emergency' && (
              <>
                <Input value={name} placeholder="重新输入收款户名" onChange={(e) => setName(e.target.value)} />
                <label className="flex items-center gap-2 text-[14px] sm:col-span-3">
                  <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                  已核对原件、三岗同意、用途、金额及收款资料
                </label>
              </>
            )}
            <Button
              loading={payM.isPending}
              disabled={!amountCents || amountCents > left || bankRef.length < 4 || account.length < 6 || !!(at && !parseStoreWall(at)) || (v.path === 'emergency' && (!name.trim() || !checked))}
              onClick={() => payM.mutate()}
            >
              登记实付
            </Button>
          </div>
        )}
      {v.canReauthorize && !doc.paused && (
        <div className="grid gap-2 sm:grid-cols-3" data-testid="gf-reauth-form">
          <Input placeholder="重新授权的原因（例如：供应商换开户行）" value={reauthReason} maxLength={200} onChange={(e) => setReauthReason(e.target.value)} />
          {!v.supplierId && <Input placeholder="新户名（不变可留空）" value={newName} maxLength={80} onChange={(e) => setNewName(e.target.value)} />}
          {!v.supplierId && <Input className="num" placeholder="重新输入收款账号" value={newAccount} onChange={(e) => setNewAccount(e.target.value.replace(/\D/g, ''))} />}
          <Button size="sm" loading={reM.isPending} disabled={reauthReason.trim().length < 2 || (!v.supplierId && newAccount.length < 6)} onClick={() => reM.mutate()} data-testid="gf-reauth-submit">
            发起重新授权{v.authorization ? '（特批）' : ''}
          </Button>
        </div>
      )}
      {v.invoice !== 'received' && (
        <div className="flex gap-2">
          <Input placeholder="补发票号" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} />
          <Button size="sm" disabled={invoiceNo.length < 4} loading={invM.isPending} onClick={() => invM.mutate()}>
            补发票
          </Button>
        </div>
      )}
    </Card>
  );
}
