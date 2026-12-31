import {
  COUNT_REASON_LABELS,
  COUNT_REASONS,
  MEASURE_UNIT_MAX,
  RECEIPT_MEASURE_LABELS,
  RECEIPT_MEASURES,
  receiptMeasureText,
  WEIGHT_UNIT_CHOICES,
  type CountReason,
  type InvDocType,
  type Material,
  type ReceiptMeasure,
} from '@shared/inventory';
import { cn } from '../../lib/utils';
import { useState, type ReactNode } from 'react';
import { Badge, Button, IconButton, Input, MoneyInput, Select } from '../../components/ui';
import { receiptMeasureInfo, type Row } from './docLineValue';
import type { ReceiptPriceHint } from '@shared/receipt-price';
import type { LineDraft } from './docDraft';
import { QTY_LABEL } from './docFormLabels';
import { Trash2 } from 'lucide-react';
import { Qty } from './parts';
import { QtyInput, type QtyEntry } from './inputs';
import { Money } from '../../components/Money';
import { RowOptions, ValueOptions } from './formParts';
import { SHELF_MAX } from '@shared/inbound';
import { poLineDue } from '@shared/purchasing';
import { ImageThumbs } from '../../components/Images';
import { ReasonChips } from '../../components/ReasonChips';
import { ReceiptPriceRow } from './ReceiptPriceRow';
import { conversionText } from '@shared/quantity';

/** 拒收原因快捷选项（8.2.6，需求变更文档 v0.2 第 8 章）：点一下填进去，仍可手改 */
const RECEIPT_REJECT_REASONS = ['质量不合格', '规格不符', '破损', '数量短缺'] as const;

/** 各类单据的列布局（容器足够宽时一行展示，平板上自动折行） */
const GRID: Record<InvDocType, string> = {
  opening: '@3xl:grid-cols-[minmax(0,1fr)_200px_minmax(0,0.6fr)_40px]',
  issue: '@3xl:grid-cols-[minmax(0,1fr)_110px_200px_110px_minmax(0,0.5fr)_40px]',
  direct_use: '@3xl:grid-cols-[minmax(0,1fr)_110px_200px_110px_minmax(0,0.5fr)_40px]',
  damage: '@3xl:grid-cols-[minmax(0,1fr)_110px_200px_110px_minmax(0,0.5fr)_40px]',
  issue_return: '@3xl:grid-cols-[minmax(0,1fr)_120px_200px_110px_minmax(0,0.5fr)_40px]',
  supplier_return: '@3xl:grid-cols-[minmax(0,1fr)_120px_200px_110px_110px_40px]',
  count: '@3xl:grid-cols-[minmax(0,1fr)_120px_200px_130px_minmax(0,0.5fr)_40px]',
  // 收货列多：容器足够宽（≥1024px）才排成一行，平板上分两行并显示字段名。价格在明细下面单独一行核对（docs/DEPT_ASSETS.md 第 6 节），没有单价、金额两列
  receipt: '@lg:grid-cols-3 @5xl:grid-cols-[minmax(0,1fr)_190px_190px_170px_40px]',
  transfer_out: '@3xl:grid-cols-[minmax(0,1fr)_200px_minmax(0,0.6fr)_40px]',
  transfer_in: '@3xl:grid-cols-[minmax(0,1fr)_200px_minmax(0,0.6fr)_40px]',
};

/** 急采（采购登记）的收货明细带单价、金额两列 */
const RECEIPT_PRICED_GRID = '@lg:grid-cols-3 @5xl:grid-cols-[minmax(0,1fr)_170px_170px_130px_140px_100px_40px]';

const RECEIPT_PRICED_HEADERS = ['物料', '送达数量', '合格实收', '拒收', '单价', '金额', ''];

const gridOf = (type: InvDocType, priced?: boolean) => (type === 'receipt' && priced ? RECEIPT_PRICED_GRID : GRID[type]);

