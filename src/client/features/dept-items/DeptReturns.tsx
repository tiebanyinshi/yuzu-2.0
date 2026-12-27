// 部门退库（店主 2026-12-23，docs/DEPT_ITEMS.md 第 3 节）：部门在「本部门小仓 → 退库」申请，库管在「库存 → 部门退库」收货。
// 库管收到实物、填实收以后部门库存才减、总仓才加；全程没有价格。

import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { PackageCheck, Plus, Undo2 } from 'lucide-react';
import { DEPT_RETURN_MAX_LINES, DEPT_RETURN_NEXT_LABELS, DEPT_RETURN_STATUS_LABELS, type DeptReturn, type DeptReturnNextStep } from '@shared/dept-items';
import { formatQty, parseQty } from '@shared/quantity';
import { errorMessage } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useCan } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Dialog, Sheet } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Card, Field, InfoItem, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { useDeptStock } from '../dept-stock/queries';
import { useDeptReturn, useDeptReturns, useSupplierHints } from './queries';
import { useDeptSubmit } from './useDeptSubmit';
import { CategoryCascader } from '../inventory/CategoryCascader';
import { DialogActions, TextField, AreaField } from '../inventory/formParts';
import { matchesMaterial } from '../inventory/inputs';
import { waiting } from '../inventory/listParts';
import { categoryTree, inCategory, type CategoryPick } from '../inventory/materialCategories';
import { SheetClose, waitingSheet } from '../inventory/sheetParts';

const URL = '/api/erp/dept-returns';
const STATUS_TONE = { submitted: 'yuzu', received: 'pine', rejected: 'clay', cancelled: 'neutral' } as const;

/** 退库申请的列表：部门看自己的，库管看全店的（showDept） */
export function ReturnList({
  filter,
  showDept,
  empty,
  onOpen,
}: {
  filter: { departmentId?: number; status?: DeptReturn['status'] };
  showDept?: boolean;
  empty: { title: string; description?: string };
  onOpen: (id: number) => void;
}) {
  const q = useDeptReturns(filter);
  if (q.isPending) return <Skeleton className="h-48" />;
  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} />;
  const items = q.data.pages.flatMap((p) => p.items);
  if (items.length === 0) return <EmptyState art="calm" title={empty.title} description={empty.description} />;
  return (
    <div className="space-y-3">
      <Card className="overflow-hidden">
        <ul className="divide-y divide-line/70" data-testid="return-list">
          {items.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onOpen(r.id)}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-3 text-left hover:bg-paper-2"
                data-testid={`return-${r.id}`}
              >
                <span className="min-w-0">
                  <span className="block truncate text-[14px] font-bold">
                    {showDept && `${r.department.name} · `}
                    {r.lines
                      .slice(0, 3)
                      .map((l) => `${l.materialName} ${formatQty(l.qtyMilli)} ${l.inventoryUnit}`)
                      .join('、')}
                    {r.lines.length > 3 && ` 等 ${r.lines.length} 样`}
                  </span>
                  <span className="block truncate text-[12px] text-ink-3">
                    <span className="num">{r.returnNo}</span> · {r.createdBy.name} · {formatDateTime(r.createdAt)} · {r.reason}
                  </span>
                </span>
                <Badge tone={STATUS_TONE[r.status]}>{DEPT_RETURN_STATUS_LABELS[r.status]}</Badge>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {q.hasNextPage && (
        <div className="flex justify-center">
          <Button variant="ghost" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            看更早的
          </Button>
        </div>
      )}
    </div>
  );
}

/** 本部门小仓 → 退库 */
export function DeptReturnsView({ dept, canOperate, onOpen }: { dept: { id: number; name: string }; canOperate: boolean; onOpen: (id: number) => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <div className="space-y-3" data-testid="dept-returns">
      <ErpPendingPanel types={['dept_return']} />
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 text-[12.5px] leading-relaxed text-ink-3">用不上、买多了、送错了的东西在这里退回总仓。库管收到东西点好数，本部门的库存才会减。</p>
        {canOperate && (
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAsking(true)} data-testid="return-add">
            申请退库
          </Button>
        )}
      </div>
      <ReturnList filter={{ departmentId: dept.id }} empty={{ title: '还没有退库', description: '签收过的、部门自己录进来的东西都可以退。' }} onOpen={onOpen} />
      <ReturnForm open={asking} onClose={() => setAsking(false)} deptId={dept.id} />
    </div>
  );
}

