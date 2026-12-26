// 部门小仓的单据详情（原「本部门小仓」页，v0.7.11 起；店主 2026-12-25 并进部门资产）：看明细、签收领料、撤回与提交自己的单、从领料单退库。

import { useState } from 'react';
import { Link } from 'react-router';
import { FilePen, PackageCheck, Send, Undo2, X } from 'lucide-react';
import { COUNT_REASON_LABELS, INV_DOC_META, type DeptStockMeta, type InvDoc } from '@shared/inventory';
import { splitToPlaces } from '@shared/dept-places';
import { formatQty } from '@shared/quantity';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Money } from '../../components/Money';
import { Sheet } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { useToast } from '../../components/Toast';
import { Badge, Button, IconButton, Notice, Select, Spinner, Textarea } from '../../components/ui';
import { ReturnForm } from '../dept-items/DeptReturns';
import { useDeptSubmit } from '../dept-items/useDeptSubmit';
import { useDeptDoc, useDeptPlaces, useInvalidateDept } from '../dept-stock/queries';
import { Qty, SimRule, StatusChip } from '../inventory/parts';
import { docTitle } from './DocList';
import { placesUrl } from './PlacesSheet';

export function DeptDocSheet({ id, dept, meta, onClose }: { id: number | null; dept: { id: number; name: string }; meta: DeptStockMeta; onClose: () => void }) {
  return (
    <Sheet open={!!id} onClose={onClose} label="本部门小仓单据" width="w-[min(620px,100vw)]">
      {id && <DeptDocDetail key={id} id={id} dept={dept} meta={meta} onClose={onClose} />}
    </Sheet>
  );
}