const HEADERS: Record<InvDocType, string[]> = {
  opening: ['物料', '初始库存数量', '备注', ''],
  issue: ['物料', '总仓库存', '领料数量', '领料后', '备注', ''],
  direct_use: ['物料', '当前库存', '耗用数量', '耗用后', '备注', ''],
  damage: ['物料', '当前库存', '报损数量', '报损后', '备注', ''],
  issue_return: ['物料（原领料）', '可退', '退回数量', '退回后总仓', '备注', ''],
  supplier_return: ['物料（原收货）', '可退', '退货数量', '退货后库存', '扣款', ''],
  count: ['物料', '账面数', '实盘数', '差异', '备注', ''],
  receipt: ['物料', '送达数量', '合格实收', '拒收', ''],
  transfer_out: ['物料', '调出数量', '备注', ''],
  transfer_in: ['物料', '调入数量', '备注', ''],
};

export function LineHeader({ type, priced }: { type: InvDocType; priced?: boolean }) {
  return (
    <div className={cn('hidden gap-3 border-b border-line bg-paper-2/60 px-5 py-2 text-[12px] font-bold text-ink-3', type === 'receipt' ? '@5xl:grid' : '@3xl:grid', gridOf(type, priced))}>
      {(type === 'receipt' && priced ? RECEIPT_PRICED_HEADERS : HEADERS[type]).map((h, i) => (
        <span key={i} className={cn(i > 0 && h && !['备注'].includes(h) && 'text-right')}>
          {h}
        </span>
      ))}
    </div>
  );
}

function MaterialCell({ m, sub, type }: { m: Material; sub?: ReactNode; type?: InvDocType }) {
  return (
    <div className="min-w-0">
      <p className="line-clamp-2 text-[14px] leading-snug font-bold" title={m.name}>
        {m.name}
        {m.counterUse && (type === 'issue' || type === 'receipt') && (
          <Badge tone="lake" className="ml-1.5 align-middle">
            领到即耗用
          </Badge>
        )}
        {m.weighed && (type === 'receipt' || type === 'count') && (
          <Badge tone="lake" className="ml-1.5 align-middle">
            称重
          </Badge>
        )}
      </p>
      <p className="truncate text-[12px] text-ink-3">
        <span className="num font-semibold">{m.code}</span>
        {m.specification && <> · {m.specification}</>}
      </p>
      {sub && <p className="text-[12px] text-ink-3">{sub}</p>}
    </div>
  );
}

function Cell({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-baseline justify-between gap-2 @3xl:block @3xl:text-right', className)}>
      <span className="text-[12px] font-semibold text-ink-3 @3xl:hidden">{label}</span>
      {children}
    </div>
  );
}

