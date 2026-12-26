// 部门入库的详情：部门撤回；采购给系统里没有的东西补物料；库管核对、签字或退回（docs/DEPT_ASSETS.md 第 6.2 节）。

import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PenLine, Undo2, X } from 'lucide-react';
import { DEPT_INBOUND_KIND_LABELS, missingItems, type DeptInbound, type DeptInboundLine } from '@shared/dept-inbound';
import type { Material } from '@shared/inventory';
import { parseYuan } from '@shared/money';
import { conversionText, formatQty, parseQty } from '@shared/quantity';
import { seesReceiptPrices } from '@shared/receipt-price';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useCan } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ImageThumbs } from '../../components/Images';
import { Money } from '../../components/Money';
import { Sheet } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Button, Field, IconButton, InfoItem, Input, MoneyInput, Notice, Spinner } from '../../components/ui';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { MaterialPicker } from '../inventory/inputs';
import { useMaterials } from '../inventory/queries';
import { InboundStatus } from './InboundList';
import { URL, useInbound } from './queries';

export function InboundSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  return (
    <Sheet open={!!id} onClose={onClose} label="部门入库" width="w-[min(620px,100vw)]">
      {id && <Detail key={id} id={id} onClose={onClose} />}
    </Sheet>
  );
}

function Detail({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useInbound(id);
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} className="m-5" />;
  if (!q.data)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  // 补过物料、处理过以后重新起一份，填的内容不串到新的明细上
  return <Body key={`${q.data.status}:${missingItems(q.data)}`} b={q.data} onClose={onClose} />;
}

const plain = (milli: number) => formatQty(milli).replaceAll(',', '');

