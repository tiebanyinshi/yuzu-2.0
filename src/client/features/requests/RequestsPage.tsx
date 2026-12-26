// 部门采购需求单（v0.7.8，飞书需求 RQ-005 第二步）：部门提需求、采购审核；采购勾选已通过的行转采购单。
// 每一行的下单、到货、退货由采购单与收货单算出来（不手填）。
// 8.0.1（采购组整改 02、03）：红点紧急、绿点普通，待审核按紧急在前、期望到货日期早的在前排；截单以后提交的当天不能通过。
// 8.1.10 核库转领用：库管多一个页签「待核库」；需求行上写总仓结存与核库结果，部门在这里答复替代（StockCheck.tsx）。

import { PettySourceCard } from './PettySourceCard';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ClipboardList, Download, ExternalLink, Inbox, ListChecks, PackageCheck, PackageSearch, Pencil, Plus, ShoppingCart } from 'lucide-react';
import { formatQty } from '@shared/quantity';
import { formatYuan } from '@shared/money';
import {
  PAYMENT_INTENT_LABELS,
  REQUEST_STATUS_LABELS,
  requestConverted,
  requestStatusLabel,
  stockCheckOpen,
  type PurchaseRequest,
  type PurchaseRequestSummary,
  type RequestLine,
  type RequestLineMallInfo,
  type RequestLineProgress,
  type RequestMallInfo,
  type RequestStatus,
} from '@shared/requests';
import { channelLabel } from '@shared/purchasing';
import type { ReissueLine } from '@shared/dispatch';
import { DOC_ROW } from '../../lib/docRow';
import { LineHoldText } from '../dept-request/holds';
import { api, errorMessage } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ImageThumbs } from '../../components/Images';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Sheet } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import type { MallFixItemInput } from '@shared/mall-fix';
import { FixItemsPicker, fixItemsProblem } from './FixItemsPicker';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { PurchaseFlowPanel } from '../purchasing/PurchaseFlow';
import { ErpPage } from '../erp/ErpHome';
import { DraftBox } from './DraftBox';
import { useDrafts } from './drafts';
import { PriorityDot, PriorityTag } from './parts';
import { useInvalidateRequests, useOpenLines, useRequest, useRequestMeta, useRequests } from './queries';
import { LineStockInfo, StockCheckDialog, SubstituteAnswer } from './StockCheck';
import { ReissueButton, useCanReissue } from './ReissueDialog';
import { RequestStopsPanel } from './RequestStops';
import { ValueOptions, RowOptions } from '../inventory/formParts';
import { waiting } from '../inventory/listParts';
import { useRun } from '../inventory/useRun';
import { SheetTitle } from '../inventory/sheetParts';

export const REQUEST_STATUS_TONE: Record<RequestStatus, 'pine' | 'yuzu' | 'neutral' | 'clay'> = {
  submitted: 'yuzu',
  returned: 'clay',
  approved: 'pine',
  rejected: 'neutral',
  cancelled: 'neutral',
  issued: 'pine',
};

/** 列表、详情上状态的颜色：等主管确认、在核库的标橙；都转了采购单的标蓝（8.3.8） */
const statusTone = (r: Pick<PurchaseRequestSummary, 'status' | 'deptConfirm' | 'stockCheck' | 'unorderedLines' | 'orderedLines' | 'reviewRoute'>) =>
  r.status === 'submitted' && (r.reviewRoute === 'gmo' || r.deptConfirm.state === 'pending' || stockCheckOpen(r.stockCheck)) ? 'ember' : requestConverted(r) ? 'lake' : REQUEST_STATUS_TONE[r.status];

/** 转采购单（8.3.8，店主 2026-12-02）：带这张需求单待转的行去新建采购单（物料、数量带过去；同一行不会被转两次，服务端也拦） */
const toPoPath = (lineIds: readonly number[]) => `/purchasing/new?requestLines=${lineIds.join(',')}`;

const PROGRESS: Record<RequestLineProgress['state'], { label: string; tone: 'neutral' | 'lake' | 'yuzu' | 'pine' }> = {
  none: { label: '未下单', tone: 'neutral' },
  sourcing: { label: '询价中', tone: 'yuzu' },
  ordered: { label: '已下单', tone: 'lake' },
  partial: { label: '部分到货', tone: 'yuzu' },
  received: { label: '已到货', tone: 'pine' },
  closed: { label: '采购单已关闭', tone: 'neutral' },
  issued: { label: '已领用', tone: 'pine' },
  stopped: { label: '已终止', tone: 'neutral' },
};

const ACTION_LABELS: Record<string, string> = { create: '新建', submit: '提交', revise: '修改', approve: '通过', return: '退回', cancel: '结束', stock: '核库' };

