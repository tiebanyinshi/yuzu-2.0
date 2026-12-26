// 直接在部门资产页上填「用掉了」「报损」（店主 2026-12-23，docs/DEPT_ASSETS.md 第 4 节）：一样的在那一行下面填，勾几样的一起填出一张单。
// 登记的就是原来的耗用单、报损单，审批规则不变；没收到结果的记在页面上方「结果待确认」。

import { useState } from 'react';
import type { InvDoc, WarehouseStockRow } from '@shared/inventory';
import { formatQty } from '@shared/quantity';
import { consumptionNoteMissing } from '@shared/supply';
import { errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useReasons, useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { ReasonChips } from '../../components/ReasonChips';
import { useToast } from '../../components/Toast';
import { Button, Input, Notice } from '../../components/ui';
import { useInvalidateDept } from '../dept-stock/queries';
import { emptyQty, QtyInput, resolveQty, type QtyEntry } from '../inventory/inputs';

export type QuickKind = 'direct_use' | 'damage';
export const QUICK_LABEL: Record<QuickKind, string> = { direct_use: '用掉了', damage: '报损' };

export function QuickDoc({
  kind,
  rows,
  warehouseId,
  deptName,
  onDone,
  onCancel,
}: {
  kind: QuickKind;
  rows: WarehouseStockRow[];
  warehouseId: number;
  deptName: string;
  /** 登记好了，或没收到结果、已经记进「结果待确认」：都收起来 */
  onDone: () => void;
  onCancel: () => void;
}) {
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateDept();
  const damageReasons = useReasons('damageReasons');
  const waiting = useErpRecorded(['inv_doc']);
  const [qty, setQty] = useState<Record<number, QtyEntry>>({});
  const [purpose, setPurpose] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const use = kind === 'direct_use';
  const lines = rows.map((r) => ({ r, entry: qty[r.materialId] ?? emptyQty(), q: resolveQty(qty[r.materialId] ?? emptyQty(), r) }));
  const over = lines.find((l) => l.q.milli !== null && l.q.milli > l.r.stockMilli);
  const bad = lines.find((l) => l.q.error);
  const problem = bad
    ? `「${bad.r.name}」${bad.q.error}`
    : over
      ? `「${over.r.name}」只有 ${formatQty(over.r.stockMilli)} ${over.r.inventoryUnit}`
      : lines.some((l) => !l.q.milli)
        ? rows.length > 1
          ? '每样都要填数量'
          : '填数量'
        : use && !purpose
          ? '选用途'
          : use
            ? consumptionNoteMissing(purpose, note)
              ? '写明用在哪'
              : null
            : note.trim().length < 2
              ? '写报损原因'
              : null;
  const blocked = waiting.length > 0 ? '上一次的结果待确认，请先在页面上方处理' : problem;

  const save = async () => {
    if (blocked || busy) return;
    const key = uuid();
    const what = lines
      .slice(0, 3)
      .map((l) => `${l.r.name} ${formatQty(l.q.milli!)} ${l.r.inventoryUnit}`)
      .join('、');
    const body = {
      clientKey: key,
      action: 'submit',
      docType: kind,
      docDate: session.calendarToday,
      warehouseId,
      note: note.trim(),
      ...(use ? { purpose, handlerId: session.staff.id } : {}),
      lines: lines.map((l) => ({
        materialId: l.r.materialId,
        qtyMilli: l.q.milli,
        enteredQtyMilli: l.q.entered,
        enteredUnit: l.entry.unit === 'pack' ? l.r.purchaseUnit : l.r.inventoryUnit,
      })),
    };
    setBusy(true);
    setError(null);
    try {
      const { doc } = await sendErpOp<{ doc: InvDoc }>({
        key,
        type: 'inv_doc',
        url: '/api/erp/dept-stock/docs',
        body,
        summary: `${deptName} ${use ? '耗用' : '报损'}：${what}${lines.length > 3 ? ` 等 ${lines.length} 样` : ''}`,
        staffName: session.staff.displayName,
      });
      toast({ tone: 'success', title: doc.status === 'confirmed' ? `已记${use ? '耗用' : '报损'}，库存已减` : '已提交，负责人确认后才减库存', body: what });
      onDone();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'error', title: '没收到结果', body: '记在页面上方的「结果待确认」里，查回或按原内容重新提交' });
        onDone();
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
      await invalidate();
    }
  };

  return (
    <form
      className="space-y-3"
      data-testid={`quick-${kind}`}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <ul className="space-y-2">
        {lines.map(({ r, entry, q }, i) => (
          <li key={r.materialId} className={cn(rows.length > 1 && 'grid grid-cols-[minmax(0,1fr)_minmax(150px,200px)] items-center gap-3')}>
            {rows.length > 1 && (
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-bold">{r.name}</span>
                <span className="num block text-[12px] text-ink-3">
                  现有 {formatQty(r.stockMilli)} {r.inventoryUnit}
                </span>
              </span>
            )}
            <QtyInput
              label={`${r.name}${use ? '用掉多少' : '报损多少'}`}
              material={r}
              value={entry}
              onChange={(v) => setQty((c) => ({ ...c, [r.materialId]: v }))}
              invalid={q.milli !== null && q.milli > r.stockMilli}
              autoFocus={i === 0}
              dense
              placeholder={rows.length > 1 ? undefined : use ? '用掉多少' : '报损多少'}
              className={rows.length > 1 ? undefined : 'max-w-xs'}
            />
          </li>
        ))}
      </ul>
      {use ? (
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="用途">
          {session.rules.consumptionPurposes.map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={purpose === p}
              onClick={() => setPurpose(p)}
              className={cn(
                'tap relative h-9 rounded-md border px-3 text-[13px] font-semibold',
                purpose === p ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3',
              )}
            >
              {p}
            </button>
          ))}
        </div>
      ) : (
        <ReasonChips reasons={damageReasons} value={note} onPick={setNote} testId="quick-damage-reasons" />
      )}
      {(!use || purpose === '其他') && (
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder={use ? '用在哪了' : '怎么坏的、丢的'} aria-label={use ? '说明' : '报损原因'} className="h-10" />
      )}
      {error && <Notice tone="error" title={error} />}
      <div className="flex items-center justify-end gap-2">
        {blocked && <span className="min-w-0 flex-1 text-[12.5px] text-ink-3">{blocked}</span>}
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          取消
        </Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!!blocked} data-testid="quick-submit">
          {use ? '确认耗用' : '确认报损'}
        </Button>
      </div>
    </form>
  );
}