function Body({ b, onClose }: { b: DeptInbound; onClose: () => void }) {
  const can = useCan();
  const { submit, busy, error } = useDeptSubmit('dept_inbound');
  const stuck = useErpPending(['dept_inbound']).length > 0;
  const [rejecting, setRejecting] = useState(false);
  const missing = missingItems(b);
  const signing = b.can.sign && missing === 0;
  const act = (body: Record<string, unknown>, label: string, done: string) => submit({ url: `${URL}/${b.id}/act`, body, summary: `${label} ${b.inboundNo}`, done });
  const sign = useSign(b);
  const link = useLink(b);
  const problem = stuck ? '上一次的结果待确认，请先处理' : signing ? sign.problem : b.can.link ? link.problem : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="inbound-detail">
      <header className="flex shrink-0 items-start gap-3 border-b border-line bg-card px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-ink-3">
            {b.department.name} · {DEPT_INBOUND_KIND_LABELS[b.kind]}
          </p>
          <h2 className="num text-[18px] font-bold">{b.inboundNo}</h2>
          <div className="mt-1">
            <InboundStatus b={b} />
          </div>
        </div>
        <IconButton label="关闭" onClick={onClose} className="-mt-1 -mr-2">
          <X className="size-[18px]" />
        </IconButton>
      </header>
      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <ErpPendingPanel types={['dept_inbound']} />
        {b.status === 'rejected' && (
          <Notice tone="warning" title="库管退回了">
            {b.handleNote}。改好以后重新登记一张。
          </Notice>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
          <InfoItem label="登记">
            {b.createdBy.name} · {formatDateTime(b.createdAt)}
          </InfoItem>
          <InfoItem label={b.kind === 'self' ? '哪天买的' : '哪天送到'}>{b.gotOn}</InfoItem>
          {b.supplier && <InfoItem label="供应商">{b.supplier.name}</InfoItem>}
          {b.shop && <InfoItem label="在哪买的">{b.shop}</InfoItem>}
          {b.kind === 'direct' && <InfoItem label="采购单">{b.purchaseOrder?.docNo ?? '没有'}</InfoItem>}
          {b.note && (
            <InfoItem label="说明" full>
              <span className="whitespace-normal [overflow-wrap:anywhere]">{b.note}</span>
            </InfoItem>
          )}
          {b.handledByName && b.status !== 'rejected' && (
            <InfoItem label={b.status === 'cancelled' ? '撤回' : '签字'} full>
              <span className="whitespace-normal [overflow-wrap:anywhere]">
                {b.handledByName} · {formatDateTime(b.handledAt!)}
                {b.handleNote && ` · ${b.handleNote}`}
              </span>
            </InfoItem>
          )}
          {b.receipt && (
            <InfoItem label="收货单" full>
              {can('inventory.read') ? (
                <Link to={`/inventory/docs?doc=${b.receipt.id}`} className="num font-semibold text-pine hover:underline">
                  {b.receipt.docNo}
                </Link>
              ) : (
                <span className="num">{b.receipt.docNo}</span>
              )}
              {b.receipt.voided && ' · 已冲销，库存已减回去'}
            </InfoItem>
          )}
        </dl>
        <section>
          <h3 className="mb-1.5 text-[13px] font-bold text-ink-2">照片</h3>
          <ImageThumbs images={b.photos} size={72} />
        </section>
        <section>
          <h3 className="mb-1.5 text-[13px] font-bold text-ink-2">东西 · {b.lines.length} 样</h3>
          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card">
            {b.lines.map((l) => (
              <li key={l.id} className="space-y-2 px-4 py-3 text-[13px]" data-testid={`inbound-line-${l.id}`}>
                <LineHead l={l} />
                {!l.material && b.can.link && link.field(l)}
                {signing && l.material && sign.field(l)}
              </li>
            ))}
          </ul>
        </section>
        {signing && (
          <Field label={b.kind === 'direct' ? '为什么直接送到部门' : '说明（选填）'} htmlFor="in-note">
            <Input
              id="in-note"
              value={sign.note}
              maxLength={200}
              onChange={(e) => sign.setNote(e.target.value)}
              placeholder={b.kind === 'direct' ? '例如：冰柜太大，直接送到位' : '数量不对的写明差在哪里'}
              data-testid="inbound-sign-note"
            />
          </Field>
        )}
        {b.status === 'submitted' && b.kind === 'self' && b.can.sign && <p className="text-[12.5px] text-ink-3">自己买的不记供应商货款，钱走报销。签字只是把东西记进部门库存。</p>}
        {error && <Notice tone="error" title={error} />}
      </div>
      {(b.can.cancel || b.can.sign || b.can.link) && (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-card px-5 py-3">
          {problem && <p className="mr-auto basis-full text-[12.5px] text-ink-2">{problem}</p>}
          {b.can.cancel && (
            <Button variant="ghost" disabled={busy || stuck} icon={<Undo2 className="size-4" />} onClick={() => void act({ action: 'cancel' }, '撤回入库登记', '已撤回')} data-testid="inbound-cancel">
              撤回
            </Button>
          )}
          {b.can.sign && (
            <Button variant="secondary" disabled={busy || stuck} onClick={() => setRejecting(true)} data-testid="inbound-reject">
              退回
            </Button>
          )}
          {b.can.link && (
            <Button
              variant="primary"
              loading={busy}
              disabled={!!problem}
              onClick={() => void act({ action: 'link', lines: link.lines }, '补物料', '已补上，库管可以签字了')}
              data-testid="inbound-link"
            >
              补上物料
            </Button>
          )}
          {signing && (
            <Button
              variant="primary"
              loading={busy}
              disabled={!!problem}
              icon={<PenLine className="size-4" />}
              onClick={() => void act({ action: 'sign', note: sign.note.trim(), lines: sign.lines }, '签字入库', `已进${b.department.name}小仓`)}
              data-testid="inbound-sign"
            >
              签字入库
            </Button>
          )}
        </footer>
      )}
      <ReasonDialog
        open={rejecting}
        onClose={() => setRejecting(false)}
        title="退回入库登记"
        description="部门会收到原因，改好以后重新登记。"
        confirmLabel="退回"
        busy={busy}
        onConfirm={async (note) => {
          if (await act({ action: 'reject', note }, '退回', '已退回')) setRejecting(false);
        }}
      />
    </div>
  );
}

function LineHead({ l }: { l: DeptInboundLine }) {
  const unit = l.material?.inventoryUnit ?? l.itemUnit;
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-bold">{l.material?.name ?? l.itemName}</p>
        <p className="text-[12px] text-ink-3">
          {l.material ? (
            <>
              <span className="num">{l.material.code}</span>
              {l.material.specification && ` · ${l.material.specification}`}
              {l.itemName && ` · 部门写的是「${l.itemName}」`}
            </>
          ) : (
            '系统里还没有'
          )}
        </p>
      </div>
      <div className="shrink-0 text-right">
        <p className="num text-[15px] font-bold">
          {formatQty(l.qtyMilli)} {unit}
        </p>
        {l.receivedMilli !== null && l.receivedMilli !== l.qtyMilli && (
          <p className="text-[12px] text-clay">
            实收 {formatQty(l.receivedMilli)} {unit}
          </p>
        )}
        {l.amountCents !== null && (
          <p className="text-[12.5px] text-ink-2">
            花了 <Money cents={l.amountCents} />
          </p>
        )}
      </div>
    </div>
  );
}

