// B 13、21、24、38。只展示服务端核出的履约节点、已签合同和可办理项。
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { GfMeta } from '@shared/govflow';
import { formatAmount } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { uuid } from '../../lib/utils';
import { Button, Card, Field, Input, Options, Select } from '../../components/ui';
import { useToast } from '../../components/Toast';

const url = '/api/gf/payment-controls';
const money = (c: number) => '¥' + formatAmount(c);
type Stage = { stage: string; label: string; planned: number; due: number; paid: number; inFlight: number; room: number; acceptanceId: number | null; reason: string };
type Plan = { contractNo: string; version: number; ceiling: number; paid: number; inFlight: number; available: number; priorUnallocated: number; stages: Stage[] };
type Options = { plan: Plan | null; candidates: { contractId: number; contractNo: string; title: string; totalCents: number; signedOn: string; bankOk: boolean }[] };
type Board = {
  staffId: number;
  storeId: number;
  contracts: { id: number; title: string; bizNo: string; departmentId: number; linked: boolean }[];
  tasks: {
    specialId: number;
    specialNo: string;
    departmentId: number;
    ownerId: number;
    approvedOn: string;
    dueOn: string;
    late: boolean;
    amountCents: number;
    contractDocId: number | null;
    cancelled: boolean;
    canResolve: boolean;
    canUnlock: boolean;
  }[];
  reviews: { id: number; no: string; stamp: string; amountCents: number; bankPayee: string; bankName: string; tail: string; blocked: string }[];
};
const useOptions = (id: number) => useQuery({ queryKey: ['gf', 'payment-controls', id], queryFn: () => api.get<Options>(url + '/contracts/' + id), enabled: !!id });

export function PaymentNodePicker({ id, value, onChange }: { id: number; value: string; onChange: (stage: string, prepay: boolean, acceptanceBasis: string) => void }) {
  const q = useOptions(id);
  const plan = q.data?.plan;
  if (!plan)
    return (
      <p className="text-[13px] text-ink-2" role="status">
        {q.error ? errorMessage(q.error) : q.isPending ? '正在核对签署与履约记录…' : '请先由财务在付款页关联已签 ERP 合同。'}
      </p>
    );
  const chosen = plan.stages.find((x) => x.stage === value);
  return (
    <section className="space-y-2 rounded-md bg-paper-2 p-3 text-[13px] sm:col-span-2">
      <p>
        {plan.contractNo} 第 {plan.version} 版 · 上限 {money(plan.ceiling)} · 已付 {money(plan.paid)} · 在途 {money(plan.inFlight)} · 合同余额 {money(plan.available)}
      </p>
      {plan.priorUnallocated > 0 && <p>含未分段付款及在途 {money(plan.priorUnallocated)}</p>}
      <Field label="付款节点">
        <Select
          value={value}
          onChange={(e) => {
            const node = plan.stages.find((x) => x.stage === e.target.value);
            onChange(node?.stage ?? '', node?.stage === 'prepay', node?.acceptanceId ? 'ERP 验收 #' + node.acceptanceId : '');
          }}
        >
          <option value="">选择已到期节点</option>
          {plan.stages.map((x) => (
            <option key={x.stage} value={x.stage} disabled={!x.room}>
              {x.label} · 可付 {money(x.room)}
            </option>
          ))}
        </Select>
      </Field>
      {chosen && (
        <p>
          计划 {money(chosen.planned)} · 到期 {money(chosen.due)} · 已付 {money(chosen.paid)} · 其他在途 {money(chosen.inFlight)} · 本次可付 {money(chosen.room)}
          {chosen.acceptanceId ? ' · 验收 #' + chosen.acceptanceId : ' · 已签预付'}
        </p>
      )}
      {plan.stages
        .filter((x) => !x.room)
        .map((x) => (
          <p key={x.stage}>
            {x.label} · {x.reason}
          </p>
        ))}
    </section>
  );
}