function DeptDocDetail({ id, dept, meta, onClose }: { id: number; dept: { id: number; name: string }; meta: DeptStockMeta; onClose: () => void }) {
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateDept();
  const q = useDeptDoc(id);
  const [busy, setBusy] = useState<string | null>(null);
  const [signNote, setSignNote] = useState('');
  const [cancelOpen, setCancelOpen] = useState(false);
  const [returning, setReturning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (q.error) return <Notice tone="error" title={errorMessage(q.error)} className="m-5" />;
  if (!q.data)
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  const doc = q.data;
  const unit = (l: InvDoc['lines'][number]) => l.inventoryUnit;
  const canOperate = meta.canOperate;
  const mine = doc.createdBy === session.staff.id;

  const run = async (name: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(name);
    setError(null);
    try {
      await fn();
      toast({ tone: 'success', title: done, body: doc.docNo });
      await invalidate();
    } catch (e) {
      if (e instanceof UncertainError) setError('网络不稳，结果待确认：请稍后刷新这张单查看；重新点一次不会重复办理。');
      else setError(errorMessage(e));
      void q.refetch();
    } finally {
      setBusy(null);
    }
  };

  const sign = () => run('sign', () => api.post(`/api/erp/dept-stock/docs/${id}/sign`, { note: signNote.trim() }), '已签收');
  const submit = () => run('submit', () => api.post(`/api/erp/dept-stock/docs/${id}/submit`, {}), '已提交');
  const canSign = doc.docType === 'issue' && doc.status === 'confirmed' && doc.warehouse !== null && !doc.deptSign && !doc.fromOldStock && canOperate;
  // 急采由采购登记、修改（8.0.1），部门这里只看
  const editable = (doc.status === 'draft' || doc.status === 'returned') && (mine || session.staff.role === 'owner') && !doc.urgent;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-start gap-3 border-b border-line bg-card px-5 py-4">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-semibold text-ink-3">
            {dept.name}小仓 · {docTitle(doc)}
          </p>
          <h2 className="num text-[18px] font-bold">{doc.docNo}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <StatusChip status={doc.status} />
            {doc.urgent && (
              <Badge tone="yuzu">
                急采 · 上限 <Money cents={doc.urgentCapCents ?? 0} />
              </Badge>
            )}
            {doc.deptSign && <Badge tone="pine">已签收</Badge>}
          </div>
        </div>
        <IconButton label="关闭" onClick={onClose} className="-mt-1 -mr-2">
          <X className="size-[18px]" />
        </IconButton>
      </header>

      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[13px]">
          <Info label="单据日期" value={doc.docDate} />
          <Info label={doc.docType === 'receipt' ? '供应商' : '部门'} value={doc.supplier?.name ?? doc.department?.name ?? '—'} />
          {doc.handler && <Info label={doc.docType === 'issue' ? '领料人' : '经手人'} value={doc.handler} />}
          {doc.docType === 'direct_use' && <Info label="用途" value={doc.usePurpose ?? '（v8.0.7 以前没记）'} />}
          {doc.useHandler && <Info label="耗用经办人" value={doc.useHandler.name} />}
          <Info label="登记" value={`${doc.createdByName} · ${formatDateTime(doc.createdAt)}`} />
          {doc.confirmedByName && <Info label={doc.urgent ? '仓库验收' : '生效'} value={`${doc.confirmedByName} · ${doc.confirmedAt ? formatDateTime(doc.confirmedAt) : ''}`} />}
          {doc.purchaseOrder && <Info label="补的采购单" value={doc.purchaseOrder.docNo} />}
          {doc.note && <Info label="备注" value={doc.note} wide />}
        </dl>

        {doc.status === 'returned' && doc.returnedReason && (
          <Notice tone="warning" title="退回修改">
            {doc.returnedReason}
          </Notice>
        )}
        {doc.urgent && doc.status === 'submitted' && (
          <Notice tone="info" title={doc.urgentApprovedAt ? '急采已批准，等仓库到部门验收' : '急采审批中'}>
            采购给本部门买的急采：按金额分级审批，批了以后仓库到部门验收，确认后才进本部门小仓。
          </Notice>
        )}
        {doc.urgent && doc.status === 'confirmed' && !doc.purchaseOrder && (
          <Notice tone="info" title="等采购补采购单">
            急采已经进本部门小仓；补采购单由采购办，部门不用管。
          </Notice>
        )}
        {doc.deptSign && (
          <Notice tone="success" title={`${doc.deptSign.signedByName} 已签收 · ${formatDateTime(doc.deptSign.signedAt)}`}>
            {doc.deptSign.note || '没有差异'}
          </Notice>
        )}

        <section>
          <h3 className="mb-2 text-[13px] font-bold text-ink-2">明细</h3>
          <ul className="divide-y divide-line/70 rounded-lg border border-line">
            {doc.lines.map((l) => (
              <li key={l.id} className="flex items-start gap-3 px-3.5 py-2.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13.5px] font-bold">{l.materialName}</span>
                  <span className="num block truncate text-[12px] text-ink-3">
                    {l.materialCode}
                    {l.specification && ` · ${l.specification}`}
                    {doc.docType === 'count' && l.bookMilli !== null && l.countedMilli !== null && (
                      <>
                        {' '}
                        · 账面 {formatQty(l.bookMilli)} → 实盘 {formatQty(l.countedMilli)}
                        {l.diffReason && ` · ${COUNT_REASON_LABELS[l.diffReason]}`}
                      </>
                    )}
                    {l.priceCents !== null && doc.docType === 'receipt' && (
                      <>
                        {' '}
                        · 单价 <Money cents={l.priceCents} />/{l.purchaseUnit}
                      </>
                    )}
                    {l.note && ` · ${l.note}`}
                  </span>
                </span>
                <span className="shrink-0 text-right">
                  <Qty
                    milli={doc.docType === 'count' ? l.qtyMilli : INV_DOC_META[doc.docType].direction === 'out' && doc.docType !== 'issue' ? -l.qtyMilli : l.qtyMilli}
                    unit={unit(l)}
                    signed
                    className="text-[14px] font-bold"
                  />
                  {l.amountCents !== null && doc.docType === 'receipt' && <Money cents={l.amountCents} className="block text-[12px] text-ink-3" />}
                </span>
              </li>
            ))}
          </ul>
          {doc.docType === 'receipt' && doc.amountCents !== null && (
            <p className="mt-2 text-right text-[13px]">
              合计 <Money cents={doc.amountCents} className="text-[16px] font-bold" />
            </p>
          )}
        </section>

        {canSign && (
          <section className="rounded-lg border border-yuzu-deep/30 bg-yuzu-tint/60 p-3.5" data-testid="dept-sign">
            <p className="flex items-center gap-1.5 text-[13.5px] font-bold">
              <PackageCheck className="size-4" />
              部门签收（第二次验收）
              <SimRule />
            </p>
            <p className="mt-1 text-[12.5px] text-ink-3">对照实物核对数量；有差异写在下面，仓库据此做退回或盘点。超过 {meta.signDueDays} 天没签收会在仓库的待办里标出。</p>
            <SignPlaces deptId={dept.id} lines={doc.lines} />
            <Textarea value={signNote} onChange={(e) => setSignNote(e.target.value)} maxLength={200} rows={2} placeholder="差异说明（没有差异可以不填）" aria-label="签收差异说明" className="mt-2" />
            <div className="mt-2 flex justify-end">
              <Button variant="primary" loading={busy === 'sign'} icon={<PackageCheck className="size-4" />} onClick={sign} data-testid="dept-sign-submit">
                签收
              </Button>
            </div>
          </section>
        )}

        {error && <Notice tone="error" title={error} />}

        {doc.approvals.length > 0 && (
          <section>
            <h3 className="mb-2 text-[13px] font-bold text-ink-2">记录</h3>
            <ol className="space-y-1 text-[12.5px] text-ink-2">
              {doc.approvals.map((a) => (
                <li key={a.id}>
                  <span className="num text-ink-3">{formatDateTime(a.createdAt)}</span> · {a.actorName} · {APPROVAL_LABELS[a.action] ?? a.action}
                  {a.reason && `：${a.reason}`}
                </li>
              ))}
            </ol>
          </section>
        )}
      </div>

      {/* 退库（docs/DEPT_ITEMS.md 第 3 节）：签没签收都能退；东西还在本部门就行 */}
      {doc.docType === 'issue' && doc.status === 'confirmed' && doc.warehouse !== null && canOperate && (session.staff.role === 'owner' || dept.id === meta.myDepartmentId) && (
        <footer className="flex shrink-0 justify-end border-t border-line bg-card px-5 py-3">
          <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => setReturning(true)} data-testid="dept-doc-return">
            退库
          </Button>
          <ReturnForm open={returning} onClose={() => setReturning(false)} deptId={dept.id} issue={{ id: doc.id, docNo: doc.docNo, materialIds: doc.lines.map((l) => l.materialId) }} />
        </footer>
      )}
      {editable && (
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-line bg-card px-5 py-3">
          <Button variant="ghost" disabled={!!busy} onClick={() => setCancelOpen(true)}>
            撤回
          </Button>
          <Link to={`/erp/dept-assets/docs/${doc.id}/edit?dept=${dept.id}`}>
            <Button variant="secondary" icon={<FilePen className="size-4" />}>
              修改
            </Button>
          </Link>
          <Button variant="primary" loading={busy === 'submit'} icon={<Send className="size-4" />} onClick={submit}>
            提交
          </Button>
        </footer>
      )}
      {doc.status === 'submitted' && (mine || session.staff.role === 'owner') && (
        <footer className="flex shrink-0 justify-end gap-2 border-t border-line bg-card px-5 py-3">
          <Button variant="ghost" disabled={!!busy} onClick={() => setCancelOpen(true)}>
            撤回
          </Button>
        </footer>
      )}
      <ReasonDialog
        open={cancelOpen}
        title={`撤回 ${doc.docNo}`}
        description="撤回未生效的单据，不影响库存。"
        confirmLabel="确认撤回"
        busy={busy === 'cancel'}
        onClose={() => setCancelOpen(false)}
        onConfirm={async (reason) => {
          await run('cancel', () => api.post(`/api/erp/dept-stock/docs/${id}/cancel`, { reason }), '已撤回');
          setCancelOpen(false);
        }}
      />
    </div>
  );
}

