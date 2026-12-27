// 一键申购（店主 2026-12-25，docs/DEPT_ASSETS.md 第 7.2 节）：勾几样、数量已经算好、点提交。
// 数量默认补到够用两周（设了最低数量的补到设好的数），按整箱凑；地点、费用归属、期望日期带上一次的；能照上次再来一单。
// 新东西走商城和自主申请。提交走原来的 POST /api/erp/requests，与「结果待确认」同一套。

import { useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { Minus, Plus, RotateCcw, Search, SendHorizontal } from 'lucide-react';
import { requestUnitOf, runningLow, suggestedQtyMilli, type DeptRequestItem, type DeptRequestOptions } from '@shared/dept-request';
import { shiftDate } from '@shared/labels';
import { pinyinInitials } from '@shared/pinyin-initials';
import { formatQty, parseQty } from '@shared/quantity';
import type { PurchaseRequest } from '@shared/requests';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { cn, formatDate, uuid } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, IconButton, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { useInvalidateDeptItems } from '../dept-items/queries';
import { ErpPage } from '../erp/ErpHome';
import { CategoryCascader } from '../inventory/CategoryCascader';
import { categoryTree, inCategory, type CategoryPick } from '../inventory/materialCategories';
import { MinimumDialog } from './MinimumDialog';
import { RouteNotice, useRoutePreview } from './RouteNotice';

type View = 'low' | 'used' | 'all' | 'picked';
/** 一次最多列这么多，再多的靠搜 */
const SHOW = 60;
const MAX_LINES = 50;

export function DeptRequestPage() {
  const [params, setParams] = useSearchParams();
  const wanted = Number(params.get('dept')) || null;
  const q = useQuery({
    queryKey: ['inv', 'dept-request', wanted],
    queryFn: () => api.get<DeptRequestOptions>(`/api/erp/dept-request/options${wanted ? `?dept=${wanted}` : ''}`),
  });
  const navigate = useNavigate();
  const departments = q.data?.departments ?? [];
  return (
    <ErpPage
      title={q.data ? `${q.data.department.name}申购` : '申购'}
      description="勾上要的东西，数量已经算好，改一改就能提交。"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {departments.length > 1 && (
            <Select
              fullWidth={false}
              aria-label="替哪个部门申购"
              value={q.data!.department.id}
              onChange={(e) => setParams({ dept: e.target.value }, { replace: true })}
              data-testid="dept-request-dept"
            >
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
          <Link to="/erp/shop" className="tap relative text-[13px] font-semibold text-pine hover:underline" data-testid="dept-request-shop">
            要没买过的新东西
          </Link>
        </div>
      }
    >
      <div className="space-y-4">
        <ErpPendingPanel types={['purchase_request', 'dept_minimum']} className="space-y-2" onFound={(op, ref) => op.type === 'purchase_request' && navigate(`/erp/requests?request=${ref.refId}`)} />
        {q.data ? (
          <RequestForm key={q.data.department.id} o={q.data} first={Number(params.get('item')) || null} />
        ) : q.error ? (
          <LoadFailed title={errorMessage(q.error)} onRetry={() => void q.refetch()} retrying={q.isFetching} />
        ) : (
          <Skeleton className="h-96 w-full" />
        )}
      </div>
    </ErpPage>
  );
}

const qtyText = (milli: number) => formatQty(milli).replaceAll(',', '');
const defaultQty = (i: DeptRequestItem) => qtyText(suggestedQtyMilli(i) || 1000);

function RequestForm({ o, first }: { o: DeptRequestOptions; first: number | null }) {
  const session = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const invalidate = useInvalidateDeptItems();
  const pending = useErpPending(['purchase_request']);
  const byId = useMemo(() => new Map(o.items.map((i) => [i.materialId, i])), [o.items]);
  // 勾了哪几样、各要多少、什么单位（照上次再来一单时沿用上次的单位）
  const [picked, setPicked] = useState<ReadonlyMap<number, { qty: string; unit: string }>>(() => {
    const i = first === null ? undefined : byId.get(first);
    return new Map(i ? [[i.materialId, { qty: defaultQty(i), unit: requestUnitOf(i) }]] : []);
  });
  const low = useMemo(() => o.items.filter(runningLow), [o.items]);
  const used = useMemo(() => o.items.filter((i) => i.dailyMilli || i.onHandMilli > 0 || i.minimum), [o.items]);
  const [view, setView] = useState<View>(picked.size ? 'picked' : low.length ? 'low' : used.length ? 'used' : 'all');
  const [search, setSearch] = useState('');
  const [cat, setCat] = useState<CategoryPick>('');
  const tree = useMemo(() => categoryTree(o.items), [o.items]);
  const [purpose, setPurpose] = useState(o.defaults.purpose);
  const [needBy, setNeedBy] = useState(o.defaults.needByDays === null ? '' : shiftDate(session.calendarToday, o.defaults.needByDays));
  const [address, setAddress] = useState(o.defaults.deliveryAddress);
  const [budget, setBudget] = useState(o.defaults.budgetProject);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLDivElement>(null);
  const [minimumOf, setMinimumOf] = useState<number | null>(null);

  const set = (materialId: number, v: { qty: string; unit: string } | null) =>
    setPicked((cur) => {
      const next = new Map(cur);
      if (v) next.set(materialId, v);
      else next.delete(materialId);
      return next;
    });
  const pick = (i: DeptRequestItem) => set(i.materialId, { qty: defaultQty(i), unit: requestUnitOf(i) });

  const words = search.trim().toLowerCase();
  const source = words ? o.items : view === 'low' ? low : view === 'used' ? used : view === 'picked' ? o.items.filter((i) => picked.has(i.materialId)) : o.items;
  const found = source.filter(
    (i) =>
      inCategory(i.category, cat) && (!words || [i.name, i.code, i.specification, i.category, ...i.formerCodes].some((t) => t.toLowerCase().includes(words)) || pinyinInitials(i.name).includes(words)),
  );

  const lines = [...picked].flatMap(([materialId, v]) => {
    const i = byId.get(materialId);
    return i ? [{ i, unit: v.unit, qtyMilli: parseQty(v.qty, v.unit === i.inventoryUnit ? i.decimals : 3) }] : [];
  });
  const bad = lines.find((l) => !l.qtyMilli);
  const routeLines = lines.flatMap((l) => (l.qtyMilli ? [{ materialId: l.i.materialId, qtyMilli: l.qtyMilli, unit: l.unit, name: l.i.name.slice(0, 40) }] : []));
  const route = useRoutePreview(routeLines, o.departments.length ? o.department.id : null);
  const over = route?.route === 'gmo';
  const blocked = pending.length
    ? '上一张还没确认结果，先在页面顶部处理'
    : !lines.length
      ? '先勾要的东西'
      : lines.length > MAX_LINES
        ? `一张最多 ${MAX_LINES} 样，分两次提`
        : bad
          ? `「${bad.i.name}」的数量没填对`
          : !purpose
            ? '请选用途'
            : over && reason.trim().length < 2
              ? '请写为什么要这么多'
              : null;

  const again = (r: DeptRequestOptions['recent'][number]) => {
    setPicked(new Map(r.lines.filter((l) => byId.has(Number(l.materialId))).map((l) => [Number(l.materialId), { qty: qtyText(Number(l.qtyMilli)), unit: l.unit }])));
    setSearch('');
    setView('picked');
  };

  const submit = async () => {
    if (blocked) return;
    setBusy(true);
    setError(null);
    const key = uuid();
    try {
      const { request } = await sendErpOp<{ request: PurchaseRequest }>({
        key,
        type: 'purchase_request',
        url: '/api/erp/requests',
        body: {
          clientKey: key,
          departmentId: o.departments.length ? o.department.id : null,
          needBy: needBy || null,
          note: note.trim(),
          deliveryAddress: address.trim(),
          budgetProject: budget.trim(),
          ...(over ? { overReason: reason.trim() } : {}),
          lines: lines.map((l) => ({ materialId: l.i.materialId, name: l.i.name.slice(0, 40), purpose, qtyMilli: l.qtyMilli, unit: l.unit })),
        },
        summary: `${o.department.name} · ${lines[0]!.i.name}${lines.length > 1 ? ` 等 ${lines.length} 样` : ''}`,
        staffName: session.staff.displayName,
      });
      toast({
        tone: 'success',
        title: request.reviewRoute === 'auto' ? '已提交，不用审批，等仓库发货' : request.reviewRoute === 'gmo' ? '已提交，等总经办批' : '已提交，等采购审核',
        body: request.docNo,
      });
      await invalidate();
      navigate(`/erp/requests?request=${request.id}`);
    } catch (e) {
      // 没收到结果的留在页面顶部「结果待确认」，填的内容还在
      if (!(e instanceof UncertainError)) setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
      <Card className="min-w-0 space-y-3 p-4">
        {o.recent.length > 0 && (
          <div className="flex flex-wrap items-center gap-2" data-testid="dept-request-recent">
            <span className="text-[13px] text-ink-3">照上次再来一单</span>
            {o.recent.slice(0, 3).map((r) => (
              <Button key={r.requestId} size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" />} onClick={() => again(r)} data-testid={`dept-request-again-${r.requestId}`}>
                {formatDate(r.submittedAt).slice(5)} {r.lines[0]!.name.slice(0, 8)}
                {r.lines.length > 1 && ` 等 ${r.lines.length} 样`}
              </Button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-0 flex-1 basis-56">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" aria-hidden />
            <Input className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜名称或编码" aria-label="搜名称或编码" data-testid="dept-request-search" />
          </div>
          {/* 按分类找的是全部东西，不只是快用完的、常用的 */}
          <CategoryCascader
            tree={tree}
            total={o.items.length}
            value={cat}
            onChange={(c) => {
              setCat(c);
              setView('all');
            }}
            className="w-48 max-sm:w-full"
            testId="dept-request-category"
          />
        </div>
        {!words && (
          <Segmented
            ariaLabel="看哪些"
            value={view}
            onChange={(v) => {
              setView(v);
              setCat('');
            }}
            options={[
              { value: 'low', label: `快用完 ${low.length}` },
              { value: 'used', label: '常用' },
              { value: 'all', label: '全部' },
              { value: 'picked', label: `已选 ${picked.size}` },
            ]}
          />
        )}
        {found.length === 0 ? (
          <EmptyState title={words ? '没有搜到' : view === 'low' ? '没有快用完的' : view === 'picked' ? '还没有勾东西' : '还没有东西'} />
        ) : (
          <ul className="divide-y divide-line" data-testid="dept-request-items">
            {found.slice(0, SHOW).map((i) => (
              <ItemRow key={i.materialId} i={i} value={picked.get(i.materialId) ?? null} onPick={() => pick(i)} onChange={(v) => set(i.materialId, v)} onMinimum={() => setMinimumOf(i.materialId)} />
            ))}
          </ul>
        )}
        {found.length > SHOW && <p className="text-[12.5px] text-ink-3">还有 {found.length - SHOW} 样没列出来，搜名称或编码，或选个分类找。</p>}
        {/* 窄屏上表单在列表下面：贴底给一个直接过去的按钮 */}
        {picked.size > 0 && (
          <div className="sticky bottom-0 -mx-4 -mb-4 border-t border-line bg-card px-4 py-3 lg:hidden">
            <Button variant="primary" className="w-full" onClick={() => form.current?.scrollIntoView({ block: 'start' })} data-testid="dept-request-next">
              已选 {picked.size} 样，去提交
            </Button>
          </div>
        )}
      </Card>

      <div ref={form} className="scroll-mt-4 lg:sticky lg:top-4">
        <Card className="space-y-4 p-4">
          <Field label="用途" htmlFor="dr-purpose">
            <Select id="dr-purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)} data-testid="dr-purpose">
              {o.purposes.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </Select>
          </Field>
          <Field label="送到哪里" htmlFor="dr-address">
            <Input id="dr-address" value={address} maxLength={120} onChange={(e) => setAddress(e.target.value)} placeholder="例如：三楼布草间" data-testid="dr-address" />
          </Field>
          <Field label="哪天要" htmlFor="dr-need-by">
            <Input id="dr-need-by" type="date" value={needBy} min={session.calendarToday} onChange={(e) => setNeedBy(e.target.value)} data-testid="dr-need-by" />
          </Field>
          <Field label="费用归属" htmlFor="dr-budget">
            <Input id="dr-budget" value={budget} maxLength={80} onChange={(e) => setBudget(e.target.value)} placeholder="不填就算本部门日常" data-testid="dr-budget" />
          </Field>
          <Field label="说明" htmlFor="dr-note">
            <Input id="dr-note" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} data-testid="dr-note" />
          </Field>
          <RouteNotice preview={route} reason={reason} onReason={setReason} disabled={busy} />
          {error && <Notice tone="error" title={error} />}
          <div className="space-y-1.5">
            <Button
              variant="primary"
              className="w-full"
              icon={<SendHorizontal className="size-4" />}
              loading={busy}
              disabled={!!blocked}
              onClick={() => void submit()}
              data-testid="dept-request-submit"
            >
              提交申购{lines.length > 0 && `（${lines.length} 样）`}
            </Button>
            {blocked && <p className="text-center text-[12.5px] text-ink-3">{blocked}</p>}
          </div>
        </Card>
      </div>
      {minimumOf !== null && <MinimumDialog departmentId={o.department.id} materialId={minimumOf} onClose={() => setMinimumOf(null)} />}
    </div>
  );
}

function ItemRow({
  i,
  value,
  onPick,
  onChange,
  onMinimum,
}: {
  i: DeptRequestItem;
  value: { qty: string; unit: string } | null;
  onPick: () => void;
  onChange: (v: { qty: string; unit: string } | null) => void;
  onMinimum: () => void;
}) {
  const n = value ? parseQty(value.qty, value.unit === i.inventoryUnit ? i.decimals : 3) : null;
  const step = (d: number) => value && onChange({ ...value, qty: qtyText(Math.max(1000, (n ?? 0) + d * 1000)) });
  const id = `dr-pick-${i.materialId}`;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5" data-testid={`dr-item-${i.materialId}`}>
      <label htmlFor={id} className="relative flex min-h-11 min-w-0 flex-1 basis-56 cursor-pointer items-center gap-3">
        <input id={id} type="checkbox" className="size-5 shrink-0 accent-pine" checked={!!value} onChange={() => (value ? onChange(null) : onPick())} />
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-x-2 text-[14px] font-semibold">
            {i.name}
            {i.specification && <span className="text-[12.5px] font-normal text-ink-3">{i.specification}</span>}
            {runningLow(i) && <Badge tone="yuzu">快用完</Badge>}
          </span>
          <span className="block text-[12.5px] text-ink-3">
            现有 {formatQty(i.onHandMilli)} {i.inventoryUnit}
            {i.onTheWayMilli > 0 && (
              <span className="font-semibold text-lake">
                {' '}
                · 在路上 {formatQty(i.onTheWayMilli)} {i.inventoryUnit}
              </span>
            )}
            {i.coverDays !== null && ` · 够用 ${i.coverDays} 天`}
            {i.centralMilli > 0 ? ' · 总仓有货' : ' · 总仓没货，要买'}
          </span>
        </span>
      </label>
      <button type="button" onClick={onMinimum} className="tap relative min-h-9 text-[12.5px] font-semibold text-lake hover:underline" data-testid={`dr-minimum-${i.materialId}`}>
        {i.minimum ? `低于 ${formatQty(i.minimum.lowMilli)} 补` : '设最低数量'}
      </button>
      {value && (
        <div className="ml-auto flex items-center gap-1.5">
          <IconButton label={`${i.name}减一`} disabled={(n ?? 0) <= 1000} onClick={() => step(-1)}>
            <Minus className="size-4" />
          </IconButton>
          <Input
            fullWidth={false}
            inputMode="decimal"
            className={cn('num w-20 text-center')}
            invalid={!n}
            value={value.qty}
            onChange={(e) => onChange({ ...value, qty: e.target.value })}
            aria-label={`${i.name}要多少`}
            data-testid={`dr-qty-${i.materialId}`}
          />
          <IconButton label={`${i.name}加一`} onClick={() => step(1)}>
            <Plus className="size-4" />
          </IconButton>
          <span className="min-w-6 text-[13px]">{value.unit}</span>
        </div>
      )}
    </li>
  );
}