const labels = { link: '关联合同', attach: '核实补齐', cancel: '核实未付并撤销', unlock: 'CFO 复核解锁', review: '确认新账户' } as const;
type Action = { op: keyof typeof labels; id: number; contractId?: number; stamp?: string; confirmedUnpaid?: boolean };
type Request = Action & { clientKey: string; reason: string; storeId: number };
const ops = createLocalOps('yuzu.gf.paymentControls.v1', {
  accept: (o) => {
    const b = o.body as Request | null;
    return (
      o.method === 'POST' &&
      o.url === url &&
      !!b &&
      Object.hasOwn(labels, b.op) &&
      Number.isSafeInteger(b.id) &&
      b.id > 0 &&
      b.clientKey === o.key &&
      typeof b.reason === 'string' &&
      (b.op === 'link' || b.op === 'attach' ? Number.isSafeInteger(b.contractId) : b.op === 'review' ? b.confirmedUnpaid === true && typeof b.stamp === 'string' : true)
    );
  },
});

export function PaymentControls({ meta }: { meta: GfMeta }) {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['gf', 'payment-controls'], queryFn: () => api.get<Board>(url) });
  const board = q.data;
  const [contract, setContract] = useState(0);
  const [chosen, setChosen] = useState<Record<number, number>>({});
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const options = useOptions(contract);
  const pending = ops.useOps().filter((o) => o.staffId === board?.staffId && (o.body as Request).storeId === board?.storeId);
  const send = useMutation({
    mutationFn: (op: Omit<LocalOp, 'createdAt'>) => ops.send(op),
    onSuccess: () => {
      setAction(null);
      setReason('');
      setContract(0);
      setChosen({});
      setConfirmed(false);
      void qc.invalidateQueries({ queryKey: ['gf'] });
      toast({ tone: 'success', title: '已登记，清单已更新' });
    },
    onError: (e) => toast({ tone: 'error', title: '请核对办理结果', body: errorMessage(e) }),
  });
  if (!board) return <p role="status">{q.error ? errorMessage(q.error) : '正在读取付款待办…'}</p>;
  const choose = (a: Action) => {
    setAction(a);
    setReason('');
    setConfirmed(false);
  };
  const available = board.contracts.filter((c) => !c.linked);
  const actionLabel = (a: Action) => labels[a.op] + ' #' + a.id + (a.contractId ? ' · 合同 #' + a.contractId : '');
  const submit = (a: Action) => {
    const key = uuid();
    const body: Request = { ...a, clientKey: key, reason, storeId: board.storeId, ...(a.op === 'review' ? { confirmedUnpaid: confirmed } : {}) };
    send.mutate({ key, method: 'POST', url, body, staffId: board.staffId, summary: actionLabel(a) });
  };
  return (
    <div className="space-y-3 text-[14px]" data-testid="gf-payment-controls">
      {pending.map((o) => (
        <Card key={o.key} className="space-y-2 p-4">
          <p>
            结果待确认 · {actionLabel(o.body as Request)} · {(o.body as Request).reason}
          </p>
          <Button size="sm" loading={send.isPending} onClick={() => send.mutate(o)}>
            原样重提
          </Button>
        </Card>
      ))}
      {!!available.length && (
        <Card className="space-y-2 p-4">
          <Field label="匹配已签合同">
            <Select
              value={contract}
              onChange={(e) => {
                setContract(Number(e.target.value));
                setAction(null);
              }}
            >
              <option value={0}>选择业财法合同</option>
              <Options of={available} label={(c) => `${c.bizNo} ${c.title}`} />
            </Select>
          </Field>
          {!!contract && options.error && <p>{errorMessage(options.error)}</p>}
          {!!contract && options.data && !options.data.candidates.length && <p>未找到主体、部门、相对方和总额相符的 ERP 已签合同，请核对签署记录。</p>}
          {options.data?.candidates.map((c) => (
            <div className="flex flex-wrap items-center gap-2" key={c.contractId}>
              <span>
                {c.contractNo} {c.title} · {c.signedOn} 签署 · {money(c.totalCents)}
              </span>
              <Button size="sm" disabled={!c.bankOk} onClick={() => choose({ op: 'link', id: contract, contractId: c.contractId })}>
                {c.bankOk ? '核对关联' : '请先复核账户'}
              </Button>
            </div>
          ))}
        </Card>
      )}
      {!!board.reviews.length && (
        <Card className="space-y-3 p-4">
          <h3 className="font-bold">ERP 在途换户重核</h3>
          {board.reviews.map((r) => (
            <div className="flex flex-wrap items-center gap-2" key={r.id}>
              <span>
                {r.no} · 申请 {money(r.amountCents)} · {r.bankPayee} {r.bankName} 尾号 {r.tail}
              </span>
              {r.blocked ? (
                <span>{r.blocked}</span>
              ) : (
                <Button size="sm" onClick={() => choose({ op: 'review', id: r.id, stamp: r.stamp })}>
                  重新确认
                </Button>
              )}
            </div>
          ))}
        </Card>
      )}
      <Card className="space-y-3 p-4">
        <h3 className="font-bold">后补合同 · {board.tasks.length} 笔待办</h3>
        <p className="text-[13px] text-ink-2">特批通过后 5 个工作日内补齐。逾期暂停责任部门新增特批，补齐后由 CFO 逐笔复核解锁。</p>
        {board.tasks.map((t) => (
          <div className="space-y-2 border-t border-line pt-3" key={t.specialId}>
            <p>
              {t.specialNo} · {meta.departments.find((d) => d.id === t.departmentId)?.name} · {meta.staff.find((s) => s.id === t.ownerId)?.name} · {money(t.amountCents)}
            </p>
            <p>
              {t.approvedOn} 通过 · {t.dueOn} 到期 {t.late ? ' · 已限制新增特批' : ''} {t.cancelled ? ' · 未付已撤销' : t.contractDocId ? ' · 已核实合同 #' + t.contractDocId : ''}
            </p>
            {t.canResolve && (
              <>
                <Select
                  aria-label="后补已签合同"
                  value={chosen[t.specialId] ?? 0}
                  onChange={(e) => {
                    setChosen({ ...chosen, [t.specialId]: Number(e.target.value) });
                    setAction(null);
                  }}
                >
                  <option value={0}>选择已签合同</option>
                  <Options of={board.contracts.filter((c) => c.departmentId === t.departmentId)} label={(c) => `${c.bizNo} ${c.title}`} />
                </Select>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={!chosen[t.specialId]} onClick={() => choose({ op: 'attach', id: t.specialId, contractId: chosen[t.specialId] })}>
                    核实补齐
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => choose({ op: 'cancel', id: t.specialId })}>
                    核实未付并撤销
                  </Button>
                </div>
              </>
            )}
            {t.canUnlock && (
              <Button size="sm" onClick={() => choose({ op: 'unlock', id: t.specialId })}>
                复核解锁
              </Button>
            )}
          </div>
        ))}
      </Card>
      {action && (
        <Card className="space-y-2 p-4">
          <h3 className="font-bold">{actionLabel(action)}</h3>
          {action.op === 'review' && (
            <label className="flex gap-2">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              已核对网银受理及历史实付，确认剩余款项未付且旧指令已停用
            </label>
          )}
          <Field label="核对依据">
            <Input maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button size="sm" variant="ghost" onClick={() => setAction(null)}>
            取消
          </Button>
          <Button size="sm" disabled={!!pending.length || reason.trim().length < 2 || (action.op === 'review' && !confirmed)} loading={send.isPending} onClick={() => submit(action)}>
            确认办理
          </Button>
        </Card>
      )}
    </div>
  );
}