/** 库管签字：每样的实收、直接送到部门的价格、管效期的到期日 */
function useSign(b: DeptInbound) {
  const can = useCan();
  const priced = b.kind === 'direct' && seesReceiptPrices(can);
  const [note, setNote] = useState('');
  const [got, setGot] = useState<Record<number, string>>({});
  const [price, setPrice] = useState<Record<number, string>>({});
  const [expires, setExpires] = useState<Record<number, string>>({});
  const rows = b.lines.map((l) => ({
    l,
    milli: parseQty(got[l.id] ?? plain(l.qtyMilli), l.material?.decimals ?? 3),
    cents: price[l.id]?.trim() ? parseYuan(price[l.id]!) : null,
  }));
  let problem: string | null = null;
  for (const r of rows) {
    const m = r.l.material;
    if (!m || problem) continue;
    if (r.milli === null || r.milli < 0 || r.milli > r.l.qtyMilli) problem = `「${m.name}」实收要在 0 到 ${formatQty(r.l.qtyMilli)} ${m.inventoryUnit} 之间`;
    else if (price[r.l.id]?.trim() && r.cents === null) problem = `「${m.name}」的价格格式不正确`;
    else if (m.expiryTracked && r.milli > 0 && !expires[r.l.id]) problem = `请填「${m.name}」的到期日`;
  }
  if (!problem && rows.every((r) => r.milli === 0)) problem = '一样都没收到，请选「退回」';
  if (!problem && note.trim().length < 2) {
    if (b.kind === 'direct') problem = '请写为什么直接送到部门';
    else if (rows.some((r) => r.milli !== null && r.milli < r.l.qtyMilli)) problem = '实收比登记的少，请写明差在哪里';
  }
  const field = (l: DeptInboundLine) => {
    const m = l.material!;
    return (
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-1.5">
          <span className="shrink-0 font-semibold text-ink-3">实收</span>
          <Input
            value={got[l.id] ?? plain(l.qtyMilli)}
            inputMode="decimal"
            fullWidth={false}
            className="num h-10 w-24 text-right"
            onChange={(e) => setGot((p) => ({ ...p, [l.id]: e.target.value }))}
            data-testid={`inbound-got-${l.id}`}
          />
          {m.inventoryUnit}
        </label>
        {priced && (
          <label className="flex items-center gap-1.5">
            <span className="shrink-0 font-semibold text-ink-3">{l.poPriceCents !== null ? '送货单上的价' : '票据上的单价'}</span>
            <span className="w-32 shrink-0">
              <MoneyInput
                value={price[l.id] ?? ''}
                onChange={(e) => setPrice((p) => ({ ...p, [l.id]: e.target.value }))}
                placeholder={l.poPriceCents !== null ? plain(l.poPriceCents * 10) : undefined}
                className="h-10 text-right"
                data-testid={`inbound-price-${l.id}`}
              />
            </span>
            <span className="shrink-0">元/{m.purchaseUnit}</span>
          </label>
        )}
        {m.expiryTracked && (
          <label className="flex items-center gap-1.5">
            <span className="shrink-0 font-semibold text-ink-3">到期日</span>
            <Input type="date" fullWidth={false} className="h-10 w-40" value={expires[l.id] ?? ''} onChange={(e) => setExpires((p) => ({ ...p, [l.id]: e.target.value }))} />
          </label>
        )}
        {priced && (
          <p className="basis-full text-[12px] text-ink-3">
            {m.purchaseUnit !== m.inventoryUnit && `${conversionText(m.purchaseUnit, m.purchaseFactorMilli, m.inventoryUnit)}。`}
            {l.poPriceCents !== null ? '和采购单一样就不用填；不一样的由采购确认后补差价。' : '空着按参考价。'}
          </p>
        )}
      </div>
    );
  };
  return {
    note,
    setNote,
    field,
    problem,
    lines: rows.map((r) => ({ lineId: r.l.id, receivedMilli: r.milli ?? 0, ...(r.cents !== null ? { priceCents: r.cents } : {}), ...(expires[r.l.id] ? { expiresOn: expires[r.l.id] } : {}) })),
  };
}

