// 提交退储值申请（docs/WALLET_LOTS.md 第 6 节）：退储值算好以后，要审批的在这里提交。
// 不能原路退的由公司转账：填付款人、收款人、开户行、账号；收款人要和付款人一致，不一致要写原因（CZT8）。
import { useState } from 'react';
import { Send } from 'lucide-react';
import { formatYuan } from '@shared/money';
import { samePerson, type ApprovalNeed } from '@shared/refund-requests';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Notice, Textarea } from '../../components/ui';
import { useRefundOp } from './useRefundOp';

/** 为什么要审批；开过发票的先提示红冲，办不了才提交申请（CZT6） */
export function NeedsNotice({ needs }: { needs: readonly ApprovalNeed[] }) {
  if (needs.some((n) => n.kind === 'invoice')) {
    return (
      <Notice tone="warning" title="先把发票红冲，再来退款" data-testid="refund-needs">
        <ul className="list-disc space-y-0.5 pl-4">
          {needs.map((n) => (
            <li key={n.text}>{n.text}</li>
          ))}
        </ul>
        <p className="mt-1.5">红冲实在办不了的，再提交申请，由店主写明原因放行。</p>
      </Notice>
    );
  }
  return (
    <Notice tone="warning" title="这次要走申请：财务核对，再由店主批准" data-testid="refund-needs">
      <ul className="list-disc space-y-0.5 pl-4">
        {needs.map((n) => (
          <li key={n.text}>{n.text}</li>
        ))}
      </ul>
    </Notice>
  );
}

export function RequestForm({
  member,
  mode,
  reasonName,
  out,
  needs,
  onClose,
  onDone,
}: {
  member: { id: number; name: string };
  mode: 'latest' | 'all';
  reasonName: string;
  out: number;
  needs: readonly ApprovalNeed[];
  onClose: () => void;
  onDone: () => void;
}) {
  const op = useRefundOp();
  const transfer = needs.some((n) => n.kind === 'route');
  const [note, setNote] = useState('');
  const [payerName, setPayer] = useState(member.name);
  const [payeeName, setPayee] = useState(member.name);
  const [payeeBank, setBank] = useState('');
  const [payeeAccount, setAccount] = useState('');
  const [payeeReason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const differs = transfer && !samePerson(payerName, payeeName);
  const errors = {
    payer: transfer && payerName.trim().length < 2 ? '请填当时付款的人' : null,
    payee: transfer && payeeName.trim().length < 2 ? '请填收款人' : null,
    bank: transfer && payeeBank.trim().length < 2 ? '请填开户行' : null,
    account: transfer && payeeAccount.replace(/[\s-]/g, '').length < 6 ? '请填收款账号' : null,
    reason: differs && payeeReason.trim().length < 2 ? '钱要退给付款的人；确实要转给别人的，写明原因' : null,
  };
  const submit = async () => {
    setTried(true);
    if (Object.values(errors).some(Boolean)) return;
    const pay = transfer ? { payerName: payerName.trim(), payeeName: payeeName.trim(), payeeBank: payeeBank.trim(), payeeAccount, payeeReason: differs ? payeeReason.trim() : '' } : {};
    const ok = await op.submit({
      url: `/api/members/${member.id}/refund-requests`,
      body: { mode, reasonName, expectedOut: out, note: note.trim(), ...pay },
      summary: `${member.name}退储值 ${formatYuan(out)}`,
      done: '已提交，等财务核对',
    });
    if (ok) {
      onDone();
      onClose();
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={`${member.name}：申请退储值 ${formatYuan(out)}`}
      description="提交以后要退的余额先锁住，不能消费；驳回或撤回就解开。"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={op.busy}>
            取消
          </Button>
          <Button variant="primary" icon={<Send className="size-4" />} loading={op.busy} onClick={() => void submit()} data-testid="refund-request-submit">
            提交申请
          </Button>
        </div>
      }
    >
      <div className="grid gap-4">
        <NeedsNotice needs={needs} />
        {transfer && (
          <>
            <Notice tone="info" title="不能原路退：批准后由财务从公司账户转账">
              收款人要和当时付款的人是同一个人。请和客人当面核对姓名和账号。
            </Notice>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="当时付款的人" htmlFor="refund-payer" error={tried ? errors.payer : null}>
                <Input id="refund-payer" value={payerName} maxLength={40} onChange={(e) => setPayer(e.target.value)} />
              </Field>
              <Field label="收款人" htmlFor="refund-payee" error={tried ? errors.payee : null}>
                <Input id="refund-payee" value={payeeName} maxLength={40} onChange={(e) => setPayee(e.target.value)} />
              </Field>
              <Field label="开户行" htmlFor="refund-bank" error={tried ? errors.bank : null}>
                <Input id="refund-bank" value={payeeBank} maxLength={60} placeholder="例如 招商银行深圳分行" onChange={(e) => setBank(e.target.value)} />
              </Field>
              <Field label="收款账号" htmlFor="refund-account" error={tried ? errors.account : null}>
                <Input id="refund-account" inputMode="numeric" className="num" value={payeeAccount} maxLength={50} onChange={(e) => setAccount(e.target.value)} />
              </Field>
            </div>
            {differs && (
              <Field label="为什么转给别人" htmlFor="refund-payee-reason" error={tried ? errors.reason : null} hint="收款人和付款的人不一样，财务和店主会看到这条原因">
                <Textarea id="refund-payee-reason" rows={2} maxLength={200} value={payeeReason} onChange={(e) => setReason(e.target.value)} />
              </Field>
            )}
          </>
        )}
        <Field label="补充说明（选填）" htmlFor="refund-note">
          <Textarea id="refund-note" rows={2} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {op.error && <Notice tone="error" title={op.error} />}
      </div>
    </Dialog>
  );
}
