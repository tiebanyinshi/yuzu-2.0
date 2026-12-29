// 收货一起验收同一供应商的几张采购单（店主 2026-12-12，docs/INBOUND.md 第 7 节）：
//   · ReceiptPoPicker：表头的「关联采购单」可以选几张，选好的列成小标签、能单独移出；
//   · ReceiptPoCheck：明细与关联的采购单对不上（另加、删掉、数量不同）时的提醒，确认收货前要勾「已核对」（IB16）。
// 提交后服务端按「采购单 × 入库仓库」拆成几张收货单一起生效（receipt-batch.ts）。

import { CircleAlert, X } from 'lucide-react';
import { formatQty } from '@shared/quantity';
import type { ReceiptDiff } from '@shared/inbound';
import { Button, ConfirmCheck, Field, Notice, Select } from '../../components/ui';

export interface PoChoice {
  id: number;
  docNo: string;
  summary?: string;
}

export function ReceiptPoPicker({
  chosen,
  options,
  directReceipt,
  hasSupplier,
  disabled,
  editing,
  max,
  onAdd,
  onRemove,
}: {
  chosen: PoChoice[];
  /** 这个供应商还没收齐的采购单（已经选了的不在里面） */
  options: PoChoice[];
  /** 库管入库开着：采购单选填 */
  directReceipt: boolean;
  hasSupplier: boolean;
  disabled: boolean;
  /** 修改已有的收货单：不能再换、再加采购单 */
  editing: boolean;
  max: number;
  onAdd: (id: number) => void;
  onRemove: (id: number) => void;
}) {
  const full = chosen.length >= max;
  const placeholder = chosen.length === 0 ? (directReceipt ? '不关联采购单' : '请选择采购单') : full ? `最多一起收 ${max} 张` : '再加一张（同一供应商）';
  return (
    <Field label={directReceipt ? '关联采购单（选填）' : '采购单（可多选）'} htmlFor="po" hint={editing ? '修改时不能更换采购单' : !directReceipt && !hasSupplier ? '先选供应商' : undefined}>
      {chosen.length > 0 && (
        // 小标签不超出这一格（2026-12-14：单号折成两行、整块压到右边的「入库仓库」）：单号不折行，摘要放不下就截断，悬停看全文
        <div className="mb-2 flex min-w-0 flex-wrap gap-1.5" data-testid="receipt-po-chosen">
          {chosen.map((p) => (
            <span
              key={p.id}
              className="inline-flex h-8 max-w-full min-w-0 items-center gap-1 rounded-full bg-lake-soft pr-1 pl-3 text-[12.5px] font-semibold text-lake"
              title={p.summary ? `${p.docNo} · ${p.summary}` : p.docNo}
              data-testid="receipt-po-chip"
            >
              <span className="num shrink-0 whitespace-nowrap">{p.docNo}</span>
              {p.summary && <span className="min-w-0 truncate font-normal text-ink-2">· {p.summary}</span>}
              {!editing && (
                <button
                  type="button"
                  className="tap relative flex size-6 shrink-0 items-center justify-center rounded-full text-lake hover:bg-lake/15 disabled:opacity-40"
                  disabled={disabled}
                  onClick={() => onRemove(p.id)}
                  aria-label={`移出采购单 ${p.docNo}`}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <Select
        id="po"
        value=""
        disabled={disabled || editing || !hasSupplier || full}
        onChange={(e) => {
          const id = Number(e.target.value);
          if (id) onAdd(id);
        }}
        data-testid="receipt-po"
      >
        <option value="">{placeholder}</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.docNo}
            {p.summary ? ` · ${p.summary}` : ''}
          </option>
        ))}
      </Select>
    </Field>
  );
}

const qty = (milli: number, unit: string) => `${formatQty(milli)} ${unit}`;

/** 明细与关联的采购单对不上的地方：列出来，删掉的行可以一键加回来；确认收货前勾「已核对」 */
export function ReceiptPoCheck({
  diffs,
  nameOf,
  confirmed,
  onConfirm,
  onRestore,
  disabled,
}: {
  diffs: ReceiptDiff[];
  /** 另加的那一行的物品名 */
  nameOf: (materialId: number) => string;
  confirmed: boolean;
  onConfirm: (v: boolean) => void;
  onRestore: (d: Extract<ReceiptDiff, { kind: 'missing' }>) => void;
  disabled: boolean;
}) {
  if (diffs.length === 0) return null;
  return (
    <Notice tone="warning" icon={<CircleAlert className="size-5" />} title={`明细与关联的采购单有 ${diffs.length} 处不一致，请核对`} data-testid="receipt-po-check">
      <ul className="mt-1 space-y-1.5">
        {diffs.map((d) => (
          <li key={d.kind === 'missing' ? `m${d.poLineId}` : `${d.kind}${d.row}`} className="flex flex-wrap items-center gap-x-2 gap-y-1" data-testid={`receipt-po-diff-${d.kind}`}>
            {d.kind === 'extra' && (
              <span>
                第 {d.row} 行「{nameOf(d.materialId)}」不在关联的采购单里：采购单以外另加，按手填的单价入库，不算采购单的到货
              </span>
            )}
            {d.kind === 'missing' && (
              <>
                <span>
                  采购单 <span className="num">{d.poNo}</span> 的「{d.name}」还差 {qty(d.outstandingMilli, d.unit)}，没在明细里：这次不收的照旧等到货
                </span>
                <Button size="sm" variant="secondary" disabled={disabled} onClick={() => onRestore(d)} data-testid="receipt-po-restore">
                  加回来
                </Button>
              </>
            )}
            {d.kind === 'short' && (
              <span>
                第 {d.row} 行「{d.name}」送达 {qty(d.deliveredMilli, d.unit)}，采购单 <span className="num">{d.poNo}</span> 还差 {qty(d.outstandingMilli, d.unit)}：部分到货，余下的照旧等到货
              </span>
            )}
            {d.kind === 'over' && (
              <span>
                第 {d.row} 行「{d.name}」送达 {qty(d.deliveredMilli, d.unit)}，比采购单 <span className="num">{d.poNo}</span> 还差的 {qty(d.outstandingMilli, d.unit)} 多
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="mt-3">
        <ConfirmCheck checked={confirmed} onChange={onConfirm} tone="clay">
          <span data-testid="receipt-po-confirm">已核对：按实际到货收，上面这些与采购单不一致的地方都确认过</span>
        </ConfirmCheck>
      </div>
    </Notice>
  );
}