export function LineRow({
  type,
  row,
  locked,
  priced,
  showPrice,
  priceHint,
  qtyRef,
  onPatch,
  onRemove,
  place,
}: {
  type: InvDocType;
  row: Row;
  locked: boolean;
  /** 收货明细带不带单价、金额两列（只有急采带） */
  priced?: boolean;
  /** 收货明细下面带一行入库价格（看得到入库价格的人） */
  showPrice?: boolean;
  priceHint?: ReceiptPriceHint;
  qtyRef: (el: HTMLInputElement | null) => void;
  onPatch: (p: Partial<LineDraft>) => void;
  onRemove?: () => void;
  /** 收货：第几行、仓库与货架（2026-12-07 P02） */
  place?: Place;
}) {
  const { line, m } = row;
  if (!m) return <li className="px-5 py-3 text-[13px] text-clay">物料不存在（可能已删除档案）</li>;
  const qtyLabel = QTY_LABEL[type] ?? '数量';
  const remove = onRemove && (
    <IconButton label="删除这一行" onClick={onRemove} disabled={locked} className="justify-self-end text-ink-3 hover:text-clay">
      <Trash2 className="size-4" />
    </IconButton>
  );
  const note = <Input value={line.note} onChange={(e) => onPatch({ note: e.target.value })} disabled={locked} placeholder="备注" aria-label="行备注" maxLength={100} className="h-10 text-[13px]" />;

  return (
    <li className={cn('grid grid-cols-1 items-start gap-x-3 gap-y-2 px-5 py-3', type !== 'receipt' && '@lg:grid-cols-2', gridOf(type, priced), row.error && line.qty.text && 'bg-clay-soft/25')}>
      {type === 'receipt' ? (
        <ReceiptCells row={row} locked={locked} priced={!!priced} showPrice={!!showPrice} priceHint={priceHint} qtyRef={qtyRef} onPatch={onPatch} remove={remove} place={place} />
      ) : (
        <>
          <div className="flex items-start justify-between gap-2 @lg:col-span-2 @3xl:col-span-1">
            <MaterialCell
              m={m}
              type={type}
              sub={
                row.srcLine && (
                  <>
                    原{type === 'issue_return' ? '领' : '收'} <Qty milli={row.srcLine.qtyMilli} unit={row.srcLine.inventoryUnit} />
                    {row.srcLine.returnedMilli > 0 && (
                      <>
                        {' '}
                        · 已退 <Qty milli={row.srcLine.returnedMilli} unit={row.srcLine.inventoryUnit} />
                      </>
                    )}
                    {type === 'supplier_return' && (
                      <>
                        {' '}
                        · 现库存 <Qty milli={m.stockMilli} unit={m.inventoryUnit} />
                      </>
                    )}
                  </>
                )
              }
            />
            <span className="@3xl:hidden">{remove}</span>
          </div>

          {type === 'count' ? (
            <Cell label="账面数">
              <Qty milli={row.book ?? 0} unit={m.inventoryUnit} className="text-[14px] font-semibold text-ink-2 @3xl:pt-2.5" />
            </Cell>
          ) : type === 'opening' ? null : row.maxReturn !== undefined && row.maxReturn !== null ? (
            <Cell label="可退">
              <Qty milli={Math.max(0, row.maxReturn)} unit={m.inventoryUnit} className="text-[14px] font-semibold text-ink-2 @3xl:pt-2.5" />
            </Cell>
          ) : (
            <Cell label="当前库存">
              <Qty milli={m.stockMilli} unit={m.inventoryUnit} className={cn('text-[14px] font-semibold @3xl:pt-2.5', m.isLow ? 'text-clay' : 'text-ink-2')} />
            </Cell>
          )}

          <QtyInput
            label={type === 'count' ? '实盘数' : qtyLabel}
            material={m}
            value={line.qty}
            onChange={(v) => onPatch({ qty: v })}
            inputRef={qtyRef}
            allowPack={type !== 'count'}
            invalid={!!row.error && !!line.qty.text}
          />

          {type === 'count' ? (
            <Cell label="差异">
              <span className="@3xl:pt-2 @3xl:block">
                {row.diff === null || row.diff === undefined ? (
                  <span className="text-ink-4">—</span>
                ) : row.diff === 0 ? (
                  <span className="text-[13px] font-semibold text-pine">无差异</span>
                ) : (
                  <span className="inline-flex flex-col items-end">
                    <Qty milli={row.diff} unit={m.inventoryUnit} signed className={cn('text-[15px] font-bold', row.diff < 0 ? 'text-clay' : 'text-lake')} />
                    <span className="text-[12px] font-semibold text-yuzu-deep">{COUNT_REASON_LABELS.pending}</span>
                  </span>
                )}
              </span>
            </Cell>
          ) : type === 'opening' ? null : (
            <Cell label={HEADERS[type][3]!}>
              {row.after === null || row.after === undefined ? (
                <span className="text-ink-4 @3xl:block @3xl:pt-2.5">—</span>
              ) : (
                <Qty milli={row.after} unit={m.inventoryUnit} className={cn('text-[14px] font-bold @3xl:pt-2.5', row.after < 0 ? 'text-clay' : 'text-ink')} />
              )}
            </Cell>
          )}

          {type === 'supplier_return' ? (
            <Cell label="扣款">{row.amount != null ? <Money cents={row.amount} className="text-[14px] font-bold text-clay @3xl:pt-2.5" /> : <span className="text-ink-4">—</span>}</Cell>
          ) : (
            note
          )}
          <span className="hidden @3xl:block">{remove}</span>
          {row.error && line.qty.text && <p className="text-[12px] font-semibold text-clay @lg:col-span-2 @3xl:col-span-full">{row.error}</p>}
          {type === 'count' && line.stale && <p className="text-[12px] font-semibold text-clay @3xl:col-span-full">盘点后这项物料又有收发，需要按最新账面重新核对</p>}
          {type === 'count' && row.diff !== null && row.diff !== undefined && row.diff !== 0 && (
            <div className="flex flex-wrap items-center gap-2 @lg:col-span-2 @3xl:col-span-full" data-testid={`count-reason-${m.id}`}>
              <span className={cn('text-[12.5px] font-semibold', row.big ? 'text-clay' : 'text-ink-3')}>{row.big ? '大差异，必须写原因' : '差异原因（选填）'}</span>
              <Select
                fullWidth={false}
                value={line.diffReason ?? ''}
                onChange={(e) => onPatch({ diffReason: e.target.value as CountReason | '' })}
                disabled={locked}
                className="h-8 text-[12.5px]"
                aria-label={`${m.name}差异原因`}
              >
                <option value="">原因类别</option>
                <ValueOptions values={COUNT_REASONS} labels={COUNT_REASON_LABELS} />
              </Select>
              <Input
                value={line.diffNote ?? ''}
                onChange={(e) => onPatch({ diffNote: e.target.value })}
                disabled={locked}
                maxLength={100}
                placeholder={row.big ? '说明（至少 2 个字）' : '说明（选填）'}
                className="h-8 min-w-0 flex-1 text-[12.5px]"
                aria-label={`${m.name}差异说明`}
              />
            </div>
          )}
        </>
      )}
    </li>
  );
}

