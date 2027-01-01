import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { BadgeCheck } from 'lucide-react';
import { PAYMENT_METHOD_LABELS } from '@shared/labels';
import { formatYuan } from '@shared/money';
import type { SettlementSummary } from '@shared/types';
import { errorMessage } from '../../lib/api';
import { createLocalOps } from '../../lib/localOps';
import { qk } from '../../lib/queries';
import { useSession } from '../../lib/session';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Field, Notice, Textarea } from '../../components/ui';
import { receivedByMethod } from './summary';

type Props = { s: SettlementSummary; version: string; refreshing: boolean };

/** 按门店、经办人和营业日挂载。每次打开都从未勾选开始。 */
export function CloseAction(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="primary" icon={<BadgeCheck className="size-4" />} onClick={() => setOpen(true)}>
        {props.s.closed ? '重新确认日结' : '确认日结'}
      </Button>
      {open && <CloseDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function CloseDialog({ s, version, refreshing, onClose }: Props & { onClose: () => void }) {
  const { store, staff } = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const url = `/api/settlements/${s.businessDate}/close` as const;
  const revision = s.closed?.revision ?? 0;
  const key = `${revision}:${version}`;
  // 版本含上次日结次数，同一版本至多生效一次。丢回包后只能按原备注重提。
  const [ops] = useState(() =>
    createLocalOps(`yuzu.settlement.${store.id}.${staff.id}.${s.businessDate}`, {
      stillRunning: ['SETTLEMENT_BUSY'],
      accept: (op) => {
        const body = op?.body as { version?: string; note?: string } | null;
        return (
          op?.method === 'POST' &&
          op.url === url &&
          /^\d+:[a-f0-9]{64}$/.test(op.key) &&
          body?.version === op.key.split(':')[1] &&
          typeof body?.note === 'string' &&
          body.note.length <= 200 &&
          Object.keys(body).length === 2
        );
      },
    }),
  );
  const records = ops.useOps();
  const pending = records.find((op) => op.key === key && op.staffId === staff.id);
  // 新一次确认已入库，旧版本不能再生效。只清本店、本人、这一天已过期的记录。
  useEffect(() => {
    for (const op of records) {
      if (op.staffId === staff.id && Number(op.key.split(':')[0]) < revision) ops.settle(op.key);
    }
  }, [ops, records, revision, staff.id]);
  const [note, setNote] = useState('');
  const [ack, setAck] = useState({ version, checked: false, changed: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 版本变回原值也不能复活之前的勾选。保留同一天正在输入的备注。
  if (ack.version !== version) setAck({ version, checked: false, changed: true });
  const ready = ack.checked && ack.version === version && !refreshing && !saving;
  const unshifted = s.review?.unshifted;
  const text = pending ? (pending.body as { note: string }).note : note;

  const submit = async () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      if (pending && !ops.list().some((op) => op.key === key && op.staffId === staff.id)) throw new Error('上次提交已在其他页面处理，请刷新核对');
      const result = await ops.send<SettlementSummary>({ method: 'POST', url, key, staffId: staff.id, body: { note: text, version: ack.version }, summary: '确认日结' });
      toast({ tone: 'success', title: '日结已确认', body: `${s.businessDate} · 第 ${result.closed!.revision} 次确认` });
      onClose();
    } catch (err) {
      setAck({ version, checked: false, changed: false });
      setError(errorMessage(err));
    } finally {
      // 取消写入前发起的旧查询，再取最新日结。不能用慢到的提交回包盖掉更新的汇总。
      await qc.invalidateQueries({ queryKey: qk.settlement(s.businessDate) });
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      dismissible={!saving}
      onClose={onClose}
      title={s.closed ? '重新确认日结' : '确认日结'}
      description={`${store.name} · 营业日 ${s.businessDate}${s.isToday ? '（尚未结束）' : ''}`}
      footer={
        <>
          <Button variant="secondary" disabled={saving} onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} disabled={!ready} onClick={submit}>
            确认日结
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ReceiptTotals s={s} />
        {unshifted && unshifted.count > 0 && <Notice tone="warning" title={`其中 ${unshifted.count} 笔结账未归班（${formatYuan(unshifted.total)}），请单独核对`} />}
        {!s.checks.every((c) => c.ok) && <Notice tone="error" title="核对存在差异，请先排查后再确认" />}
        <Field label="日结备注（选填）" htmlFor="close-note">
          <Textarea id="close-note" rows={1} className="min-h-11" value={text} disabled={saving || !!pending} maxLength={200} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {pending ? (
          <Notice tone="warning" title="上次日结结果待确认。请核对后按原备注重提。" />
        ) : error ? (
          <Notice tone="error" title={error}>
            {s.closed && `最近一次确认：${s.closed.closedByName} · 第 ${s.closed.revision} 次${s.closed.note ? ' · ' + s.closed.note : ''}`}
          </Notice>
        ) : (
          ack.changed && <Notice tone="warning" title="日结数据已更新，请重新核对" />
        )}
        <fieldset disabled={saving || refreshing}>
          <ConfirmCheck
            checked={ack.checked}
            onChange={(checked) => {
              setAck({ version, checked, changed: false });
              setError(null);
            }}
          >
            我已按收款方式核对本店当日实收、退款和各项收退
          </ConfirmCheck>
        </fieldset>
      </div>
    </Dialog>
  );
}

function ReceiptTotals({ s }: { s: SettlementSummary }) {
  const { rows, total } = receivedByMethod(s);
  const sum = (list: { amount: number }[]) => list.reduce((n, row) => n + row.amount, 0);
  const other = [
    ['次卡售卡', s.countCards.sales.amount],
    ['次卡退卡', -s.countCards.refunds.amount],
    ['储值退回', -s.memberRefund.principal],
    ['客房、手牌收押金', sum(s.deposits.received)],
    ['客房、手牌退押金', -sum(s.deposits.refunded)],
    ['会员卡收押金', sum(s.cardDeposits.received)],
    ['会员卡退押金', -sum(s.cardDeposits.refunded)],
  ] as const;
  return (
    <div className="space-y-2 text-[13px]">
      <div className="rounded-lg bg-lake-soft/60 px-3 py-2 text-lake">
        <div className="flex flex-wrap items-baseline justify-between gap-x-2 font-bold">
          实收合计
          <Money cents={total} size="key" className="text-[22px]" />
        </div>
        <div className="flex flex-wrap gap-x-3">
          <span>充值 {formatYuan(s.recharge.paid)}</span>
          <span>结账 {formatYuan(rows.reduce((n, row) => n + row.checkout, 0))}</span>
          <span>减退款 {formatYuan(s.business.refunds.total)}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 font-semibold">
        {rows.map((r) => (
          <span key={r.method}>
            {PAYMENT_METHOD_LABELS[r.method]} <Money cents={r.total} />
          </span>
        ))}
      </div>
      {other.some(([, amount]) => amount) && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-line pt-2">
          <span className="font-bold">另行核对</span>
          {other.map(
            ([label, amount]) =>
              amount !== 0 && (
                <span key={label}>
                  {label} <Money cents={amount} signed />
                </span>
              ),
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 text-ink-3">
        <span>储值消费 {formatYuan(s.consume.total)}</span>
        <span>撤销恢复 {formatYuan(s.reversal.principal + s.reversal.bonus)}</span>
      </div>
    </div>
  );
}