const APPROVAL_LABELS: Record<string, string> = {
  create: '登记',
  submit: '提交',
  approve: '确认生效',
  return: '退回修改',
  cancel: '撤回',
  void: '冲销',
  sign: '部门签收',
  revise: '修改',
  close: '关闭',
};

function Info({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn('min-w-0', wide && 'col-span-2')}>
      <dt className="text-[12px] font-semibold text-ink-3">{label}</dt>
      <dd className="truncate">{value}</dd>
    </div>
  );
}

/** 签收时写出每样该放哪（店主 2026-12-25）：一处的直接写；放几处的按「来货先放这里」或应放数量分；第一次来的点一下选，不选也能签收 */
function SignPlaces({ deptId, lines }: { deptId: number; lines: InvDoc['lines'] }) {
  const data = useDeptPlaces(deptId).data;
  const { submit, busy, error } = useDeptSubmit('dept_place');
  const waiting = useErpPending(['dept_place']).length > 0;
  const live = data?.places.filter((p) => p.active) ?? [];
  // 台面日耗品领到就算用掉，不标位置
  const rows = lines.filter((l) => !l.autoConsumed);
  if (!data || live.length === 0 || rows.length === 0) return null;
  const name = (id: number) => live.find((p) => p.id === id)?.name ?? '';
  return (
    <div className="mt-2 space-y-1.5" data-testid="sign-places">
      <p className="text-[12.5px] font-bold text-ink-2">放到哪</p>
      <ErpPendingPanel types={['dept_place']} />
      <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card">
        {rows.map((l) => {
          const at = data.materials.filter((m) => m.materialId === l.materialId);
          const split = splitToPlaces(l.qtyMilli, at, 10 ** (3 - l.decimals));
          return (
            <li key={l.id} className="flex min-h-11 items-center gap-3 px-3 py-1.5 text-[13px]" data-testid={`sign-place-${l.materialCode}`}>
              <span className="min-w-0 flex-1 truncate font-semibold">{l.materialName}</span>
              {split ? (
                <span className="shrink-0 text-right font-bold text-pine">{split.map((s) => (split.length === 1 ? name(s.placeId) : `${name(s.placeId)} ${formatQty(s.qtyMilli)}`)).join('、')}</span>
              ) : at.length > 0 ? (
                <span className="shrink-0 text-right text-ink-2">{at.map((m) => name(m.placeId)).join(' 或 ')}</span>
              ) : data.can.tag ? (
                <Select
                  fullWidth={false}
                  value=""
                  disabled={busy || waiting}
                  className="h-9 w-36 text-[13px]"
                  aria-label={`${l.materialName}放在哪`}
                  onChange={(e) =>
                    void submit({
                      url: placesUrl(deptId),
                      body: { action: 'put', placeId: Number(e.target.value), materialIds: [l.materialId], mode: 'add' },
                      summary: `${l.materialName} 放在 ${name(Number(e.target.value))}`,
                      done: '位置已标好',
                    })
                  }
                >
                  <option value="">选位置</option>
                  {live.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="shrink-0 text-ink-3">没标位置</span>
              )}
            </li>
          );
        })}
      </ul>
      {error && <Notice tone="error" title={error} />}
    </div>
  );
}
