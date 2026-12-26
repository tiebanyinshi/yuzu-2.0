import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GfMeta } from '@shared/govflow';
import { PAYMENT_CATEGORIES, PAYMENT_CATEGORY_LABELS, PAYMENT_SEATS, PAYMENT_SEAT_NAMES, type PaymentAuthorityView, type PaymentCategory } from '@shared/govflow-payment';
import { api, errorMessage } from '../../lib/api';
import { formatDateTime, uuid } from '../../lib/utils';
import { parseStoreWall } from '../../lib/storeTime';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Options, Select } from '../../components/ui';
import { yuanToCents } from './money';
import { PaymentPending, usePaymentOp } from './PaymentOps';

const path = '/api/gf/payment-authorizations';
type Authority = PaymentAuthorityView;

export function AuthorityPanel({ meta, start }: { meta: GfMeta; start?: (a: Authority) => void }) {
  const q = useQuery({ queryKey: ['gf', 'payment-authorizations'], queryFn: () => api.get<Authority[]>(path) });
  const [newDraft, setNew] = useState(false);
  const [editing, edit] = useState<Authority | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const { send, onError } = usePaymentOp();
  const submit = useMutation({
    mutationFn: (bizNo: string) => send(path, { clientKey: uuid(), channel: 'oa', bizNo }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['gf'] });
      toast({ tone: 'success', title: '请在原单查看签署进度' });
    },
    onError,
  });
  return (
    <>
      <PaymentPending />
      <Card className="space-y-3 p-4 text-[14px]" data-testid="gf-authorities">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-bold">紧急付款与零采授权</h2>
          <Button size="sm" onClick={() => setNew(true)}>
            新建紧急付款事项
          </Button>
        </div>
        <p className="text-ink-2">同一事项只取一个业务号。部门负责人、财总、CFO 依次签齐，出纳独立核验。微信截图和 OA 说明按每笔实付后 5 个工作日补齐。零采请沿用原单。</p>
        {q.isError && (
          <p className="text-clay">
            {errorMessage(q.error)}{' '}
            <Button size="sm" onClick={() => q.refetch()}>
              重新加载
            </Button>
          </p>
        )}
        {q.data?.map((a) => (
          <div key={a.id} className="space-y-1.5 border-t border-line pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <Link className="font-semibold text-pine underline" to={`/oa/gov/${a.id}`}>
                {a.bizNo} · {a.title}
              </Link>
              <Badge tone={a.revision > 1 ? 'clay' : a.approved ? 'moss' : 'ember'}>{a.revision > 1 ? '原授权失效' : a.approved ? '已签齐' : a.wechat.length ? '待出纳核验' : '待签齐'}</Badge>
            </div>
            <p className="break-words text-ink-2">
              {a.reasons.join(' · ')} · {a.payeeName} {a.accountName !== a.payeeName && `（户名 ${a.accountName}）`} {a.accountMasked}
              {a.prepay && ' · 预付款'} {a.paymentNode && ` · ${a.paymentNode}`}
            </p>
            <p className="flex flex-wrap items-center gap-2">
              上限 <Money cents={a.amountCents} />
              {!a.petty && (
                <>
                  {' '}
                  在途 <Money cents={a.pendingCents} /> 实付 <Money cents={a.paidCents} /> 可申请 <Money cents={a.availableCents} />
                </>
              )}
            </p>
            {a.wechat.map((s, i) => (
              <p key={s.seat} className="text-[13px] text-ink-2">
                {PAYMENT_SEAT_NAMES[i]} · {s.name} 微信同意 · {formatDateTime(s.at)}
              </p>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              {a.owner && !a.approved && a.revision === 1 && !a.petty && !a.wechat.length && (
                <Button size="sm" loading={submit.isPending} onClick={() => submit.mutate(a.bizNo)}>
                  OA 发起顺签
                </Button>
              )}
              {a.owner && a.revision === 1 && !a.wechat.length && !a.paidCents && (
                <Button size="sm" variant="secondary" onClick={() => edit(a)}>
                  登记微信同意
                </Button>
              )}
              {a.canVerify && (
                <Button size="sm" onClick={() => edit(a)}>
                  出纳核验原件
                </Button>
              )}
              {a.owner &&
                a.availableCents > 0 &&
                (start ? (
                  <Button size="sm" onClick={() => start(a)}>
                    申请分笔付款
                  </Button>
                ) : (
                  <Link to="/oa/gov?box=payments" className="text-pine underline">
                    去付款页
                  </Link>
                ))}
              {a.payments.map((p) => (
                <Link className="text-pine underline" key={p.id} to={`/oa/gov/${p.id}`}>
                  付款单 {p.bizNo}
                </Link>
              ))}
            </div>
          </div>
        ))}
      </Card>
      {newDraft && <AuthorityDraft meta={meta} close={() => setNew(false)} />}
      {editing && <ConsentDialog meta={meta} a={editing} close={() => edit(null)} />}
    </>
  );
}

function AuthorityDraft({ meta, close }: { meta: GfMeta; close: () => void }) {
  const [f, set] = useState({
    title: '',
    reason: '',
    amount: '',
    departmentId: 0,
    category: 'service' as PaymentCategory,
    paymentNode: '',
    prepay: false,
    payeeName: '',
    payeeAccount: '',
    supplierId: '',
    contractDocId: '',
  });
  const [clientKey] = useState(uuid);
  const { send, onError } = usePaymentOp();
  const qc = useQueryClient();
  const toast = useToast();
  const amountCents = yuanToCents(f.amount);
  const m = useMutation({
    mutationFn: () =>
      send<{ bizNo: string }>(path + '/draft', {
        clientKey,
        title: f.title,
        departmentId: f.departmentId,
        category: f.category,
        prepay: f.prepay,
        paymentNode: f.paymentNode,
        amountCents,
        reason: f.reason,
        supplierId: Number(f.supplierId) || null,
        contractDocId: Number(f.contractDocId) || null,
        payeeName: f.payeeName,
        payeeAccount: f.payeeAccount,
      }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['gf'] });
      toast({ tone: 'success', title: '已建立原事项，请选择 OA 顺签或登记微信同意', body: r.bizNo });
      close();
    },
    onError,
  });
  const text = (k: 'title' | 'amount' | 'reason' | 'payeeName' | 'payeeAccount' | 'supplierId' | 'contractDocId' | 'paymentNode', label: string, numeric = false) => (
    <Field label={label}>
      <Input inputMode={numeric ? 'numeric' : k === 'amount' ? 'decimal' : 'text'} value={f[k]} onChange={(e) => set({ ...f, [k]: numeric ? e.target.value.replace(/\D/g, '') : e.target.value })} />
    </Field>
  );
  return (
    <Dialog
      open
      title="紧急付款原事项"
      onClose={close}
      description="主体取当前门店。分次支付填本次授权总额，换户须重签。"
      footer={
        <Button
          disabled={!amountCents || !f.departmentId || f.title.trim().length < 2 || f.reason.trim().length < 2 || !f.payeeName || f.payeeAccount.length < 6}
          loading={m.isPending}
          onClick={() => m.mutate()}
        >
          建立业务号
        </Button>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {text('title', '付款用途')}
        {text('reason', '紧急原因')}
        <Field label="费用部门">
          <Select value={f.departmentId} onChange={(e) => set({ ...f, departmentId: Number(e.target.value) })}>
            <option value={0}>请选择</option>
            <Options of={meta.departments} />
          </Select>
        </Field>
        <Field label="类别">
          <Select value={f.category} onChange={(e) => set({ ...f, category: e.target.value as PaymentCategory })}>
            <Options of={PAYMENT_CATEGORIES} label={(k) => PAYMENT_CATEGORY_LABELS[k]} />
          </Select>
        </Field>
        {text('amount', '授权上限（元，含税）')}
        {text('payeeName', '收款方名称')}
        {text('payeeAccount', '收款账号', true)}
        {text('supplierId', '已有供应商 ID（选填）', true)}
        {text('contractDocId', '关联合同事项 ID（选填）', true)}
        {text('paymentNode', '付款节点（选填）')}
        <label className="flex items-center gap-2 text-[14px]">
          <input type="checkbox" checked={f.prepay} onChange={(e) => set({ ...f, prepay: e.target.checked })} />
          预付款
        </label>
      </div>
    </Dialog>
  );
}

function ConsentDialog({ a, meta, close }: { a: Authority; meta: GfMeta; close: () => void }) {
  const [clientKey] = useState(uuid);
  const [rows, setRows] = useState(() => PAYMENT_SEATS.map((seat) => ({ seat, staffId: 0, at: '', opinion: 'agree' })));
  const [name, setName] = useState('');
  const [account, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [checked, setChecked] = useState(false);
  const { send, onError } = usePaymentOp();
  const qc = useQueryClient();
  const toast = useToast();
  const m = useMutation({
    mutationFn: () =>
      send(path, {
        clientKey,
        bizNo: a.bizNo,
        ...(a.canVerify
          ? { channel: 'verify', nameConfirm: name, amountCents: yuanToCents(amount), accountConfirm: a.petty ? null : account, consentChecked: checked }
          : { channel: 'wechat', confirmations: rows.map((r) => ({ ...r, at: parseStoreWall(r.at)?.toISOString() })) }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['gf'] });
      toast({ tone: 'success', title: a.canVerify ? '已核验，沿用原单签署' : '已登记，等待出纳核验' });
      close();
    },
    onError,
  });
  return (
    <Dialog
      open
      title={a.canVerify ? '出纳核验微信原件' : '登记三岗微信同意'}
      description={`${a.bizNo} · ${a.title} · ${a.payeeName} ${a.accountMasked}`}
      onClose={close}
      footer={
        <Button
          loading={m.isPending}
          disabled={!checked || (a.canVerify ? !name.trim() || !yuanToCents(amount) || (!a.petty && !account) : rows.some((r) => !r.staffId || !parseStoreWall(r.at)))}
          onClick={() => m.mutate()}
        >
          {a.canVerify ? '核验并补记原单签署' : '提交核验'}
        </Button>
      }
    >
      <div className="space-y-3 text-[14px]">
        {a.canVerify ? (
          <>
            {a.wechat.map((r, i) => (
              <p key={r.seat}>
                {PAYMENT_SEAT_NAMES[i]} · {r.name} · 同意 · {formatDateTime(r.at)}
              </p>
            ))}
            <Field label={a.petty ? '核对供应商' : '核对收款户名'}>
              <Input value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            {!a.petty && (
              <Field label="重新输入收款账号">
                <Input inputMode="numeric" value={account} onChange={(e) => setAccount(e.target.value)} />
              </Field>
            )}
            <Field label="核对授权金额（元）">
              <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            </Field>
          </>
        ) : (
          rows.map((r, i) => (
            <div key={r.seat} className="grid gap-2 sm:grid-cols-2">
              <Field label={PAYMENT_SEAT_NAMES[i]!}>
                <Select value={r.staffId} onChange={(e) => setRows(rows.map((x) => (x === r ? { ...x, staffId: Number(e.target.value) } : x)))}>
                  <option value={0}>选择确认人</option>
                  <Options of={meta.staff} />
                </Select>
              </Field>
              <Field label="同意时间（门店时间）">
                <Input type="datetime-local" step={1} value={r.at} onChange={(e) => setRows(rows.map((x) => (x === r ? { ...x, at: e.target.value } : x)))} />
              </Field>
            </div>
          ))
        )}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
          已核对原件，三人按顺序明确同意本事项、金额和收款资料
        </label>
      </div>
    </Dialog>
  );
}