/** 申请退库：从小仓结存里勾要退的、填数量；从领料单上点的（issue）先勾好那张单的东西 */
export function ReturnForm({ open, onClose, deptId, issue }: { open: boolean; onClose: () => void; deptId: number; issue?: { id: number; docNo: string; materialIds: number[] } }) {
  const stock = useDeptStock(open ? deptId : null);
  const { submit, busy, error, clearError } = useDeptSubmit('dept_return');
  const pending = useErpPending(['dept_return']);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<CategoryPick>('');
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [reason, setReason] = useState('');
  useResetOnOpen(open, () => {
    clearError();
    setQ('');
    setCat('');
    setPicked({});
    setReason('');
  });
  // 台面日耗品领到就算用掉、没有结存，不能退
  const all = useMemo(() => (stock.data ?? []).filter((r) => r.stockMilli > 0 && !r.counterUse && (!issue || issue.materialIds.includes(r.materialId))), [stock.data, issue]);
  const tree = useMemo(() => categoryTree(all), [all]);
  const rows = useMemo(() => all.filter((r) => r.materialId in picked || (inCategory(r.category, cat) && matchesMaterial(r, q))), [all, q, cat, picked]);
  const chosen = all.filter((r) => r.materialId in picked).map((r) => ({ row: r, milli: parseQty(picked[r.materialId]!, r.decimals) }));
  const bad = chosen.find((c) => !c.milli || c.milli <= 0 || c.milli > c.row.stockMilli);
  const problem =
    pending.length > 0
      ? '上一次的结果待确认，请先在页面上方处理'
      : chosen.length === 0
        ? '请勾选要退的东西'
        : chosen.length > DEPT_RETURN_MAX_LINES
          ? `一次最多退 ${DEPT_RETURN_MAX_LINES} 样`
          : bad
            ? `「${bad.row.name}」的数量要在 0 到 ${formatQty(bad.row.stockMilli)} ${bad.row.inventoryUnit} 之间`
            : reason.trim().length < 2
              ? '请写退库原因'
              : null;
  const save = async () => {
    if (problem) return;
    const ok = await submit({
      url: URL,
      body: { departmentId: deptId, issueDocId: issue?.id ?? null, reason: reason.trim(), lines: chosen.map((c) => ({ materialId: c.row.materialId, qtyMilli: c.milli })) },
      summary: `退库 ${chosen.length} 样：${chosen
        .slice(0, 3)
        .map((c) => c.row.name)
        .join('、')}`,
      done: '已申请退库，把东西交给库管',
    });
    if (ok) onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="申请退库"
      description={issue ? `领料单 ${issue.docNo} 里还在本部门的东西` : '勾选要退的东西、填数量，再把东西交给库管。'}
      width="max-w-2xl"
      footer={
        <>
          {problem && <p className="min-w-0 basis-full self-center text-[12.5px] sm:flex-1 sm:basis-40 text-ink-2">{problem}</p>}
          <DialogActions onCancel={onClose} busy={busy} disabled={!!problem} onConfirm={save} testId="return-submit" confirmLabel="申请退库" />
        </>
      }
    >
      <div className="space-y-3">
        {!issue && (
          <div className="flex flex-wrap gap-2">
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜名称、编码、拼音首字母"
              aria-label="搜要退的东西"
              fullWidth={false}
              className="min-w-0 flex-1 basis-56"
              data-testid="return-search"
            />
            <CategoryCascader tree={tree} total={all.length} value={cat} onChange={setCat} className="w-48 max-sm:w-full" testId="return-category" />
          </div>
        )}
        {waiting(stock, 'h-40') ??
          (rows.length === 0 ? (
            <p className="py-6 text-center text-[13px] text-ink-3">{all.length === 0 ? '本部门没有可以退的结存' : '没有找到，换个词试试'}</p>
          ) : (
            <ul className="scroll-thin max-h-[42dvh] divide-y divide-line/70 overflow-y-auto rounded-lg border border-line">
              {rows.map((r) => {
                const on = r.materialId in picked;
                return (
                  <li key={r.materialId} className="flex min-h-12 items-center gap-3 px-3 py-2">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                      <input
                        type="checkbox"
                        className="size-5 shrink-0 accent-pine"
                        checked={on}
                        onChange={() =>
                          setPicked((p) => {
                            const { [r.materialId]: _gone, ...rest } = p;
                            return on ? rest : { ...p, [r.materialId]: formatQty(r.stockMilli).replaceAll(',', '') };
                          })
                        }
                        data-testid={`return-pick-${r.code}`}
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-[13.5px] font-bold">{r.name}</span>
                        <span className="num block truncate text-[12px] text-ink-3">
                          现有 {formatQty(r.stockMilli)} {r.inventoryUnit} · {r.code}
                          {r.specification && ` · ${r.specification}`}
                        </span>
                      </span>
                    </label>
                    {on && (
                      <span className="flex shrink-0 items-center gap-1.5 text-[13px]">
                        <Input
                          value={picked[r.materialId]}
                          inputMode="decimal"
                          fullWidth={false}
                          className="num h-10 w-20 text-right"
                          aria-label={`${r.name}退多少`}
                          onChange={(e) => setPicked((p) => ({ ...p, [r.materialId]: e.target.value }))}
                          data-testid={`return-qty-${r.code}`}
                        />
                        {r.inventoryUnit}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ))}
        <TextField label="退库原因" id="ret-reason" value={reason} onValue={setReason} maxLength={200} placeholder="例如：买多了、用不上、送错了" data-testid="return-reason" />
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

export function ReturnSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  return (
    <Sheet open={!!id} onClose={onClose} label="退库申请" width="w-[min(580px,100vw)]">
      {id && <ReturnDetail key={id} id={id} onClose={onClose} />}
    </Sheet>
  );
}

function ReturnDetail({ id, onClose }: { id: number; onClose: () => void }) {
  const q = useDeptReturn(id);
  return waitingSheet(q) ?? <ReturnBody r={q.data!} onClose={onClose} />;
}

function ReturnBody({ r, onClose }: { r: DeptReturn; onClose: () => void }) {
  const can = useCan();
  const { submit, busy, error } = useDeptSubmit('dept_return');
  const [rejecting, setRejecting] = useState(false);
  const receive = useReceive(r);
  const act = (body: Record<string, unknown>, label: string, done: string) => submit({ url: `${URL}/${r.id}/act`, body, summary: `${label} ${r.returnNo}`, done });
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="return-detail">
      <header className="flex shrink-0 items-start gap-3 border-b border-line bg-card px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-ink-3">{r.department.name} · 退库</p>
          <h2 className="num text-[18px] font-bold">{r.returnNo}</h2>
          <div className="mt-1">
            <Badge tone={STATUS_TONE[r.status]} data-testid="return-status">
              {DEPT_RETURN_STATUS_LABELS[r.status]}
            </Badge>
          </div>
        </div>
        <SheetClose onClose={onClose} className="-mt-1 -mr-2" />
      </header>
      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <ErpPendingPanel types={['dept_return']} />
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 text-[13px]">
          <InfoItem label="申请">
            {r.createdBy.name} · {formatDateTime(r.createdAt)}
          </InfoItem>
          <InfoItem label="来自领料单">{r.issueDoc?.docNo ?? '—'}</InfoItem>
          <InfoItem label="退库原因" full>
            <span className="whitespace-normal [overflow-wrap:anywhere]">{r.reason}</span>
          </InfoItem>
          {r.handledByName && (
            <InfoItem label={r.status === 'cancelled' ? '撤回' : '处理'} full>
              <span className="whitespace-normal [overflow-wrap:anywhere]">
                {r.handledByName} · {formatDateTime(r.handledAt!)}
                {r.nextStep && ` · ${DEPT_RETURN_NEXT_LABELS[r.nextStep]}`}
                {r.handleNote && ` · ${r.handleNote}`}
              </span>
            </InfoItem>
          )}
          {r.returnDoc && (
            <InfoItem label="库存单据" full>
              {can('inventory.read') ? (
                <Link to={`/inventory/docs?doc=${r.returnDoc.id}`} className="num text-lake underline-offset-2 hover:underline">
                  {r.returnDoc.docNo}
                </Link>
              ) : (
                <span className="num">{r.returnDoc.docNo}</span>
              )}
              {r.returnDoc.voided && ' · 已冲销，库存已加回'}
            </InfoItem>
          )}
        </dl>
        {r.can.handle ? <ReceiveFields r={r} receive={receive} /> : <Lines r={r}>{(l) => (l.receivedMilli === null ? null : `实收 ${formatQty(l.receivedMilli)} ${l.inventoryUnit}`)}</Lines>}
        {error && <Notice tone="error" title={error} />}
        {r.status === 'received' && r.nextStep === 'supplier' && can('inventory.operate') && <SupplierHints r={r} />}
      </div>
      {/* 收货的按钮常驻在底部：小窗口里不会被明细挤下去 */}
      {(r.can.cancel || r.can.handle) && (
        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-line bg-card px-5 py-3">
          {r.can.handle && receive.problem && <p className="mr-auto basis-full text-[12.5px] text-ink-2">{receive.problem}</p>}
          {r.can.cancel && (
            <Button variant="ghost" disabled={busy} icon={<Undo2 className="size-4" />} onClick={() => void act({ action: 'cancel' }, '撤回退库', '已撤回')} data-testid="return-cancel">
              撤回申请
            </Button>
          )}
          {r.can.handle && (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>
                退回申请
              </Button>
              <Button
                variant="primary"
                loading={busy}
                disabled={!!receive.problem}
                icon={<PackageCheck className="size-4" />}
                onClick={() => void act({ action: 'receive', ...receive.body() }, '收下退库', '已收下，部门库存已减')}
                data-testid="return-receive-submit"
              >
                收下
              </Button>
            </>
          )}
        </footer>
      )}
      <ReasonDialog
        open={rejecting}
        title={`退回 ${r.returnNo}`}
        description="东西没送来、或者不该退的，写明原因退给部门。库存不变。"
        confirmLabel="退回申请"
        busy={busy}
        testId="return-reject"
        onClose={() => setRejecting(false)}
        onConfirm={async (note) => {
          if (await act({ action: 'reject', note }, '退回退库', '已退回')) setRejecting(false);
        }}
      />
    </div>
  );
}

function Lines({ r, children }: { r: DeptReturn; children: (l: DeptReturn['lines'][number]) => ReactNode }) {
  return (
    <section>
      <h3 className="mb-2 text-[13px] font-bold text-ink-2">明细</h3>
      <ul className="divide-y divide-line/70 rounded-lg border border-line">
        {r.lines.map((l) => (
          <li key={l.id} className="flex min-h-12 items-center gap-3 px-3.5 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px] font-bold">{l.materialName}</span>
              <span className="num block truncate text-[12px] text-ink-3">
                申请退 {formatQty(l.qtyMilli)} {l.inventoryUnit} · {l.materialCode}
                {l.specification && ` · ${l.specification}`}
              </span>
            </span>
            <span className="shrink-0 text-[13px] font-bold">{children(l)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 库管收货时填的：默认按申请数，点出来不一样就改 */
function useReceive(r: DeptReturn) {
  const [got, setGot] = useState<Record<number, string>>(() => Object.fromEntries(r.lines.map((l) => [l.id, formatQty(l.qtyMilli).replaceAll(',', '')])));
  const [nextStep, setNextStep] = useState<DeptReturnNextStep>('keep');
  const [note, setNote] = useState('');
  const lines = r.lines.map((l) => ({ l, milli: got[l.id]!.trim() === '0' ? 0 : parseQty(got[l.id]!, l.decimals) }));
  const bad = lines.find((x) => x.milli === null || x.milli < 0 || x.milli > x.l.qtyMilli);
  const short = lines.some((x) => x.milli !== null && x.milli < x.l.qtyMilli);
  const over = lines.find((x) => (x.milli ?? 0) > x.l.stockMilli);
  const problem = bad
    ? `「${bad.l.materialName}」的实收要在 0 到 ${formatQty(bad.l.qtyMilli)} 之间`
    : lines.every((x) => x.milli === 0)
      ? '一样都没收到，请点「退回申请」'
      : over
        ? `「${over.l.materialName}」部门账上只剩 ${formatQty(over.l.stockMilli)} ${over.l.inventoryUnit}，请先让部门核对`
        : short && note.trim().length < 2
          ? '实收比申请的少，请写明差在哪里'
          : null;
  return { got, setGot, nextStep, setNextStep, note, setNote, short, problem, body: () => ({ nextStep, note: note.trim(), lines: lines.map((x) => ({ lineId: x.l.id, receivedMilli: x.milli! })) }) };
}

function ReceiveFields({ r, receive }: { r: DeptReturn; receive: ReturnType<typeof useReceive> }) {
  return (
    <section className="space-y-3" data-testid="return-receive">
      <Lines r={r}>
        {(l) => (
          <span className="flex items-center gap-1.5 font-normal">
            实收
            <Input
              value={receive.got[l.id]}
              inputMode="decimal"
              fullWidth={false}
              className="num h-10 w-20 text-right"
              aria-label={`${l.materialName}实收多少`}
              onChange={(e) => receive.setGot((g) => ({ ...g, [l.id]: e.target.value }))}
              data-testid={`return-got-${l.materialCode}`}
            />
            {l.inventoryUnit}
          </span>
        )}
      </Lines>
      <Field label="收下以后">
        <Segmented<DeptReturnNextStep>
          ariaLabel="收下以后怎么办"
          value={receive.nextStep}
          onChange={receive.setNextStep}
          options={[
            { value: 'keep', label: DEPT_RETURN_NEXT_LABELS.keep },
            { value: 'supplier', label: DEPT_RETURN_NEXT_LABELS.supplier },
          ]}
        />
      </Field>
      <AreaField label={receive.short ? '差在哪里' : '说明（选填）'} id="ret-note" rows={2} maxLength={200} value={receive.note} onValue={(v) => receive.setNote(v)} data-testid="return-note" />
    </section>
  );
}

/** 准备退供应商：列出最近从谁那里收过，点过去按那张收货单开退供应商 */
function SupplierHints({ r }: { r: DeptReturn }) {
  const q = useSupplierHints(r.id, true);
  const can = useCan();
  if (!q.data) return null;
  const name = new Map(r.lines.map((l) => [l.materialId, l]));
  return (
    <Notice tone="info" title="退供应商还要另开一张单" data-testid="return-hints">
      {q.data.length === 0 ? (
        '没有找到这些东西的收货单（部门自己买的、初始库存录进来的），不能按单退供应商，请线下处理。'
      ) : (
        <ul className="space-y-1">
          {q.data.flatMap((h) =>
            h.receipts.map((d) => {
              const l = name.get(h.materialId);
              return (
                <li key={`${h.materialId}-${d.docId}`}>
                  {l?.materialName}：{d.docDate} 从 {d.supplierName} 收过，还能退 {formatQty(d.returnableMilli)} {l?.inventoryUnit}{' '}
                  {can('supplierReturn.create') && d.inCentral ? (
                    <Link to={`/inventory/new/supplier_return?src=${d.docId}`} className="font-semibold text-lake underline-offset-2 hover:underline">
                      按 {d.docNo} 退
                    </Link>
                  ) : (
                    <span className="num">{d.docNo}</span>
                  )}
                </li>
              );
            }),
          )}
        </ul>
      )}
    </Notice>
  );
}