export function RequestsPage() {
  const can = useCan();
  const meta = useRequestMeta();
  const [params, setParams] = useSearchParams();
  // 转采购单要能编采购单：负责人（v0.7.11 起能审核需求单）只审核，不转单
  const canConvert = can('request.review') && can('purchase.manage');
  /** 行内的「转采购单」（8.3.8）：已通过、还有待转的行时才有 */
  const rowToPo = (r: { status: RequestStatus; openLineIds: number[] }) => canConvert && r.status === 'approved' && r.openLineIds.length > 0;
  // 核库（8.1.10）：库管的「待核库」页签
  const canStock = can('request.stock');
  const view = params.get('view') === 'open' && canConvert ? 'open' : params.get('view') === 'stock' && canStock ? 'stock' : 'list';
  const session = useSession();
  const [status, setStatus] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  // 按提交日期筛选；不填就是全部（导出时没填按本月）
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  // 8.2.12（R1）：按单号 / 商城单号 / 物品名称搜（服务端，停手 250 毫秒再查）
  const [qText, setQText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(qText.trim()), 250);
    return () => clearTimeout(t);
  }, [qText]);
  // 状态里的「待核库」不是需求单的状态，按 stock=open 查
  const list = useRequests(
    view === 'stock'
      ? { stock: 'open' }
      : {
          status: status && status !== 'stock' && status !== 'to_po' ? status : undefined,
          stock: status === 'stock' ? 'open' : undefined,
          // 待转采购单（8.3.8）：已通过、还有待转的行的需求单
          convert: status === 'to_po' ? 'open' : undefined,
          departmentId: departmentId || undefined,
          from: from || undefined,
          to: to || undefined,
          q: q || undefined,
        },
  );
  // 导出与列表同一个筛选：状态里的「待核库」按 stock=open 导（Codex 审查 b3ca67a）
  const exportQs = new URLSearchParams(
    Object.entries({
      from: from || `${session.calendarToday.slice(0, 8)}01`,
      to: to || session.calendarToday,
      status: status === 'stock' || status === 'to_po' ? '' : status,
      stock: status === 'stock' ? 'open' : '',
      convert: status === 'to_po' ? 'open' : '',
      departmentId,
      // 搜索词也带上：导出的就是列表里搜出来的那些单
      q,
    }).filter(([, v]) => v) as [string, string][],
  ).toString();
  const openId = Number(params.get('request')) || null;
  const setView = (v: 'list' | 'open' | 'stock') => setParams(v === 'list' ? {} : { view: v }, { replace: true });
  const open = (id: number | null) => setParams(id ? { request: String(id) } : {}, { replace: true });
  const me = list.data?.me ?? meta.data?.me;
  // 我当主管的部门里、等主管确认的（店主不在这里列：店主能替任何部门确认，待审核的列表里看得到）
  const waitingForMe = (list.data?.requests ?? []).filter(
    (r) => r.status === 'submitted' && r.deptConfirm.state === 'pending' && (r.deptConfirm.head?.id === session.staff.id || (me?.headOf ?? []).includes(r.department.id)),
  );
  // 草稿箱（供应链二次整改 03）：自己没提交的草稿
  const drafts = useDrafts(null, can('request.create'));
  const [boxOpen, setBoxOpen] = useState(false);
  const draftCount = drafts.data?.drafts.length ?? 0;

  return (
    <ErpPage
      title="采购需求单"
      description="部门提需求（新产品要带参考链接和图片），采购审核后勾选转采购单；下单、到货、退货由采购单与收货单自动回写。"
      actions={
        <div className="flex flex-wrap gap-2">
          {can('expense.export') && (
            <a href={`/api/erp/requests/export?${exportQs}`} download data-testid="requests-export">
              <Button variant="secondary" icon={<Download className="size-4" />}>
                导出需求单
              </Button>
            </a>
          )}
          {can('request.create') && (
            <Button variant="secondary" icon={<Inbox className="size-4" />} onClick={() => setBoxOpen(true)} data-testid="requests-draft-box">
              草稿箱{draftCount > 0 ? `（${draftCount}）` : ''}
            </Button>
          )}
          {can('request.create') && (
            <Link to="/erp/requests/new">
              <Button variant="secondary" icon={<Plus className="size-4" />} data-testid="request-new">
                提需求
              </Button>
            </Link>
          )}
          {/* 买过的东西勾一勾就能提（docs/DEPT_ASSETS.md 第 7.2 节）；新产品走「提需求」 */}
          {can('request.create') && (
            <Link to="/erp/dept-request">
              <Button variant="primary" icon={<ListChecks className="size-4" />} data-testid="request-quick">
                一键申购
              </Button>
            </Link>
          )}
        </div>
      }
    >
      <DraftBox open={boxOpen} onClose={() => setBoxOpen(false)} />
      <div className="space-y-4" data-testid="requests-page">
        <ErpPendingPanel types={['purchase_request', 'request_stock']} onFound={(_, ref) => open(ref.refId)} />
        {/* 部门主管（8.0.17，LC1）：等我确认的 */}
        {waitingForMe.length > 0 && (
          <Notice tone="warning" title={`有 ${waitingForMe.length} 张需求单等你（部门主管）确认`} data-testid="requests-head-notice">
            <span className="flex flex-wrap gap-x-3 gap-y-1">
              {waitingForMe.slice(0, 8).map((r) => (
                <button key={r.id} type="button" className="num font-semibold text-lake hover:underline" onClick={() => open(r.id)} data-testid={`requests-head-open-${r.id}`}>
                  {r.docNo}
                </button>
              ))}
              {waitingForMe.length > 8 && <span className="text-ink-3">……</span>}
              <span className="text-ink-3">确认以后采购才能审核通过。</span>
            </span>
          </Notice>
        )}
        {me && !me.canReview && me.canCreate && !me.departmentId && (
          <Notice tone="warning" title="你的员工档案里还没有填所属部门">
            请店主在「后台 → 员工」里给你选所属部门，之后才能提需求单。
          </Notice>
        )}
        {(canConvert || canStock) && (
          <Segmented
            ariaLabel="需求单视图"
            value={view}
            onChange={setView}
            options={[
              { value: 'list' as const, label: '需求单' },
              ...(canStock ? [{ value: 'stock' as const, label: '待核库' }] : []),
              ...(canConvert ? [{ value: 'open' as const, label: '待转采购单' }] : []),
            ]}
          />
        )}
        {view === 'open' ? (
          <OpenLines />
        ) : view === 'stock' ? (
          <StockQueue list={list} open={open} />
        ) : (
          <>
            <Card className="flex flex-wrap items-center gap-2 p-3">
              <Select aria-label="状态" value={status} onChange={(e) => setStatus(e.target.value)} fullWidth={false} className="w-36" data-testid="requests-status">
                <option value="">全部状态</option>
                <ValueOptions values={Object.keys(REQUEST_STATUS_LABELS) as RequestStatus[]} labels={REQUEST_STATUS_LABELS} />
                <option value="stock">待核库</option>
                {me?.canReview && <option value="to_po">待转采购单</option>}
              </Select>
              {(me?.canReview || me?.canStock) && (
                <Select aria-label="部门" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} fullWidth={false} className="w-40">
                  <option value="">全部部门</option>
                  <RowOptions rows={meta.data?.departments} />
                </Select>
              )}
              <Input
                value={qText}
                onChange={(e) => setQText(e.target.value)}
                placeholder="单号 / 物品名称"
                aria-label="搜索需求单"
                fullWidth={false}
                className="h-9 w-44"
                maxLength={64}
                data-testid="requests-search"
              />
              <label className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-ink-3">
                提交日期
                <Input type="date" fullWidth={false} value={from} max={to || session.calendarToday} onChange={(e) => setFrom(e.target.value)} className="h-9 w-36" aria-label="提交日期从" />
                到
                <Input
                  type="date"
                  fullWidth={false}
                  value={to}
                  min={from || undefined}
                  max={session.calendarToday}
                  onChange={(e) => setTo(e.target.value)}
                  className="h-9 w-36"
                  aria-label="提交日期到"
                />
              </label>
              {me && !me.canReview && !me.canStock && me.departmentName && <span className="text-[13px] text-ink-2">只显示 {me.departmentName} 的需求单与你提的</span>}
              {status === 'submitted' && (
                <span className="text-[12.5px] text-ink-3" data-testid="requests-review-order">
                  按紧急在前、期望到货日期早的在前排
                </span>
              )}
              {meta.data?.cutoff.enabled && <span className="text-[12.5px] text-ink-3">每天 {meta.data.cutoff.time} 截单</span>}
            </Card>
            {waiting(list, 'h-64') ??
              (list.data!.requests.length === 0 ? (
                <EmptyState art="calm" title="还没有需求单" description={can('request.create') ? '点「提需求」登记要买的东西。' : undefined} />
              ) : (
                <Card className="overflow-hidden">
                  <ul className="divide-y divide-line/70">
                    {list.data!.requests.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-center hover:bg-paper-2 md:flex-nowrap">
                        <button
                          type="button"
                          onClick={() => open(r.id)}
                          className={cn('grid min-w-0 flex-1 basis-full items-center gap-x-4 gap-y-1 px-4 py-3 text-left md:grid-cols-[150px_minmax(0,1fr)_150px_minmax(76px,auto)]', DOC_ROW.grid)}
                          data-testid={`request-row-${r.id}`}
                        >
                          <span className="num flex items-start gap-2 text-[13.5px] font-bold">
                            <PriorityDot priority={r.priority} className="mt-1.5" />
                            <span>
                              {r.docNo}
                              <span className="block font-sans text-[12px] font-medium text-ink-3">{formatDateTime(r.submittedAt)}</span>
                            </span>
                          </span>
                          <span className={DOC_ROW.summary}>
                            <span className="block truncate text-[13.5px] font-semibold">
                              {r.summary || '—'}
                              {r.lineCount > 3 ? ` 等 ${r.lineCount} 行` : ''}
                            </span>
                            <span className="block truncate text-[12px] text-ink-3">
                              {r.department.name} · {r.requester.name}
                              {r.needBy ? ` · 期望 ${r.needBy} 到货` : ''}
                              {r.source === 'import' ? ' · 集采导入' : r.source === 'sheet' ? ' · 表格导入' : r.source === 'mall' ? ` · 商城 ${r.externalNo ?? ''}` : ''}
                            </span>
                            {r.pendingStops > 0 && (
                              <span className="block text-[12px] font-semibold text-ember" data-testid={`request-stops-${r.id}`}>
                                {r.pendingStops} 样申请终止，等确认
                              </span>
                            )}
                            {r.lockedToday && (
                              <span className="block text-[12px] font-semibold text-clay" data-testid={`request-locked-${r.id}`}>
                                截单以后提交，{r.approvableOn} 起可以通过
                              </span>
                            )}
                          </span>
                          <span className="hidden text-[12.5px] text-ink-2 md:block">
                            {r.status === 'approved' ? `已下单 ${r.orderedLines}/${r.lineCount} 行 · 到货 ${r.receivedLines} 行` : `${r.lineCount} 行`}
                          </span>
                          {/* Badge 不带测试标识，外面包一层 */}
                          <span className={DOC_ROW.status} data-testid={`request-status-${r.id}`}>
                            <Badge tone={statusTone(r)}>{requestStatusLabel(r)}</Badge>
                          </span>
                        </button>
                        {rowToPo(r) ? (
                          <Link to={toPoPath(r.openLineIds)} className="ml-auto shrink-0 pr-4 pb-3 md:pb-0" data-testid={`request-row-to-po-${r.id}`}>
                            <Button variant="secondary" size="sm" icon={<ShoppingCart className="size-3.5" />}>
                              转采购单
                            </Button>
                          </Link>
                        ) : (
                          // 这一页有的行带按钮：没有按钮的行在电脑上留一样宽，上下几行的列才对得齐
                          list.data!.requests.some(rowToPo) && <span className="hidden w-[114px] shrink-0 md:block" aria-hidden />
                        )}
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
          </>
        )}
      </div>
      <RequestSheet id={openId} onClose={() => open(null)} />
    </ErpPage>
  );
}

/** 待核库（8.1.10，库管）：待核库的在前，进待核库早的在前；等部门确认替代的在后面 */
function StockQueue({ list, open }: { list: ReturnType<typeof useRequests>; open: (id: number) => void }) {
  if (list.isPending) return <Skeleton className="h-64" />;
  if (list.isError && !list.data) return <LoadFailed title="待核库的需求单没取回来" onRetry={() => void list.refetch()} retrying={list.isFetching} />;
  const rows = list.data!.requests;
  if (rows.length === 0) return <EmptyState art="calm" title="没有待核库的需求单" description="部门提交（要主管确认的在主管确认以后）、选了物料而且总仓有货的需求单会列在这里。" />;
  return (
    <Card className="overflow-hidden" data-testid="requests-stock-queue">
      <ul className="divide-y divide-line/70">
        {rows.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => open(r.id)}
              className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-paper-2"
              data-testid={`stock-row-${r.id}`}
            >
              <span className="min-w-0">
                <span className="num block text-[13.5px] font-bold">
                  {r.docNo}
                  <span className="ml-2 font-sans text-[13px] font-semibold">
                    {r.summary || '—'}
                    {r.lineCount > 3 ? ` 等 ${r.lineCount} 行` : ''}
                  </span>
                </span>
                <span className="block truncate text-[12px] text-ink-3">
                  {r.department.name} · {r.requester.name}
                  {r.stockCheckSince && ` · ${formatDateTime(r.stockCheckSince)} 进待核库`}
                </span>
              </span>
              <Badge tone="ember">{requestStatusLabel(r)}</Badge>
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** 已通过、还没下单的行：勾选后转采购单（可以跨几张需求单；同一物料的几行会合并成采购单的一行） */
function OpenLines() {
  const navigate = useNavigate();
  const lines = useOpenLines(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const toggle = (id: number) =>
    setPicked((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  if (lines.isPending) return <Skeleton className="h-64" />;
  if (lines.error) return <Notice tone="error" title={errorMessage(lines.error)} />;
  if (lines.data!.length === 0) return <EmptyState art="calm" title="没有待转采购单的需求" description="通过审核、还没下单的需求行会列在这里。" />;
  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
        <span className="text-[13px] text-ink-2">勾选要一起下单的行（同一供应商）。同一物料的几行会合并成采购单的一行；新产品在采购单里选或新建物料。</span>
        <Button
          variant="primary"
          icon={<ShoppingCart className="size-4" />}
          disabled={picked.size === 0}
          className="ml-auto"
          onClick={() => navigate(`/purchasing/new?requestLines=${[...picked].join(',')}`)}
          data-testid="open-lines-to-po"
        >
          转采购单{picked.size > 0 ? `（${picked.size} 行）` : ''}
        </Button>
      </div>
      <ul className="divide-y divide-line/70">
        {lines.data!.map((l) => (
          <li key={l.id} className={cn('grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 px-4 py-3', picked.has(l.id) && 'bg-pine-tint/40')}>
            <input
              type="checkbox"
              className="mt-1 size-4 accent-[var(--color-pine)]"
              checked={picked.has(l.id)}
              onChange={() => toggle(l.id)}
              aria-label={`选择 ${l.requestNo} ${l.name}`}
              data-testid={`open-line-${l.id}`}
            />
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-baseline gap-x-2 text-[13.5px]">
                <PriorityDot priority={l.priority} className="self-center" />
                <span className="font-bold">{l.name}</span>
                {l.materialId ? <span className="text-[12px] text-ink-3">物料：{l.materialName}</span> : <Badge tone="yuzu">新产品</Badge>}
                <span className="num font-semibold">
                  {formatQty(l.qtyMilli)} {l.unit}
                </span>
                {l.issuedQtyMilli > 0 && (
                  <span className="num text-[12px] font-semibold text-pine" data-testid={`open-line-issued-${l.id}`}>
                    已从库存领 {formatQty(l.issuedQtyMilli)}，还要买 {formatQty(l.qtyMilli - l.issuedQtyMilli - (l.heldQtyMilli ?? 0))} {l.unit}
                  </span>
                )}
                {l.heldQtyMilli > 0 && (
                  <span className="num text-[12px] font-semibold text-pine" data-testid={`open-line-held-${l.id}`}>
                    总仓已留 {formatQty(l.heldQtyMilli)}
                    {l.issuedQtyMilli === 0 && `，还要买 ${formatQty(l.qtyMilli - l.heldQtyMilli)} ${l.unit}`}
                  </span>
                )}
                {l.needBy && <span className="text-[12px] text-ink-3">期望 {l.needBy} 到货</span>}
                {l.refPriceCents !== null && (
                  <span className="text-[12px] text-ink-3">
                    参考单价 <Money cents={l.refPriceCents} />
                  </span>
                )}
              </p>
              <p className="text-[12px] text-ink-3">
                <span className="num">{l.requestNo}</span> · {l.department.name} · {l.applicant || l.requesterName} · {l.purpose}
                {l.details && ` · ${l.details}`}
                {l.channel && ` · ${channelLabel(l.channel)}`}
                {l.supplier && ` · ${l.supplier.name}`}
              </p>
              {l.link && <ExternalLinkText href={l.link} />}
              <ImageThumbs images={l.images} size={40} />
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ExternalLinkText({ href }: { href: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 text-[12.5px] font-semibold text-lake hover:underline">
      <ExternalLink className="size-3.5 shrink-0" />
      <span className="truncate">{href}</span>
    </a>
  );
}

function ProgressText({ p, canSeePo, done, lineNo }: { p: RequestLineProgress; canSeePo: boolean; done: boolean; lineNo: number }) {
  const s = PROGRESS[p.state];
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-3">
      {/* 发齐了、领料单都签收了（8.2.32 R1）：这一行已完成 */}
      {done ? (
        <span data-testid={`request-line-done-${lineNo}`}>
          <Badge tone="pine">已完成</Badge>
        </span>
      ) : (
        <Badge tone={s.tone}>{s.label}</Badge>
      )}
      {!p.po && p.sourcing && (
        <>
          {canSeePo ? (
            <Link to={`/purchasing/sourcing/${p.sourcing.id}`} className="num font-semibold text-lake hover:underline">
              {p.sourcing.docNo}
            </Link>
          ) : (
            <span className="num font-semibold">{p.sourcing.docNo}</span>
          )}
          <span>定标后转采购单</span>
        </>
      )}
      {p.po && (
        <>
          {canSeePo ? (
            <Link to={`/purchasing?po=${p.po.id}`} className="num font-semibold text-lake hover:underline">
              {p.po.docNo}
            </Link>
          ) : (
            <span className="num font-semibold">{p.po.docNo}</span>
          )}
          <span>{p.po.supplierName}</span>
          <span className="num">
            下单 {formatQty(p.orderedMilli)} · 到货 {formatQty(p.receivedMilli)}
            {p.returnedMilli > 0 && ` · 退货 ${formatQty(p.returnedMilli)}`} {p.inventoryUnit}
          </span>
          {p.mergedLines > 1 && <span>（与另外 {p.mergedLines - 1} 行需求合并下单，数量是整行的）</span>}
        </>
      )}
    </span>
  );
}

/** 到货与补发（8.2.32 R1）：到货、已补发、待补发；有待补发时库管「去补发」 */
function ReissueInfo({ r }: { r: ReissueLine }) {
  if (r.arrivedMilli <= 0 && r.reissuedMilli <= 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-ink-2" data-testid={`request-reissue-info-${r.lineNo}`}>
      <span className="num">
        到货 {formatQty(r.arrivedMilli)} · 已补发 {formatQty(r.reissuedMilli)}
        {r.pendingMilli > 0 && (
          <>
            {' '}
            · <b className="text-ember">待补发 {formatQty(r.pendingMilli)}</b>
          </>
        )}{' '}
        {r.unit}
      </span>
      {r.unsignedCount > 0 && <span className="text-ink-3">（{r.unsignedCount} 张领料单等部门签收）</span>}
      <span className="ml-auto">
        <ReissueButton line={r} testId="request-reissue-btn" />
      </span>
    </div>
  );
}

function LineCard({ l, canSeePo, canRequeue, request }: { l: RequestLine; canSeePo: boolean; canRequeue: boolean; request: PurchaseRequest }) {
  return (
    <li className="space-y-1 px-3 py-2.5 text-[13.5px]" data-testid={`request-line-${l.lineNo}`}>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold">{l.name}</span>
        {l.materialId ? <span className="text-[12px] text-ink-3">物料：{l.materialName}</span> : <Badge tone="yuzu">新产品</Badge>}
        <span className="num ml-auto font-bold">
          {formatQty(l.qtyMilli)} {l.unit}
        </span>
      </p>
      <p className="text-[12px] text-ink-3">
        {l.purpose}
        {l.refPriceCents !== null && (
          <>
            {' '}
            · 参考单价 <Money cents={l.refPriceCents} />
          </>
        )}
        {l.details && ` · ${l.details}`}
        {l.note && ` · 备注：${l.note}`}
        {l.applicant && ` · 申请人：${l.applicant}`}
        {l.channel && ` · ${channelLabel(l.channel)}`}
        {l.supplier && ` · ${request.source === 'mall' ? '意向供应商（部门选的，仅供参考，以采购确认为准）' : '供应商'}：${l.supplier.name}`}
      </p>
      {/* 申请人写的供应商信息（2026-12-09 需求 5）：原样显示，后面的环节不用再问 */}
      {l.supplierInfo && (
        <p className="text-[12px] text-ink-2" data-testid={`request-line-supplier-info-${l.lineNo}`}>
          申请人写的供应商：{l.supplierInfo}
        </p>
      )}
      {l.mall && <MallLineInfo m={l.mall} />}
      {l.link && <ExternalLinkText href={l.link} />}
      <ImageThumbs images={l.images} />
      <LineHoldText line={l} approved={request.status === 'approved'} canRequeue={canRequeue} />
      <LineStockInfo l={l} request={request} />
      <SubstituteAnswer l={l} request={request} />
      {/* 货都留好、还没下过单的，上面那一行已经说清楚了 */}
      {!(l.progress.state === 'none' && (l.hold?.heldMilli ?? 0) > 0) && <ProgressText p={l.progress} canSeePo={canSeePo} done={!!l.reissue?.completed} lineNo={l.lineNo} />}
      {l.reissue && <ReissueInfo r={l.reissue} />}
    </li>
  );
}

function RequestSheet({ id, onClose }: { id: number | null; onClose: () => void }) {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const invalidate = useInvalidateRequests();
  const request = useRequest(id);
  const canReissue = useCanReissue();
  const [reasonFor, setReasonFor] = useState<'return' | 'reject' | 'cancel' | 'dept-return' | null>(null);
  const [checking, setChecking] = useState(false);
  // 退回商城的单（8.2.6）：逐项标的「本次必补」
  const [fixItems, setFixItems] = useState<MallFixItemInput[]>([]);
  const { run, busy, error } = useRun();
  const r = request.data;
  const review = can('request.review');
  const mine = !!r && (r.requester.id === session.staff.id || session.staff.role === 'owner');
  const open = r?.status === 'submitted' || r?.status === 'returned';
  // 核库（8.1.10）：核库没完不能通过、退回；已经有行领用的不能修改、退回
  const stockOpen = !!r && r.status === 'submitted' && stockCheckOpen(r.stockCheck);
  const anyIssued = !!r && r.lines.some((l) => !!l.stock?.issueDoc && !l.stock.issueDoc.voided);

  const act = async (action: 'approve' | 'return' | 'reject' | 'cancel' | 'dept-confirm' | 'dept-return', reason?: string) => {
    if (!r) return;
    await run(async () => {
      const body = action === 'return' && r.source === 'mall' ? { reason, fixItems } : reason ? { reason } : {};
      await api.post<PurchaseRequest>(`/api/erp/requests/${r.id}/${action}`, body);
      if (action === 'return') setFixItems([]);
      await invalidate();
      setReasonFor(null);
      toast({ tone: 'success', title: { approve: '已通过', return: '已退回', reject: '已定为不采购', cancel: '已撤回', 'dept-confirm': '主管已确认', 'dept-return': '主管已退回' }[action] });
    });
  };

  return (
    <Sheet open={!!id} onClose={onClose} label="需求单" width="w-[min(600px,100vw)]">
      <SheetTitle icon={<ClipboardList className="size-4" />} tone="bg-pine-soft text-pine" title={r?.docNo ?? '需求单'} onClose={onClose}>
        {r && (
          <>
            {r.department.name} · {r.requester.name} · {formatDateTime(r.createdAt)}
          </>
        )}
      </SheetTitle>
      <div className="scroll-thin min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4" data-testid="request-sheet">
        {/* 去补发没收到结果的（8.2.32 R1）：在这里查回、原样重提或确认作废 */}
        <ErpPendingPanel types={canReissue ? ['request_dispatch', 'request_hold'] : ['request_hold']} className="space-y-2" />
        {!r ? (
          request.error ? (
            <Notice tone="error" title={errorMessage(request.error)} />
          ) : (
            <Skeleton className="h-64" />
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span data-testid="request-sheet-status">
                <Badge tone={statusTone(r)}>{requestStatusLabel(r)}</Badge>
              </span>
              <PoNumbers r={r} canSeePo={can('purchase.manage') || can('inventory.read')} />
              <PriorityTag priority={r.priority} />
              {r.needBy && <span className="text-[12.5px] text-ink-3">期望 {r.needBy} 到货</span>}
              {r.source === 'import' && <Badge tone="neutral">集采导入</Badge>}
              {r.source === 'sheet' && <Badge tone="neutral">表格导入</Badge>}
              {r.source === 'mall' && (
                <Badge tone="lake" data-testid="request-source-mall">
                  商城 {r.externalNo}
                </Badge>
              )}
              {r.status === 'approved' && (
                <span className="ml-auto flex items-center gap-1 text-[12.5px] text-ink-2">
                  <PackageCheck className="size-4" />
                  已下单 {r.orderedLines}/{r.lineCount} 行 · 到货 {r.receivedLines} 行
                </span>
              )}
            </div>
            {/* 这张需求走到哪了（8.0.17）：审核、询价、下单、到货、付款 */}
            <PurchaseFlowPanel
              kind="request"
              id={r.id}
              version={`${r.status}|${r.deptConfirm.state}|${r.submittedAt}|${r.orderedLines}|${r.receivedLines}|${r.lines.map((l) => `${l.progress.state}${l.progress.po?.status ?? ''}`).join(',')}`}
            />
            {/* 一键申购带的收货地点、费用归属；商城的在商城那一块里 */}
            {!r.mall && (r.deliveryAddress || r.budgetProject) && (
              <p className="text-[12.5px] text-ink-2" data-testid="request-delivery">
                {[r.deliveryAddress && `送到${r.deliveryAddress}`, r.budgetProject && `费用归属：${r.budgetProject}`].filter(Boolean).join(' · ')}
              </p>
            )}
            {/* 走哪条路（docs/DEPT_ASSETS.md 第 7 节） */}
            {r.reviewRoute === 'auto' && (
              <p className="text-[12.5px] text-ink-2" data-testid="request-route-auto">
                {r.routeNote}
              </p>
            )}
            {r.reviewRoute === 'gmo' && (
              <Notice
                tone={r.status === 'submitted' ? 'warning' : 'info'}
                title={r.status === 'submitted' ? `等${r.overApproval?.stepLabels[r.overApproval.currentLevel - 1] ?? '总经办'}在「审批」里批` : '超量申购'}
                data-testid="request-route-over"
              >
                {r.routeNote}。{r.overReason && `原因：${r.overReason}`}
              </Notice>
            )}
            {/* 部门主管确认（8.0.17，LC1） */}
            {r.deptConfirm.state === 'pending' && r.status === 'submitted' && (
              <Notice tone="warning" title={`等部门主管${r.deptConfirm.head ? `（${r.deptConfirm.head.name}）` : ''}确认`} data-testid="request-dept-pending">
                {r.canDeptConfirm ? '你是这张单的部门主管：确认以后采购才能审核通过；不同意请退回并写原因。' : '主管确认以后采购才能审核通过；采购现在可以退回或定为不采购。'}
              </Notice>
            )}
            {r.deptConfirm.state === 'confirmed' && (
              <p className="text-[12.5px] text-ink-2" data-testid="request-dept-confirmed">
                部门主管已确认：{r.deptConfirm.confirmedByName}
                {r.deptConfirm.confirmedAt && <span className="num text-ink-3"> · {formatDateTime(r.deptConfirm.confirmedAt)}</span>}
              </p>
            )}
            {/* 核库（8.1.10） */}
            {stockOpen && r.stockCheck === 'pending' && (
              <Notice tone="warning" title="待核库：库管在看总仓有没有货" data-testid="request-stock-pending">
                {r.canStockCheck ? '有货的转领用（开部门领料单），可以提议替代品，没货的转采购；核完以后才进采购审核。' : '核完以后才进采购审核；总仓有的直接领用，不用再买。'}
              </Notice>
            )}
            {stockOpen && r.stockCheck === 'confirming' && (
              <Notice tone="warning" title="库管提议了替代品，等部门确认" data-testid="request-stock-confirming">
                {r.canAnswerSubstitute ? '在下面的行里选「同意替代」或「不用，照原来买」；都答复以后才进采购审核。' : '提单人或部门主管答复以后才进采购审核。'}
              </Notice>
            )}
            {r.status === 'issued' && (
              <Notice tone="success" title="已转领用：每一行都从总仓领用了，不再采购" data-testid="request-stock-issued">
                部门在库存「领料」里签收领料单。
              </Notice>
            )}
            {r.stockCheckedAt && (r.stockCheck === 'done' || r.stockCheck === 'confirming' || r.stockCheck === 'timeout') && (
              <p className="text-[12.5px] text-ink-2" data-testid="request-stock-checked">
                {r.stockCheck === 'timeout' ? '核库超时，没核的行转采购' : `核库：${r.stockCheckedByName ?? ''}`}
                <span className="num text-ink-3"> · {formatDateTime(r.stockCheckedAt)}</span>
              </p>
            )}
            {r.reason && (r.status === 'returned' || r.status === 'rejected' || r.status === 'cancelled') && (
              <Notice tone={r.status === 'returned' ? 'warning' : 'info'} title={`${REQUEST_STATUS_LABELS[r.status]}：${r.reason}`} />
            )}
            {r.lockedToday && (
              <Notice tone="warning" title={`截单以后提交的需求单，${r.approvableOn} 起可以通过`} data-testid="request-cutoff-notice">
                今天可以先退回或定为不采购；急需的请找采购走急采。
              </Notice>
            )}
            {r.mall && <MallInfo m={r.mall} />}
            <PettySourceCard source={r?.pettySource} />
            {r.note && <p className="text-[13px] text-ink-2">备注：{r.note}</p>}
            <ul className="divide-y divide-line rounded-lg border border-line">
              {r.lines.map((l) => (
                <LineCard key={l.id} l={l} request={r} canRequeue={can('request.create')} canSeePo={can('purchase.manage') || can('inventory.read')} />
              ))}
            </ul>
            {/* 已通过以后不要了（docs/DEPT_ITEMS.md 第 4 节） */}
            {(r.status === 'approved' || r.stoppedLines > 0) && (
              <RequestStopsPanel requestId={r.id} version={`${r.status}|${r.lines.map((l) => `${l.progress.state}${l.progress.receivedMilli}`).join(',')}`} />
            )}
            <ol className="space-y-1 text-[12.5px] text-ink-3">
              {r.approvals.map((a) => (
                <li key={a.id}>
                  {formatDateTime(a.createdAt)} · {a.actorName} · {ACTION_LABELS[a.action] ?? a.action}
                  {a.reason && `：${a.reason}`}
                </li>
              ))}
            </ol>
            {error && <Notice tone="error" title={error} />}
          </>
        )}
      </div>
      {r && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">
          {open && mine && (
            <>
              <Button variant="ghost" disabled={busy} onClick={() => setReasonFor('cancel')}>
                撤回
              </Button>
              {/* 采购商城来的单不在这里改（会丢 SKU 与价格版本），撤回后在商城重新提 */}
              {!anyIssued && r.source !== 'mall' && (
                <Link to={`/erp/requests/${r.id}/edit`}>
                  <Button variant="secondary" icon={<Pencil className="size-4" />} disabled={busy}>
                    修改
                  </Button>
                </Link>
              )}
            </>
          )}
          {/* 转采购单（8.3.8）：已通过、还有待转的行；转完了（都在有效的采购单里）就没有这个按钮 */}
          {r.status === 'approved' && review && can('purchase.manage') && r.openLineIds.length > 0 && (
            <Link to={toPoPath(r.openLineIds)} data-testid="request-to-po">
              <Button variant="primary" icon={<ShoppingCart className="size-4" />}>
                转采购单{r.openLineIds.length < r.lineCount ? `（${r.openLineIds.length} 行）` : ''}
              </Button>
            </Link>
          )}
          {r.canStockCheck && (
            <Button variant="primary" icon={<PackageSearch className="size-4" />} disabled={busy} onClick={() => setChecking(true)} data-testid="request-stock-check">
              核库
            </Button>
          )}
          {r.canDeptConfirm && (
            <>
              <Button variant="secondary" disabled={busy} onClick={() => setReasonFor('dept-return')} data-testid="request-dept-return">
                主管退回
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void act('dept-confirm')} data-testid="request-dept-confirm">
                主管确认
              </Button>
            </>
          )}
          {open && review && (
            <Button variant="secondary" disabled={busy} onClick={() => setReasonFor('reject')} data-testid="request-reject">
              不采购
            </Button>
          )}
          {r.status === 'submitted' && review && (
            <>
              {!stockOpen && !anyIssued && (
                <Button variant="secondary" disabled={busy} onClick={() => setReasonFor('return')} data-testid="request-return">
                  退回
                </Button>
              )}
              <Button
                variant={r.canDeptConfirm || r.canStockCheck ? 'secondary' : 'primary'}
                loading={busy}
                disabled={r.lockedToday || r.deptConfirm.state === 'pending' || stockOpen}
                title={r.deptConfirm.state === 'pending' ? '要部门主管先确认' : stockOpen ? '核库完了才能通过' : r.lockedToday ? `${r.approvableOn} 起可以通过` : undefined}
                onClick={() => void act('approve')}
                data-testid="request-approve"
              >
                通过
              </Button>
            </>
          )}
        </div>
      )}
      {checking && r && <StockCheckDialog request={r} onClose={() => setChecking(false)} />}
      <ReasonDialog
        open={reasonFor !== null}
        title={reasonFor === 'return' ? '退回需求单' : reasonFor === 'dept-return' ? '主管退回需求单' : reasonFor === 'reject' ? '定为不采购' : '撤回需求单'}
        description={reasonFor === 'return' || reasonFor === 'dept-return' ? '提单人改了再提交。' : reasonFor === 'reject' ? '这张需求单结束，不再转采购单。' : undefined}
        confirmLabel={reasonFor === 'return' || reasonFor === 'dept-return' ? '退回' : reasonFor === 'reject' ? '不采购' : '撤回'}
        busy={busy}
        extra={reasonFor === 'return' && r?.source === 'mall' ? <FixItemsPicker request={r} items={fixItems} onChange={setFixItems} /> : undefined}
        blocked={reasonFor === 'return' && r?.source === 'mall' ? fixItemsProblem(fixItems) : null}
        onClose={() => setReasonFor(null)}
        onConfirm={(reason) => reasonFor && void act(reasonFor, reason)}
      />
    </Sheet>
  );
}

/** 这张需求单转成的采购单（8.3.8）：各行的采购单号去重写在状态旁边（每行的下单、到货照旧写在行上） */
function PoNumbers({ r, canSeePo }: { r: PurchaseRequest; canSeePo: boolean }) {
  const pos = [...new Map(r.lines.flatMap((l) => (l.progress.po ? [[l.progress.po.id, l.progress.po] as const] : []))).values()];
  if (!pos.length) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-ink-2" data-testid="request-po-numbers">
      采购单
      {pos.map((po) =>
        canSeePo ? (
          <Link key={po.id} to={`/purchasing?po=${po.id}`} className="num font-semibold text-lake hover:underline">
            {po.docNo}
          </Link>
        ) : (
          <span key={po.id} className="num font-semibold">
            {po.docNo}
          </span>
        ),
      )}
    </span>
  );
}

/** 采购商城提来的单（8.1.31，docs/MALL_V8131.md）：经办人、门店、费用主体、预算项目、收货地点、拟定支付方式 */
function MallInfo({ m }: { m: RequestMallInfo }) {
  const items = [
    m.contactName && `经办人：${m.contactName}`,
    m.store && `适用门店：${m.store.name}`,
    m.entity && `费用主体：${m.entity.name}`,
    m.budgetProject && `预算项目：${m.budgetProject}`,
    m.deliveryAddress && `收货地点：${m.deliveryAddress}`,
    m.paymentIntent && `拟定支付：${PAYMENT_INTENT_LABELS[m.paymentIntent]}`,
  ].filter(Boolean);
  if (!items.length) return null;
  return (
    <p className="text-[12.5px] text-ink-2" data-testid="request-mall-info">
      {items.join(' · ')}
    </p>
  );
}

/** 商城带来的行信息：SKU 与价格版本、品牌型号、预期分类、采购理由、运费、税率 */
function MallLineInfo({ m }: { m: RequestLineMallInfo }) {
  const parts = [
    m.skuCode && `SKU ${m.skuCode}${m.priceVersion ? `（${m.priceVersion}）` : ''}`,
    m.brandModel && `品牌型号：${m.brandModel}`,
    m.expectedCategory && `预期分类：${m.expectedCategory}`,
    m.taxRateBp !== null && `税率 ${m.taxRateBp / 100}%`,
    m.freightCents !== null && `运费 ${formatYuan(m.freightCents)}`,
    m.reasonText && `采购理由：${m.reasonText}`,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <p className="text-[12px] text-ink-3">{parts.join(' · ')}</p>;
}