/** 收货行的存放位置（2026-12-07 库存入库优化 P02、P03，docs/INBOUND.md 第 2 节） */
interface Place {
  /** 第几行（整单核对不过时按行号提示） */
  index: number;
  warehouseName: string;
  /** 这一行进的仓（2026-12-12）；warehouses 不空时可以逐行选，选了交 onWarehouse */
  warehouseId?: number | null;
  warehouses?: { id: number; name: string }[];
  onWarehouse?: (warehouseId: number) => void;
  /** 几张采购单一起收时，这一行是哪张采购单的 */
  poNo?: string | null;
  /** 关联了采购单、这一行是采购单以外另加的 */
  extra?: boolean;
  /** 货架位置输入时的提示列表（datalist 的 id）：这个仓入库时填过的位置、物料档案的库位 */
  listId: string;
  picked: boolean;
  onPick: (on: boolean) => void;
}

/** 表头的「批量填货架」：勾选几行后一起填同一个位置；也可以每行单独填 */
export function BatchShelf({ listId, total, picked, onPickAll, onApply }: { listId: string; total: number; picked: number; onPickAll: (all: boolean) => void; onApply: (shelf: string) => void }) {
  const [text, setText] = useState('');
  const apply = () => {
    if (!text.trim() || picked === 0) return;
    onApply(text.trim());
    setText('');
  };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="batch-shelf">
      <label className="flex cursor-pointer items-center gap-1.5 text-[12.5px] font-semibold text-ink-2">
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          checked={picked > 0 && picked === total}
          ref={(el) => {
            if (el) el.indeterminate = picked > 0 && picked < total;
          }}
          onChange={(e) => onPickAll(e.target.checked)}
          aria-label="全选明细行"
        />
        {picked > 0 ? `已选 ${picked} 行` : '全选'}
      </label>
      <Input
        fullWidth={false}
        value={text}
        list={listId}
        maxLength={SHELF_MAX}
        disabled={picked === 0}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            apply();
          }
        }}
        placeholder={picked === 0 ? '先勾选行，再批量填货架' : '货架位置，如 J-1'}
        className="h-9 w-48 text-[13px]"
        aria-label="给选中的行填货架位置"
        data-testid="batch-shelf-input"
      />
      <Button size="sm" variant="secondary" disabled={picked === 0 || !text.trim()} onClick={apply} data-testid="batch-shelf-apply">
        填入选中的行
      </Button>
    </div>
  );
}