/** 采购补物料：选哪一样，数量折成库存单位 */
function useLink(b: DeptInbound) {
  const open = b.lines.filter((l) => !l.material);
  const materials = useMaterials(true, b.can.link);
  const [picked, setPicked] = useState<Record<number, Material>>({});
  const [qty, setQty] = useState<Record<number, string>>({});
  const taken = useMemo(() => new Set([...b.lines.flatMap((l) => (l.material ? [l.material.id] : [])), ...Object.values(picked).map((m) => m.id)]), [b.lines, picked]);
  const rows = open.flatMap((l) => (picked[l.id] ? [{ l, m: picked[l.id]!, milli: parseQty(qty[l.id] ?? '', picked[l.id]!.decimals) }] : []));
  const wrong = rows.find((r) => !r.milli || r.milli <= 0);
  const problem = rows.length === 0 ? '先在「信息管理」建好物料，再在这里选上' : wrong ? `请填「${wrong.m.name}」折合多少${wrong.m.inventoryUnit}` : null;
  const field = (l: DeptInboundLine) => {
    const m = picked[l.id];
    if (!m)
      return (
        <MaterialPicker
          materials={materials.data ?? []}
          taken={taken}
          onPick={(x) => {
            setPicked((p) => ({ ...p, [l.id]: x }));
            // 单位一样的数量直接带过来，不一样的要自己折
            setQty((p) => ({ ...p, [l.id]: x.inventoryUnit === l.itemUnit ? plain(l.qtyMilli) : '' }));
          }}
          placeholder="选建好的物料：名称、编码"
        />
      );
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-paper-2/60 px-3 py-2">
        <span className="min-w-0 flex-1 basis-40 font-bold">{m.name}</span>
        <Input
          value={qty[l.id] ?? ''}
          inputMode="decimal"
          fullWidth={false}
          className="num h-10 w-24 text-right"
          aria-label={`${l.itemName}折合多少${m.inventoryUnit}`}
          onChange={(e) => setQty((p) => ({ ...p, [l.id]: e.target.value }))}
          data-testid={`inbound-link-qty-${l.id}`}
        />
        {m.inventoryUnit}
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            setPicked((p) => {
              const { [l.id]: _gone, ...rest } = p;
              return rest;
            })
          }
        >
          换一样
        </Button>
        {m.inventoryUnit !== l.itemUnit && (
          <p className="basis-full text-[12px] text-ink-3">
            部门写的是 {formatQty(l.qtyMilli)} {l.itemUnit}，这里填一共多少{m.inventoryUnit}
          </p>
        )}
      </div>
    );
  };
  return { field, problem, lines: rows.map((r) => ({ lineId: r.l.id, materialId: r.m.id, qtyMilli: r.milli })) };
}