function ReceiptCells({
  row,
  locked,
  priced,
  showPrice,
  priceHint,
  qtyRef,
  onPatch,
  remove,
  place,
}: {
  row: Row;
  locked: boolean;
  /** 带单价、金额两格（只有急采） */
  priced: boolean;
  showPrice: boolean;
  priceHint?: ReceiptPriceHint;
  qtyRef: (el: HTMLInputElement | null) => void;
  onPatch: (p: Partial<LineDraft>) => void;
  remove: ReactNode;
  place?: Place;
}) {
  const { line, m } = row;
  if (!m) return null;
  const caption = (text: string) => <span className="mb-1 block text-[12px] font-semibold text-ink-3 @5xl:hidden">{text}</span>;
  // 计量方式与点数单位（2026-12-13）：数量框的两档单位跟着走
  const mi = receiptMeasureInfo(m, line);
  const tier = row.receiptTier;
  if (!tier)
    return (
      <div className="col-span-full flex items-center justify-between gap-2 text-[13px] text-clay">
        <span>
          {m.name} · {row.error}
        </span>
        {remove}
      </div>
    );
  // 换了点数单位：按原来的大单位填的数不能当成新单位的数，清掉重填（与数量框换单位先问一句是同一个顾虑，8.2.32 R9）
  const clearPack = (q: QtyEntry): QtyEntry => (q.unit === 'pack' && q.text.trim() ? { text: '', unit: 'pack' } : q);
  const pickMeasure = (k: ReceiptMeasure) => {
    if (k === mi.measure) return;
    const nextNeedsUnit = k === 'custom' || (k === 'weight' && !mi.weightNative);
    const tierChanges = mi.needsUnit || nextNeedsUnit;
    const clear = (q: QtyEntry): QtyEntry => (tierChanges ? clearPack(q) : q);
    onPatch({
      measure: k,
      measureUnit: nextNeedsUnit && k === 'weight' ? WEIGHT_UNIT_CHOICES[0] : '',
      measureFactor: '',
      delivered: clear(line.delivered),
      accepted: clear(line.accepted),
      ...(tierChanges ? { acceptedTouched: false } : {}),
    });
  };
  return (
    <>
      {place && (
        <div className="flex flex-wrap items-center gap-2 @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-place">
          <label className="flex cursor-pointer items-center gap-1.5 text-[12px] font-bold text-ink-3">
            <input
              type="checkbox"
              className="size-4 accent-[var(--color-pine)]"
              checked={place.picked}
              disabled={locked}
              onChange={(e) => place.onPick(e.target.checked)}
              aria-label={`选中第 ${place.index} 行`}
            />
            第 {place.index} 行
          </label>
          <span className="text-[12px] font-semibold text-ink-3">入库位置</span>
          {/* 仓库（IB4、IB14）：表头「入库仓库」选了的每行都进它；这里换了某一行，表头改成「不选」、逐行选（2026-12-12）；急采与修改已有的单只显示 */}
          {place.warehouses ? (
            <Select
              fullWidth={false}
              value={place.warehouseId ?? ''}
              disabled={locked}
              onChange={(e) => place.onWarehouse?.(Number(e.target.value))}
              className="h-9 w-32 text-[13px]"
              aria-label={`第 ${place.index} 行入库仓库`}
              data-testid="receipt-warehouse"
            >
              {place.warehouseId != null && !place.warehouses.some((w) => w.id === place.warehouseId) && <option value={place.warehouseId}>{place.warehouseName}</option>}
              <RowOptions rows={place.warehouses} />
            </Select>
          ) : (
            <Select fullWidth={false} value="0" disabled className="h-9 w-32 text-[13px]" aria-label="仓库" data-testid="receipt-warehouse">
              <option value="0">{place.warehouseName}</option>
            </Select>
          )}
          <Input
            fullWidth={false}
            value={line.shelf ?? ''}
            list={place.listId}
            maxLength={SHELF_MAX}
            disabled={locked}
            onChange={(e) => onPatch({ shelf: e.target.value })}
            placeholder="货架位置（选填），如 J-1、冷库二层"
            className="h-9 w-56 text-[13px]"
            aria-label="货架位置"
            data-testid="receipt-shelf"
          />
          {line.barcode && (
            <span className="text-[12px] text-ink-3">
              扫码 <span className="num">{line.barcode}</span>
            </span>
          )}
          {place.poNo && (
            <span className="text-[12px] font-semibold text-lake">
              采购单 <span className="num">{place.poNo}</span>
            </span>
          )}
          {place.extra && (
            <Badge tone="yuzu" className="h-6">
              未关联采购行
            </Badge>
          )}
        </div>
      )}
      <div className="flex items-start justify-between gap-2 @lg:col-span-3 @5xl:col-span-1">
        <MaterialCell
          m={m}
          type="receipt"
          sub={
            <>
              {row.poLine && (
                <span className="block font-semibold text-lake">
                  订 <Qty milli={row.poLine.baseQtyMilli} unit={row.poLine.inventoryUnit} />
                  {row.poLine.stoppedMilli > 0 && (
                    <>
                      {' '}
                      · 已终止 <Qty milli={row.poLine.stoppedMilli} unit={row.poLine.inventoryUnit} />
                    </>
                  )}{' '}
                  · 已收 <Qty milli={row.poLine.receivedMilli} unit={row.poLine.inventoryUnit} /> ·{' '}
                  {row.poLine.receivedMilli > poLineDue(row.poLine) ? (
                    <>
                      称重多到 <Qty milli={row.poLine.receivedMilli - poLineDue(row.poLine)} unit={row.poLine.inventoryUnit} />
                    </>
                  ) : (
                    <>
                      未到 <Qty milli={poLineDue(row.poLine) - row.poLine.receivedMilli} unit={row.poLine.inventoryUnit} />
                    </>
                  )}
                </span>
              )}
              {/* 按单收货（v0.7.8）：采购单行的规格与图片，库管核对实物 */}
              {row.poLine?.spec && <span className="block font-semibold text-ink-2">规格：{row.poLine.spec}</span>}
              {row.poLine && row.poLine.images.length > 0 && <ImageThumbs images={row.poLine.images} size={36} className="my-1" />}
              总仓现有 <Qty milli={m.stockMilli} unit={m.inventoryUnit} />
              {row.accepted?.milli != null && (
                <>
                  {' '}
                  · 本行实收 <Qty milli={row.accepted.milli} unit={m.inventoryUnit} className="font-semibold text-pine" />
                </>
              )}
            </>
          }
        />
        <span className="@5xl:hidden">{remove}</span>
      </div>
      <div className="min-w-0">
        {caption('送达数量')}
        <QtyInput label="送达数量" material={tier} value={line.delivered} inputRef={qtyRef} onChange={(v) => onPatch(line.acceptedTouched ? { delivered: v } : { delivered: v, accepted: v })} />
      </div>
      <div className="min-w-0">
        {caption('合格实收')}
        <QtyInput label="合格实收" material={tier} value={line.acceptedTouched ? line.accepted : line.delivered} onChange={(v) => onPatch({ accepted: v, acceptedTouched: true })} />
      </div>
      <div className="min-w-0">
        {caption('拒收')}
        {row.gap ? (
          <>
            {/* 待判 / 待检（8.2.6，Q10）：还没判定合格与否、暂不入库的，与拒收、待补分开记 */}
            <Input
              value={line.hold ?? ''}
              disabled={locked}
              inputMode="decimal"
              onChange={(e) => onPatch({ hold: e.target.value })}
              placeholder={`其中待判 / 待检（${m.inventoryUnit}，选填）`}
              aria-label="其中待判、待检的数量"
              className="mb-1 h-9 text-[13px]"
              data-testid="receipt-hold"
            />
            {row.rejected ? (
              <>
                <Qty milli={row.rejected} unit={m.inventoryUnit} className="block text-right text-[14px] font-bold text-clay @5xl:pt-1" />
                <ReasonChips reasons={RECEIPT_REJECT_REASONS} value={line.rejectReason} onPick={(r) => onPatch({ rejectReason: r })} disabled={locked} testId="receipt-reject-chips" />
                <Input
                  value={line.rejectReason}
                  disabled={locked}
                  onChange={(e) => onPatch({ rejectReason: e.target.value })}
                  placeholder="拒收原因"
                  aria-label="拒收原因"
                  maxLength={100}
                  invalid={!line.rejectReason.trim()}
                  className="mt-1 h-9 text-[13px]"
                />
                <Input
                  value={line.redeliver}
                  disabled={locked}
                  inputMode="decimal"
                  onChange={(e) => onPatch({ redeliver: e.target.value })}
                  placeholder={`其中待补（${m.inventoryUnit}，选填）`}
                  aria-label="其中供应商待补的数量"
                  className="mt-1 h-9 text-[13px]"
                  data-testid="receipt-redeliver"
                />
              </>
            ) : (
              <span className="block text-ink-4 @5xl:text-right">都待判，无拒收</span>
            )}
          </>
        ) : (
          <span className="block text-ink-4 @5xl:pt-2.5 @5xl:text-right">无</span>
        )}
      </div>
      {/* 单价、金额两格只有急采（采购登记）有；别的收货在下面单独一行核对 */}
      {priced && (
        <>
          <div className="min-w-0">
            {caption(`单价（元/${m.purchaseUnit}）`)}
            <MoneyInput value={line.price} disabled={locked} onChange={(e) => onPatch({ price: e.target.value })} aria-label={`单价（元/${m.purchaseUnit}）`} className="h-10 text-right" />
            <p className="mt-1 hidden text-right text-[12px] text-ink-3 @5xl:block">元 / {m.purchaseUnit}</p>
          </div>
          <div className="min-w-0 @5xl:text-right">
            {caption('金额')}
            {row.amount != null ? <Money cents={row.amount} className="text-[15px] font-bold text-pine @5xl:pt-2" /> : <span className="text-ink-4 @5xl:block @5xl:pt-2.5">—</span>}
          </div>
        </>
      )}
      <span className="hidden justify-self-end @5xl:block">{remove}</span>
      {showPrice && (
        <ReceiptPriceRow
          purchaseUnit={row.poLine?.purchaseUnit ?? m.purchaseUnit}
          poPriceCents={row.poLine ? row.poLine.priceCents : undefined}
          mode={line.priceMode ?? 'same'}
          price={line.price}
          priceCents={row.price ?? null}
          amountCents={row.amount ?? null}
          hint={priceHint}
          locked={locked}
          onChange={onPatch}
        />
      )}
      {/* 有效期（8.3.12 FR-01）：每行都能填；管效期的物料必填，其余选填 */}
      {/* 计量方式（8.3.13 FR-02；店主 2026-12-13 加自定义单位）：按台 / 件数（整数）、按重量、自定义单位，同一条不混用 */}
      <div className="flex flex-wrap items-center gap-2 @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-measure">
        <span className="text-[12px] font-semibold text-ink-3">怎么点数</span>
        {RECEIPT_MEASURES.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={mi.measure === k}
            disabled={locked}
            onClick={() => pickMeasure(k)}
            className={cn('tap relative h-8 rounded-full px-3 text-[12.5px] font-semibold', mi.measure === k ? 'bg-ink text-paper' : 'border border-line-strong bg-card text-ink-2')}
            data-testid={`receipt-measure-${k}`}
          >
            {k === 'count' || (k === 'weight' && mi.weightNative) ? receiptMeasureText(k, m.inventoryUnit) : RECEIPT_MEASURE_LABELS[k]}
          </button>
        ))}
        {mi.needsUnit && (
          <span className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-2" data-testid="receipt-measure-unit">
            <span className="font-semibold">1</span>
            {mi.measure === 'weight' ? (
              <Select
                fullWidth={false}
                value={line.measureUnit ?? ''}
                disabled={locked}
                onChange={(e) =>
                  // 选回库存单位本身（不换算）：数量框换回物料档案的两档单位，按原来的重量单位填的数清掉重填
                  e.target.value
                    ? onPatch({ measureUnit: e.target.value })
                    : onPatch({ measureUnit: '', measureFactor: '', delivered: clearPack(line.delivered), accepted: clearPack(line.accepted), acceptedTouched: false })
                }
                className={cn('h-9 text-[13px]', mi.weightNative ? 'w-32' : 'w-20')}
                aria-label="重量单位"
                data-testid="receipt-measure-unit-name"
              >
                {mi.weightNative && <option value="">{m.inventoryUnit}（不换算）</option>}
                {line.measureUnit && !(WEIGHT_UNIT_CHOICES as readonly string[]).includes(line.measureUnit) && <option value={line.measureUnit}>{line.measureUnit}</option>}
                <ValueOptions values={WEIGHT_UNIT_CHOICES} />
              </Select>
            ) : (
              <Input
                fullWidth={false}
                value={line.measureUnit ?? ''}
                disabled={locked}
                maxLength={MEASURE_UNIT_MAX}
                onChange={(e) => onPatch({ measureUnit: e.target.value })}
                placeholder="单位，如 包"
                className="h-9 w-28 text-[13px]"
                aria-label="自定义单位的名称"
                data-testid="receipt-measure-unit-name"
              />
            )}
            <span>=</span>
            <Input
              fullWidth={false}
              value={line.measureFactor ?? ''}
              disabled={locked}
              inputMode="decimal"
              onChange={(e) => onPatch({ measureFactor: e.target.value })}
              placeholder="多少"
              className="h-9 w-24 text-right text-[13px]"
              aria-label={`1 个单位折合多少${m.inventoryUnit}`}
              data-testid="receipt-measure-factor"
            />
            <span className="font-semibold">{m.inventoryUnit}</span>
            <span className="text-[12px] text-ink-3">
              {mi.unit && mi.factorMilli
                ? `数量按「${mi.unit}」填，入库按 ${conversionText(mi.unit, mi.factorMilli, m.inventoryUnit)} 折成${m.inventoryUnit}`
                : `填好单位和换算，再按这个单位填数量；库存仍按${m.inventoryUnit}记`}
            </span>
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 @lg:col-span-3 @5xl:col-span-full" data-testid="receipt-expiry">
        <span className="text-[12px] font-semibold text-ink-3">{m.expiryTracked ? '效期（必填）' : '有效期（选填）'}</span>
        <Input
          fullWidth={false}
          value={line.batchNo ?? ''}
          disabled={locked}
          onChange={(e) => onPatch({ batchNo: e.target.value })}
          placeholder="批号（选填）"
          maxLength={40}
          className="h-9 w-36 text-[13px]"
          aria-label="批号"
        />
        <label className="flex items-center gap-1 text-[12px] text-ink-3">
          生产日期
          <Input
            fullWidth={false}
            type="date"
            value={line.producedOn ?? ''}
            disabled={locked}
            onChange={(e) => onPatch({ producedOn: e.target.value })}
            className="h-9 w-36 text-[13px]"
            aria-label="生产日期"
          />
        </label>
        <label className="flex items-center gap-1 text-[12px] text-ink-3">
          {m.expiryTracked ? '到期日' : '有效期至'}
          <Input
            fullWidth={false}
            type="date"
            value={line.expiresOn ?? ''}
            disabled={locked}
            onChange={(e) => onPatch({ expiresOn: e.target.value })}
            className="h-9 w-36 text-[13px]"
            aria-label="到期日"
            data-testid="receipt-expires-on"
          />
        </label>
        {m.shelfLifeDays && <span className="text-[12px] text-ink-3">保质期 {m.shelfLifeDays} 天（只填生产日期的按它算）</span>}
      </div>
      {row.error && (line.delivered.text || line.price || mi.needsUnit) && <p className="text-[12px] font-semibold text-clay @lg:col-span-3 @5xl:col-span-full">{row.error}</p>}
    </>
  );
}
