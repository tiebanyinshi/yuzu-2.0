import { type FormScope, CENTRAL_SCOPE, URGENT_SCOPE, DIRECT_SCOPE, DEPT_DOC_TYPES, useScopeData } from './docFormScope';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { CENTRAL_WAREHOUSE_ID, COUNT_REASON_LABELS, INV_DOC_META, type InvDoc, type InvDocType, type Material } from '@shared/inventory';
import { useCan, useReasons, useSession } from '../../lib/session';
import { useDepartments, useInvDoc, useInvalidateInventory, useShelfStock, useWarehouses } from './queries';
import { useDeptDoc, useInvalidateDept } from '../dept-stock/queries';
import { type LineDraft, type FormState, formPoIds, blankLine, blankForm, readDraft, writeDraft, formFromDoc } from './docDraft';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PageHeader } from '../../components/AppShell';
import { Button, Field, Input, Notice, Select, Skeleton, Spinner } from '../../components/ui';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useToast } from '../../components/Toast';
import { DOC_VISUAL, SimRule, StatusChip } from './parts';
import { RECEIPT_BATCH_MAX_POS, receiptDiffKey, receiptDiffs, SHELF_MAX, type ReceiptDiff } from '@shared/inbound';
import { InboundPicker, readPendingQuery, useScanCapture, type InboundPickerHandle } from './InboundPicker';
import { MaterialPicker, qtyEntryFromMilli, type QtyEntry } from './inputs';
import { centsToInput } from '@shared/money';
import { usePoList, usePos } from '../purchasing/queries';
import { poLineDue, type PoLine, type PurchaseOrder } from '@shared/purchasing';
import { seesReceiptPrices } from '@shared/receipt-price';
import { useReceiptPriceHints } from './receipt-price-queries';
import { receiptMeasureInfo, type Row, resolveDocRows } from './docLineValue';
import { consumptionNoteMissing } from '@shared/supply';
import { parseQty } from '@shared/quantity';
import { cn, uuid } from '../../lib/utils';
import { ArrowLeft, CircleAlert, CircleCheck, CloudOff, Eraser, RotateCw, Search } from 'lucide-react';
import { INTRO, DIRECT_INTRO, URGENT_INTRO, DEPT_INTRO, OUTBOUND, NOTE_SPAN } from './docFormLabels';
import { LedgerActions } from './LedgerActions';
import { ImagePicker } from '../../components/Images';
import { SupplierSelect } from '../../components/ItemPicker';
import { ReceiptPoCheck, ReceiptPoPicker } from './ReceiptPos';
import { RowOptions, ValueOptions, TextField, CheckLine } from './formParts';
import { CoAcceptorSelect } from './CoAcceptorSelect';
import { SourcePicker, UsualChips, CountLocationPicker, CountFillMenu } from './DocFormPickers';
import { StaffPicker } from '../../components/StaffPicker';
import { ReasonChips } from '../../components/ReasonChips';
import { DeliveryNoticesHint } from '../purchasing/SupplierLinks';
import { ReissueReceiptHint } from '../purchasing/PoLineReject';
import { LineHeader, LineRow, BatchShelf } from './DocFormLines';
import { StockFill } from './StockFill';
import { EmptyState } from '../../components/EmptyState';
import { TakeHeldDialog, takenHolds } from '../dept-request/holds';
import { Money } from '../../components/Money';
export { type FormScope, deptScope, deptMaterial } from './docFormScope';

// ───────────────────────── 页面 ─────────────────────────

/** 急采的登记与修改（8.0.1，「采购 → 急采」） */
export function UrgentDocFormPage() {
  return <DocFormPage scope={URGENT_SCOPE} />;
}

/** 库管入库的登记与修改（8.1.9，库存页「库管入库」） */
export function DirectDocFormPage() {
  return <DocFormPage scope={DIRECT_SCOPE} />;
}

export function DocFormPage({ scope = CENTRAL_SCOPE }: { scope?: FormScope }) {
  const params = useParams();
  const editId = params.id ? Number(params.id) : null;
  const type = scope.kind === 'urgent' || scope.kind === 'direct' ? 'receipt' : (params.type as InvDocType | undefined);
  const can = useCan();
  // 急采与总仓用库存单据接口
  const central = scope.kind !== 'dept';
  const invDoc = useInvDoc(central ? editId : null);
  const deptDoc = useDeptDoc(central ? null : editId);
  const doc = central ? invDoc : deptDoc;
  const data = useScopeData(scope);

  if (editId) {
    if (doc.error) return <PageError error={doc.error} />;
    if (!doc.data || !data.materials) return <FormSkeleton />;
    if (doc.data.status !== 'draft' && doc.data.status !== 'returned') return <Navigate to={scope.docLink(editId)} replace />;
    const map = new Map(data.materials.map((m) => [m.id, m]));
    return <DocForm key={editId} scope={scope} type={doc.data.docType} editing={doc.data} initial={formFromDoc(doc.data, map)} />;
  }
  if (!type || !(type in INV_DOC_META)) return <Navigate to={scope.home} replace />;
  if (scope.kind === 'urgent') {
    if (!can('purchase.manage')) return <Navigate to="/purchasing" replace />;
  } else if (scope.kind === 'direct') {
    if (!can('inventory.operate')) return <Navigate to="/inventory" replace />;
  } else if (central) {
    const perm = type === 'supplier_return' ? 'supplierReturn.create' : 'inventory.operate';
    if (!can(perm)) return <Navigate to="/inventory" replace />;
  } else if (!DEPT_DOC_TYPES.includes(type)) {
    return <Navigate to={scope.home} replace />;
  }
  return <NewDoc key={type} type={type} scope={scope} />;
}

function NewDoc({ type, scope }: { type: InvDocType; scope: FormScope }) {
  const session = useSession();
  const [params] = useSearchParams();
  // 从库存卡或原单进入时带上物料 / 原单
  const prefillMaterial = Number(params.get('m')) || null;
  const prefillSource = Number(params.get('src')) || null;
  const prefillPo = type === 'receipt' ? Number(params.get('po')) || null : null;
  // 「再录一张」时换一轮：清空表单、生成新的操作编号
  const [round, setRound] = useState(0);
  const initial = useMemo(() => {
    const draft = round === 0 && !prefillSource && !prefillPo ? readDraft(type, scope) : null;
    if (draft) return { form: { ...draft, purchaseOrderId: draft.purchaseOrderId ?? null }, restored: true };
    return {
      form: { ...blankForm(session.calendarToday), sourceDocId: round === 0 ? prefillSource : null, purchaseOrderId: round === 0 ? prefillPo : null },
      restored: false,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round, type, session.calendarToday, prefillSource, prefillPo]);
  return (
    <DocForm key={round} scope={scope} type={type} initial={initial.form} restored={initial.restored} prefillMaterialId={round === 0 ? prefillMaterial : null} onAgain={() => setRound((r) => r + 1)} />
  );
}

function PageError({ error }: { error: unknown }) {
  return (
    <>
      <PageHeader title="库存单据" dateMode="calendar" />
      <div className="p-7">
        <Notice tone="error" title={errorMessage(error)} />
      </div>
    </>
  );
}

function FormSkeleton() {
  return (
    <>
      <PageHeader title="库存单据" dateMode="calendar" />
      <div className="mx-auto w-full max-w-[1180px] space-y-4 p-7">
        <Skeleton className="h-28" />
        <Skeleton className="h-64" />
      </div>
    </>
  );
}

type Phase =
  | { kind: 'edit' }
  | { kind: 'submitting' }
  | { kind: 'uncertain'; reason: UncertainError['reason']; body: unknown; checking?: boolean; notFound?: boolean }
  | { kind: 'done'; doc: InvDoc; replayed: boolean; docs?: InvDoc[] };

function DocForm({
  scope,
  type,
  initial,
  editing,
  restored,
  onAgain,
  prefillMaterialId,
}: {
  scope: FormScope;
  type: InvDocType;
  initial: FormState;
  editing?: InvDoc;
  restored?: boolean;
  onAgain?: () => void;
  prefillMaterialId?: number | null;
}) {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const navigate = useNavigate();
  const invalidateInv = useInvalidateInventory();
  const invalidateDept = useInvalidateDept();
  const central = scope.kind === 'central';
  // 急采（8.0.1 起由采购登记）：总仓的数据，给哪个部门买的在表头选
  const urgent = scope.kind === 'urgent';
  // 库管入库（8.1.9）：与总仓收货一样（一起验收的采购、收货人），只是不选采购单
  const direct = scope.kind === 'direct';
  const invalidate = () => (scope.kind === 'dept' ? invalidateDept() : invalidateInv());
  const data = useScopeData(scope);
  const departments = useDepartments(false, (central && type === 'issue') || urgent);
  // 按采购单收货：一起验收的采购经办（#17）
  const [form, setForm] = useState<FormState>(initial);
  const [photoUploading, setPhotoUploading] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' });
  const [error, setError] = useState<ApiError | null>(null);
  const [approveNow, setApproveNow] = useState(false);
  const [showRestored, setShowRestored] = useState(!!restored);
  const qtyRefs = useRef(new Map<string, HTMLInputElement | null>());
  const pickerRef = useRef<HTMLInputElement>(null);
  const meta = INV_DOC_META[type];
  const visual = DOC_VISUAL[type];
  const Icon = visual.icon;
  const locked = phase.kind !== 'edit';

  /**
   * 总仓盘点「没填的当作一致」（docs/DEPT_ASSETS.md 第 5.1 节）：勾的时候没填的是哪几样就只管那几样，
   * 之后又带出来的要重新勾；部门小仓走按位置盘点，不在这里
   */
  const [sameIds, setSameIds] = useState<ReadonlySet<number>>(() => new Set());

  const materials = useMemo(() => new Map((data.materials ?? []).map((m) => [m.id, m])), [data.materials]);

  // ── 入库的仓库与货架位置（2026-12-07 库存入库优化 P02，docs/INBOUND.md 第 2 节） ──
  // 每行的仓库就是这张单进的仓（IB4：收货进总仓，急采进给哪个部门买的那个小仓）；货架位置是一段说明（店主 2026-12-08：不建档案，IB3），
  // 选填（店主 2026-12-08，IB5），默认带物料档案的库位；输入时提示这个仓入库时填过的位置
  const receiptForm = type === 'receipt';
  const location = useLocation();
  const warehouses = useWarehouses(receiptForm && scope.kind !== 'dept');
  /** 收货可以选的仓（2026-12-09 需求 3）：总仓与在用的部门小仓；门店主仓走门店间调拨，不在这里 */
  const receiptWarehouses = useMemo(() => (warehouses.data ?? []).filter((w) => w.kind === 'department' && w.active), [warehouses.data]);
  const chosenWarehouse = form.warehouseId ? (receiptWarehouses.find((w) => w.id === form.warehouseId) ?? warehouses.data?.find((w) => w.id === form.warehouseId) ?? null) : null;
  const docWarehouse = urgent
    ? (warehouses.data?.find((w) => w.kind === 'department' && w.departmentId === form.departmentId) ?? null)
    : form.warehouseId
      ? chosenWarehouse
      : { id: CENTRAL_WAREHOUSE_ID, name: '总仓' };
  /** 进的是部门小仓（急采，或库管收货时选了部门小仓）：物料档案的库位是总仓的，不带 */
  const intoDept = urgent || (!!form.warehouseId && form.warehouseId !== CENTRAL_WAREHOUSE_ID);
  // 盘点库位（2026-12-09 需求 8）：只有总仓的盘点能选（物料档案的库位是总仓的）；空 = 全部库位
  const countLocationsOn = type === 'count' && scope.kind !== 'dept';
  const countLocations = countLocationsOn ? (form.countLocations ?? []) : [];
  const locationOptions = useMemo(() => {
    if (!countLocationsOn) return [];
    const set = new Set((data.materials ?? []).filter((m) => m.tracked && m.active).map((m) => m.location.trim()));
    return [...set].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, 'zh-CN')));
  }, [countLocationsOn, data.materials]);
  const inCountLocations = (m: Pick<Material, 'location'> | undefined) => countLocations.length === 0 || (!!m && countLocations.includes(m.location.trim()));
  const shelfStockQ = useShelfStock(docWarehouse?.id ?? null, receiptForm && scope.kind !== 'dept');
  const knownShelves = useMemo(() => {
    const set = new Set((shelfStockQ.data ?? []).map((r) => r.shelf).filter(Boolean));
    if (!intoDept) for (const m of data.materials ?? []) if (m.location.trim()) set.add(m.location.trim().slice(0, SHELF_MAX));
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [shelfStockQ.data, data.materials, intoDept]);
  const shelfListId = useId();
  /** 物料档案的库位（总仓的）：进总仓的行默认放这里，进部门小仓的不带 */
  const defaultShelfIn = (m: Pick<Material, 'location'> | undefined, wh: number) => (wh !== CENTRAL_WAREHOUSE_ID || !m ? '' : m.location.trim().slice(0, SHELF_MAX));
  const defaultShelf = (m: Pick<Material, 'location'> | undefined) => defaultShelfIn(m, intoDept ? -1 : CENTRAL_WAREHOUSE_ID);
  // ── 逐行选仓（店主 2026-12-12，docs/INBOUND.md 第 7 节）：表头「入库仓库」不选，每行自己选；提交后服务端按仓拆成几张收货单 ──
  const perLine = receiptForm && !urgent && !editing && !!form.perLineWarehouse;
  /** 这一行进哪个仓：逐行选的按行（没选是总仓），否则就是表头的仓 */
  const lineWh = (l: LineDraft): number | null => (perLine ? (l.warehouseId ?? CENTRAL_WAREHOUSE_ID) : (docWarehouse?.id ?? null));
  const whName = (id: number) => (id === CENTRAL_WAREHOUSE_ID ? '总仓' : (warehouses.data?.find((w) => w.id === id)?.name ?? '部门小仓'));
  /** 明细里能选的仓（修改已有的单、急采不能逐行选） */
  const lineWhChoices = receiptForm && (central || direct) && !editing ? [{ id: CENTRAL_WAREHOUSE_ID, name: '总仓' }, ...receiptWarehouses.map((w) => ({ id: w.id, name: w.name }))] : undefined;
  /** 表头换仓：选了仓的每行都进它；选「不选」的每行先记成原来表头的仓，再逐行改 */
  const chooseDocWarehouse = (v: number | 'lines') =>
    setForm((f) => {
      if (v !== 'lines') return { ...f, perLineWarehouse: false, warehouseId: v !== CENTRAL_WAREHOUSE_ID ? v : null, lines: f.lines.map((l) => ({ ...l, warehouseId: null })) };
      if (f.perLineWarehouse) return f;
      return { ...f, perLineWarehouse: true, warehouseId: null, lines: f.lines.map((l) => ({ ...l, warehouseId: f.warehouseId ?? CENTRAL_WAREHOUSE_ID })) };
    });
  /** 某一行换仓：表头原来选了仓的改成逐行选（别的行照旧进原来的仓）；货架还是原来那个仓默认库位的跟着换 */
  const setLineWarehouse = (key: string, wh: number) =>
    setForm((f) => {
      const from = f.perLineWarehouse ? null : (f.warehouseId ?? CENTRAL_WAREHOUSE_ID);
      return {
        ...f,
        perLineWarehouse: true,
        warehouseId: null,
        lines: f.lines.map((l) => {
          const cur = from ?? l.warehouseId ?? CENTRAL_WAREHOUSE_ID;
          if (l.key !== key) return { ...l, warehouseId: cur };
          const m = materials.get(l.materialId);
          return { ...l, warehouseId: wh, shelf: (l.shelf ?? '') === defaultShelfIn(m, cur) ? defaultShelfIn(m, wh) : l.shelf };
        }),
      };
    });
  /** 勾选了要批量指定货架的行 */
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const inboundRef = useRef<InboundPickerHandle>(null);
  const [pendingQuery] = useState(() => (receiptForm ? readPendingQuery() : ''));
  // 扫码防串（P01、IB11）：焦点在数量、单价等框里时扫进来的码撤回原样，交给物品输入栏查
  useScanCapture((code) => inboundRef.current?.scan(code), receiptForm && !locked);
  const setShelf = (keys: Set<string>, shelf: string) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (keys.has(l.key) ? { ...l, shelf } : l)) }));

  // 新建单据的内容随手保存在本机：刷新或误关页面后可以接着填，操作编号不变
  useEffect(() => {
    if (editing || phase.kind === 'done') return;
    const t = setTimeout(() => {
      const empty = form.lines.length === 0 && !form.note && !form.handler && !form.supplierId && !form.departmentId && !form.sourceDocId;
      writeDraft(type, scope, empty ? null : form);
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, type, editing, phase.kind]);

  const patch = (p: Partial<FormState>) => setForm((f) => ({ ...f, ...p }));
  const damageReasons = useReasons('damageReasons');
  /** 耗用、报损的数量：清空了又没写备注的那一行去掉（换成按箱填的先留着单位） */
  const fillQty = (m: Material, qty: QtyEntry) =>
    setForm((f) => {
      const old = f.lines.find((l) => l.materialId === m.id);
      if (!old) return { ...f, lines: [...f.lines, blankLine(m.id, { qty })] };
      if (!qty.text.trim() && qty.unit === 'base') return { ...f, lines: f.lines.filter((l) => l !== old) };
      return { ...f, lines: f.lines.map((l) => (l === old ? { ...l, qty } : l)) };
    });
  const patchLine = (key: string, p: Partial<LineDraft>) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...p } : l)) }));
  const removeLine = (key: string) => setForm((f) => ({ ...f, lines: f.lines.filter((l) => l.key !== key) }));

  // 加入物料后把焦点交给新行的数量框：在提交渲染后同步移动，连续快速输入也不会落回搜索框
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusNext.current) return;
    const el = qtyRefs.current.get(focusNext.current);
    if (el) {
      el.focus();
      focusNext.current = null;
    }
  });
  const addMaterial = (m: Material, over: Partial<LineDraft> = {}) => {
    const line = blankLine(m.id, {
      // 急采带出参考价当成交价的起点；别的收货由库管照票据填
      price: urgent && m.refPriceCents !== null ? centsToInput(m.refPriceCents) : '',
      ...over,
    });
    focusNext.current = line.key;
    setForm((f) => ({ ...f, lines: [...f.lines, line] }));
  };

  const prefilled = useRef(false);
  useEffect(() => {
    if (prefilled.current || !prefillMaterialId || !data.materials) return;
    prefilled.current = true;
    const m = materials.get(prefillMaterialId);
    if (!m || !m.tracked || !m.active || form.lines.some((l) => l.materialId === m.id)) return;
    if (type === 'opening' && m.hasMoves) return;
    addMaterial(m);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillMaterialId, data.materials]);

  // ── 来源单据（领料退回 / 退供应商） ──
  const sourceType = type === 'issue_return' ? 'issue' : type === 'supplier_return' ? 'receipt' : null;
  const source = useInvDoc(sourceType ? form.sourceDocId : null);
  const chooseSource = (docId: number | null) => {
    patch({ sourceDocId: docId, lines: [] });
  };
  useEffect(() => {
    if (!source.data || !sourceType || form.lines.length > 0 || source.data.id !== form.sourceDocId) return;
    setForm((f) => ({
      ...f,
      supplierId: source.data!.supplier?.id ?? null,
      departmentId: source.data!.department?.id ?? null,
      lines: source.data!.lines.map((l) => blankLine(l.materialId, { sourceLineId: l.id })),
    }));
  }, [source.data, sourceType, form.lines.length, form.sourceDocId]);

  // ── 按采购单收货（2026-12-12 起同一供应商的几张可以一起收，docs/INBOUND.md 第 7 节） ──
  // 自购（8.2.13）：采购单没有供应商；供应商选「自购（不选供应商）」时列自购的采购单
  const poIds = formPoIds(form);
  const poQs = usePoList(central && type === 'receipt' ? poIds : []);
  /** 取回来的采购单（按选的先后） */
  const pos = poQs.map((q) => q.data).filter((p): p is PurchaseOrder => !!p && poIds.includes(p.id));
  const posReady = poIds.length > 0 && pos.length === poIds.length;
  const [selfMode, setSelfMode] = useState(false);
  const selfReceipt = selfMode || pos[0]?.purchaseMethod === 'self';
  /** 换供应商（或改成自购）：带着的采购单与它的明细不再作数 */
  const pickSupplier = (supplierId: number | null, self: boolean) => {
    setSelfMode(self);
    if (poIds.length) filledPos.current.clear();
    patch({ supplierId, ...(poIds.length ? { purchaseOrderId: null, purchaseOrderIds: [], lines: [] } : {}) });
  };
  // 采购方式在服务端筛（8.2.13 Codex 审查后补）：不在取回的前 300 张里再筛，自购的单不会被挤掉
  const openPos = usePos(
    { open: '1', method: selfReceipt ? 'self' : 'supplier', supplierId: form.supplierId ? String(form.supplierId) : undefined },
    central && type === 'receipt' && (!!form.supplierId || selfReceipt),
  );
  // 入库价格（店主 2026-12-25，docs/DEPT_ASSETS.md 第 6 节）：看得到的人核对采购价、按票据填价；看不到的照旧没有价格
  const showPrice = receiptForm && scope.kind !== 'dept' && !urgent && seesReceiptPrices(can);
  const priceHints = useReceiptPriceHints(showPrice ? form.lines.filter((l) => l.poLineId === null).map((l) => l.materialId) : []);
  const poLines = new Map(pos.flatMap((p) => p.lines.map((l) => [l.id, l] as const)));
  const poOfLine = new Map(pos.flatMap((p) => p.lines.map((l) => [l.id, p] as const)));
  /** 采购单的一行带进明细：送达默认按剩余数量（能整箱时按箱），单价取采购单 */
  const poDraftLine = (p: PurchaseOrder, l: PoLine) => {
    const m = materials.get(l.materialId) ?? { purchaseFactorMilli: l.factorMilli };
    const remaining = qtyEntryFromMilli(poLineDue(l) - l.receivedMilli, m, 'pack');
    return blankLine(l.materialId, {
      poLineId: l.id,
      poId: p.id,
      delivered: remaining,
      accepted: remaining,
      shelf: defaultShelf(materials.get(l.materialId)),
    });
  };
  // 每张采购单只带出一次：删掉的行不会因为重新取回采购单又冒出来；移出一张只清掉它带出的行，手工加的行留着（2026-12-07 P02：关联采购单后还能另加物料）
  const filledPos = useRef(new Set<number>(initial.lines.length > 0 ? formPoIds(initial) : []));
  const addPo = (id: number) =>
    setForm((f) => {
      const ids = formPoIds(f);
      if (ids.includes(id) || ids.length >= RECEIPT_BATCH_MAX_POS) return f;
      return { ...f, purchaseOrderIds: [...ids, id], purchaseOrderId: ids[0] ?? id };
    });
  const removePo = (id: number) => {
    filledPos.current.delete(id);
    setForm((f) => {
      const ids = formPoIds(f).filter((x) => x !== id);
      const owner = (l: LineDraft) => l.poId ?? (l.poLineId === null ? null : (poOfLine.get(l.poLineId)?.id ?? null));
      return { ...f, purchaseOrderIds: ids, purchaseOrderId: ids[0] ?? null, lines: f.lines.filter((l) => l.poLineId === null || (ids.length > 0 && owner(l) !== id)) };
    });
  };
  const posKey = pos.map((p) => p.id).join(',');
  useEffect(() => {
    if (pos.length === 0) return;
    // 自购（8.2.13）的采购单没有供应商：收货单也不选供应商
    if (!form.supplierId && pos[0]!.supplier) patch({ supplierId: pos[0]!.supplier.id });
    const fresh = pos.filter((p) => !filledPos.current.has(p.id));
    for (const p of fresh) filledPos.current.add(p.id);
    // 恢复的草稿里已经有这张采购单的行的不再带
    const have = new Set(form.lines.map((l) => l.poLineId));
    const lines = fresh.filter((p) => !p.lines.some((l) => have.has(l.id))).flatMap((p) => p.lines.filter((l) => poLineDue(l) > l.receivedMilli).map((l) => poDraftLine(p, l)));
    // 排在已经带出的采购单行后面、手工另加的行前面
    if (lines.length) setForm((f) => ({ ...f, lines: [...f.lines.filter((l) => l.poLineId !== null), ...lines, ...f.lines.filter((l) => l.poLineId === null)] }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posKey]);

  /** 选的物品在关联的采购单里、那一行还没在单上（删掉后又想收）：接回采购单那一行，按采购单单价 */
  const poLineFor = (m: Material): Partial<LineDraft> => {
    for (const p of pos) {
      const pl = p.lines.find((x) => x.materialId === m.id && !form.lines.some((l) => l.poLineId === x.id));
      if (pl) return { poLineId: pl.id, poId: p.id };
    }
    return {};
  };
  /** 核对提醒里的「加回来」：接回删掉的采购单行 */
  const restorePoLine = (d: Extract<ReceiptDiff, { kind: 'missing' }>) => {
    const p = pos.find((x) => x.id === d.poId);
    const l = p?.lines.find((x) => x.id === d.poLineId);
    if (p && l) setForm((f) => (f.lines.some((x) => x.poLineId === l.id) ? f : { ...f, lines: [...f.lines, poDraftLine(p, l)] }));
  };

  // ── 逐行计算 ──
  const rows = resolveDocRows(form.lines, { type, materials, source: source.data, scope, data, sameIds, poLines, pos, posReady, urgent, showPrice, editing: !!editing, priceHints });

  const isReturn = type === 'issue_return' || type === 'supplier_return';
  // 总仓收货（#19）原来一律按采购单；2026-12-07 起库管入库开着时可以不关联采购单（按库管入库登记，IB8），关联了也能另加物料（IB7）
  const noPoDirect = type === 'receipt' && central && !form.purchaseOrderId && data.directReceipt;
  const poReceipt = type === 'receipt' && central && !data.directReceipt;
  // 退回类单据：没填数量的行不提交
  // 耗用、报损（2026-12-25）：打开就列出现有的东西，填了数量的才算一行
  const fill = type === 'direct_use' || type === 'damage';
  const activeRows = isReturn || fill ? rows.filter((r) => r.line.qty.text.trim() !== '') : rows;
  const lineErrors = activeRows.filter((r) => r.error);
  const unfilled = activeRows.filter((r) => !r.ready && !r.error);
  /** 有问题的是第几行（P03：整单保存前逐行核对，列出行号） */
  const rowNumbers = (list: Row[]) => list.map((r) => rows.indexOf(r) + 1).join('、');
  const totalAmount = activeRows.reduce((sum, r) => sum + (r.amount ?? 0), 0);
  const blankCounts = type === 'count' ? rows.filter((r) => !r.error && !r.line.qty.text.trim()) : [];
  const countDiffs = type === 'count' ? rows.filter((r) => r.diff != null && r.diff !== 0).length : 0;

  const rules = data.approvalRules;
  // 部门小仓的盘点只有小差异的提交即生效，有大差异的要审批（v0.7.30）；急采要仓库到部门验收（v0.7.11）
  // 只是页面提示：命中审批规则的（审批中心）以服务端为准
  const needsApproval = urgent
    ? true
    : type === 'count'
      ? central
        ? countDiffs > 0
        : rows.some((r) => r.big)
      : type === 'opening'
        ? !!rules?.opening
        : type === 'damage'
          ? !!rules?.damage
          : type === 'supplier_return'
            ? !!rules?.supplier_return
            : false;
  // 急采不能一步确认（要另一个人验收；店主除外，也不在这里一步确认）
  const canApprove = can('inventory.approve') && !urgent;
  const urgentOver = urgent && data.urgentCapCents != null && totalAmount > data.urgentCapCents;

  // ── 表头校验 ──
  const headerError =
    type === 'receipt' && !form.supplierId && !selfReceipt
      ? '请选择供应商'
      : urgent && !form.departmentId
        ? '请选给哪个部门买的'
        : type === 'receipt' && central && !form.purchaseOrderId && !data.directReceipt
          ? '请选择采购单（库管入库已在库存设置里关掉，没有采购单不能收货；没有采购单的临时采购由采购在「采购 → 急采」登记）'
          : urgentOver
            ? `急采合计超过上限 ¥${((data.urgentCapCents ?? 0) / 100).toFixed(2)}，请先开采购单`
            : type === 'issue' && !form.departmentId
              ? '请选择领料部门'
              : type === 'issue' && !form.handler.trim()
                ? '请填写领料人'
                : isReturn && !form.sourceDocId
                  ? type === 'issue_return'
                    ? '请选择原领料单'
                    : '请选择原收货单'
                  : type === 'direct_use' && !form.usePurpose
                    ? '请选择用途'
                    : (type === 'direct_use' ? consumptionNoteMissing(form.usePurpose || null, form.note) : (type === 'damage' || type === 'supplier_return') && form.note.trim().length < 2)
                      ? type === 'direct_use'
                        ? '请填写说明'
                        : type === 'damage'
                          ? '请填写报损原因'
                          : '请填写退货原因'
                      : form.docDate > session.calendarToday
                        ? '单据日期不能晚于今天'
                        : null;
  const noLines = activeRows.length === 0;
  // 验收照片（8.3.13 FR-07）：新登记的收货单按门店规则至少几张；修改已有的单由服务端按已挂的附件核对
  const photosMin = session.rules.receiptPhotosMin;
  const photosShort = type === 'receipt' && !editing && (form.photos ?? []).length < photosMin;
  // 盘点库位（需求 8）：选了库位以后，已经加进来的不在这几个库位的行要去掉（服务端同样核对，不串库位）
  const outsideCount = countLocations.length ? rows.filter((r) => !inCountLocations(r.m)) : [];
  // 与关联的采购单对不上（2026-12-12，IB16）：另加、删掉、送达数量不同的列出来，勾「已核对」才能确认收货；对不上的地方变了要重新勾
  // 比送达不比合格实收：送齐了、拒收或待判的那一行自己写了数量与原因，不再要勾
  const poDiffs =
    receiptForm && posReady && !urgent
      ? receiptDiffs(
          pos,
          rows.map((r, i) => ({ row: i + 1, materialId: r.line.materialId, poLineId: r.line.poLineId, deliveredMilli: r.delivered?.milli ?? null })),
        )
      : [];
  const poDiffKey = receiptDiffKey(poDiffs);
  const [poCheckedKey, setPoCheckedKey] = useState<string | null>(null);
  const poChecked = poDiffs.length === 0 || poCheckedKey === poDiffKey;
  const blocking =
    headerError ??
    (photoUploading ? '照片还在上传' : null) ??
    (outsideCount.length ? `第 ${rowNumbers(outsideCount)} 行不在选的盘点库位里` : null) ??
    (noLines
      ? isReturn
        ? '请至少填写一行退回数量'
        : fill
          ? '请至少填一样的数量'
          : '请至少添加一项物料'
      : lineErrors.length
        ? type === 'receipt'
          ? `第 ${rowNumbers(lineErrors)} 行需要修改：${lineErrors[0]!.error}${lineErrors.length > 1 ? ' 等' : ''}`
          : `有 ${lineErrors.length} 行需要修改`
        : unfilled.length
          ? type === 'receipt'
            ? `第 ${rowNumbers(unfilled)} 行没填完整`
            : type === 'count'
              ? scope.kind === 'dept'
                ? `还有 ${unfilled.length} 项没填实盘数`
                : `还有 ${unfilled.length} 项没填：和账面一样的，勾上确认就不用填`
              : `还有 ${unfilled.length} 行没填完整`
          : !poChecked
            ? '明细与采购单有不一致的地方：核对后勾选「已核对」'
            : photosShort
              ? `请拍至少 ${photosMin} 张验收照片`
              : null);

  const buildBody = (action: 'save' | 'submit') => {
    // 部门小仓的初始库存、耗用、报损、盘点记在本部门小仓（v0.7.11）
    const wh = scope.dept && type !== 'receipt' ? { warehouseId: scope.dept.warehouseId } : {};
    const base = { docType: type, docDate: form.docDate, note: form.note.trim(), action, ...wh };
    const lines = activeRows;
    switch (type) {
      case 'opening':
        return { ...base, lines: lines.map((r) => ({ materialId: r.line.materialId, qtyMilli: r.qty!.milli, note: r.line.note })) };
      case 'issue':
      case 'direct_use':
      case 'damage':
        return {
          ...base,
          ...(type === 'issue' ? { departmentId: form.departmentId, handler: form.handler.trim() } : {}),
          ...(type === 'direct_use' ? { purpose: form.usePurpose || null, handlerId: form.useHandlerId } : {}),
          lines: lines.map((r) => ({
            materialId: r.line.materialId,
            qtyMilli: r.qty!.milli,
            enteredQtyMilli: r.qty!.entered,
            enteredUnit: r.line.qty.unit === 'pack' ? r.m!.purchaseUnit : r.m!.inventoryUnit,
            note: r.line.note,
          })),
        };
      case 'count':
        return {
          ...base,
          // 盘点库位（需求 8）：没选（全部）的不带，与升级前的请求一样
          ...(countLocations.length ? { locations: countLocations } : {}),
          lines: lines.map((r) => ({
            materialId: r.line.materialId,
            countedMilli: r.same ? r.book : r.qty!.milli,
            expectedBookMilli: r.book ?? null,
            note: r.same ? r.line.note || '没填，按账面一致' : r.line.note,
            ...(r.diff ? { diffReason: r.line.diffReason || null, diffNote: (r.line.diffNote ?? '').trim() } : {}),
          })),
        };
      case 'issue_return':
      case 'supplier_return':
        return {
          ...base,
          sourceDocId: form.sourceDocId,
          ...(type === 'issue_return' ? { handler: form.handler.trim() } : {}),
          lines: lines.map((r) => ({ sourceLineId: r.line.sourceLineId, qtyMilli: r.qty!.milli, note: r.line.note })),
        };
      case 'receipt': {
        // 几张采购单一起收（2026-12-12）：一张的照旧写 purchaseOrderId（与升级前的请求一样），几张的写 purchaseOrderIds
        const ids = urgent || direct || noPoDirect ? [] : poIds;
        // 入库仓库（2026-12-09 需求 3）：选了部门小仓才带；总仓不带（与升级前的请求一样）。
        // 表头不选、逐行选的（2026-12-12）：都进同一个仓的照选了那个仓；进了几个仓的表头不带、每行带自己的仓，服务端按仓拆
        const whs = [...new Set(lines.map((r) => lineWh(r.line)))];
        const headerWh = urgent ? null : perLine ? (whs.length === 1 ? whs[0]! : null) : (form.warehouseId ?? null);
        return {
          ...base,
          supplierId: form.supplierId,
          purchaseOrderId: ids.length === 1 ? ids[0]! : null,
          ...(ids.length > 1 ? { purchaseOrderIds: ids } : {}),
          coAcceptorId: urgent ? null : form.coAcceptorId,
          ...(urgent ? { urgent: true, departmentId: form.departmentId } : {}),
          ...(direct || noPoDirect ? { direct: true } : {}),
          ...(headerWh && headerWh !== CENTRAL_WAREHOUSE_ID ? { warehouseId: headerWh } : {}),
          arrivedOn: form.arrivedOn || null,
          photoImageIds: (form.photos ?? []).map((p) => p.id),
          handler: form.handler.trim(),
          lines: lines.map((r) => ({
            materialId: r.line.materialId,
            poLineId: ids.length ? r.line.poLineId : null,
            warehouseId: lineWh(r.line),
            shelf: (r.line.shelf ?? '').trim(),
            barcode: r.line.barcode ?? null,
            deliveredMilli: r.delivered!.milli,
            acceptedMilli: r.accepted!.milli,
            rejectReason: r.rejected && r.rejected > 0 ? r.line.rejectReason.trim() : '',
            redeliverMilli: r.rejected && r.rejected > 0 && r.line.redeliver.trim() ? (parseQty(r.line.redeliver) ?? 0) : 0,
            holdMilli: r.gap && r.gap > 0 && r.line.hold?.trim() ? (parseQty(r.line.hold) ?? 0) : 0,
            // 没填价的由服务端取（采购单价 / 物料参考价 / 改单时原来的单价）；按采购单收、和送货单不一样的另带实际价
            priceCents: urgent || (showPrice && (!ids.length || r.line.poLineId === null)) ? (r.price ?? null) : null,
            ...(showPrice && ids.length && r.line.poLineId !== null && r.line.priceMode === 'differs' ? { paperPriceCents: r.price ?? null } : {}),
            // 改单时带上原明细编号（#549）：服务端按它对上原来那一行的单价；新建的单没有、不带（与升级前的请求一样）
            ...(editing && r.line.lineId ? { lineId: r.line.lineId } : {}),
            batchNo: r.line.batchNo?.trim() || null,
            producedOn: r.line.producedOn || null,
            expiresOn: r.line.expiresOn || null,
            ...measureFields(r.m!, r.line),
            note: r.line.note,
          })),
        };
      }
    }
  };

  /** 收货行交给服务端的计量方式、点数单位与换算（没有点数单位的不带后两项，与升级前的请求一样） */
  function measureFields(m: Material, l: LineDraft) {
    const mi = receiptMeasureInfo(m, l);
    return { measure: mi.measure, ...(mi.unit && mi.factorMilli ? { measureUnit: mi.unit, measureFactorMilli: mi.factorMilli } : {}) };
  }

  const finish = (doc: InvDoc, replayed: boolean, docs?: InvDoc[]) => {
    writeDraft(type, scope, null);
    void invalidate();
    setPhase({ kind: 'done', doc, replayed, docs });
  };

  const send = async (body: unknown) => {
    setError(null);
    setPhase({ kind: 'submitting' });
    try {
      if (editing) {
        const doc = await api.put<InvDoc>(`${scope.api}/${editing.id}`, { ...(body as object), approveNow });
        finish(doc, false);
      } else {
        const res = await api.post<{ doc: InvDoc; docs?: InvDoc[]; replayed: boolean }>(scope.api, body, { timeoutMs: 20_000 });
        finish(res.doc, res.replayed, res.docs);
      }
    } catch (e) {
      if (e instanceof UncertainError && !editing) {
        setPhase({ kind: 'uncertain', reason: e.reason, body });
        return;
      }
      setPhase({ kind: 'edit' });
      if (e instanceof ApiError) {
        setError(e);
        if (e.code === 'IDEMPOTENCY_CONFLICT') patch({ clientKey: uuid() });
        if (e.code === 'COUNT_STALE' || e.code === 'INSUFFICIENT_STOCK') void data.refetchMaterials();
      } else {
        toast({ tone: 'error', title: errorMessage(e) });
      }
    }
  };

  const submit = (action: 'save' | 'submit') => {
    if (action === 'submit' && blocking) return;
    void send({ ...buildBody(action), clientKey: form.clientKey, approveNow: action === 'submit' && needsApproval && approveNow });
  };

  const checkResult = async () => {
    if (phase.kind !== 'uncertain') return;
    setPhase({ ...phase, checking: true });
    try {
      const res = await api.get<{ found: boolean; doc?: InvDoc; docs?: InvDoc[] }>(`${scope.api}/by-key/${form.clientKey}`);
      if (res.found && res.doc) finish(res.doc, true, res.docs);
      else setPhase({ ...phase, checking: false, notFound: true });
    } catch {
      setPhase({ ...phase, checking: false });
      toast({ tone: 'error', title: '暂时连不上服务器', body: '请检查网络后再查一次。' });
    }
  };

  const refreshBook = async () => {
    if (!editing) return;
    try {
      const doc = await api.post<InvDoc>(`${scope.api}/${editing.id}/refresh-book`);
      const book = new Map(doc.lines.map((l) => [l.materialId, l.bookMilli]));
      setForm((f) => ({ ...f, lines: f.lines.map((l) => (book.has(l.materialId) ? { ...l, bookMilli: book.get(l.materialId) ?? null, stale: false } : l)) }));
      setError(null);
      void invalidate();
      toast({ tone: 'info', title: '已按最新账面记下账面数', body: '请对照新的账面数，再核对一遍实盘数。' });
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    }
  };

  if (phase.kind === 'done') {
    return <DoneView scope={scope} type={type} doc={phase.doc} docs={phase.docs} replayed={phase.replayed} onAgain={onAgain ?? (() => navigate(scope.newLink(type)))} />;
  }

  const takenMaterials = new Set(form.lines.map((l) => l.materialId));
  const lineCount = activeRows.length;

  return (
    <>
      <PageHeader
        dateMode="calendar"
        title={
          // 返回按钮与图标不被压缩；标题放不下就换行，不在半个字处切掉（2026-12-14，360 宽的部门小仓单据页）
          <span className="flex min-w-0 items-center gap-2.5">
            <Link
              to={scope.home}
              className="tap relative -ml-1 flex size-8 shrink-0 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink"
              aria-label={central || direct ? '返回库存' : urgent ? '返回急采' : '返回部门资产'}
            >
              <ArrowLeft className="size-[18px]" />
            </Link>
            <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', visual.tone)}>
              <Icon className="size-4" />
            </span>
            <span className="min-w-0 leading-tight whitespace-normal">
              {scope.dept && `${scope.dept.name}小仓 · `}
              {editing ? `修改${urgent ? '急采' : direct ? '库管入库' : meta.title} · ${editing.docNo}` : urgent ? '新建急采' : direct ? '库管入库' : `新建${meta.title}`}
            </span>
          </span>
        }
        subtitle={urgent ? URGENT_INTRO : direct ? DIRECT_INTRO : (scope.dept && DEPT_INTRO[type]) || INTRO[type]}
        actions={direct && !editing ? <LedgerActions /> : undefined}
      />

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1180px] space-y-4 px-5 py-5 md:px-7">
          {showRestored && (
            <Notice
              tone="info"
              title="已恢复上次没有提交的内容"
              action={
                <>
                  <Button size="sm" variant="secondary" onClick={() => setShowRestored(false)}>
                    继续填写
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Eraser className="size-4" />}
                    onClick={() => {
                      writeDraft(type, scope, null);
                      setForm(blankForm(session.calendarToday));
                      setShowRestored(false);
                    }}
                  >
                    清空重填
                  </Button>
                </>
              }
            >
              内容只保存在这台电脑的浏览器里，提交后自动清除。
            </Notice>
          )}
          {editing?.status === 'returned' && editing.returnedReason && (
            <Notice tone="warning" title="负责人退回修改" icon={<CircleAlert className="size-5" />}>
              {editing.returnedReason}
            </Notice>
          )}

          {/* ── 表头 ── */}
          <section className={cn('grid gap-4 rounded-lg border border-line bg-card p-5 shadow-card sm:grid-cols-2 lg:grid-cols-4', fill && 'grid-cols-2 gap-3 p-4 md:p-5')}>
            <Field label={type === 'receipt' ? '入库日期' : '单据日期'} htmlFor="docDate">
              <Input id="docDate" type="date" value={form.docDate} max={session.calendarToday} disabled={locked} onChange={(e) => patch({ docDate: e.target.value })} className="h-10" />
            </Field>
            {type === 'receipt' && (
              <Field
                label={photosMin > 0 ? `验收照片（至少 ${photosMin} 张）` : '验收照片（选填）'}
                className="sm:col-span-2 lg:col-span-4"
                hint="货物、送货单、小票都可以拍；手机上点了直接打开相机，也能从相册选。确认收货以后还能在单据里补传，不能删"
              >
                <ImagePicker
                  value={form.photos ?? []}
                  onChange={(photos) => patch({ photos })}
                  max={session.rules.receiptAttachmentsMax}
                  disabled={locked}
                  onBusyChange={setPhotoUploading}
                  uploadUrl="/api/inventory/receipt-photos"
                  testId="receipt-photos"
                />
              </Field>
            )}
            {type === 'receipt' && (
              <Field label="到货日期（选填）" htmlFor="arrivedOn" hint="不能晚于入库日期">
                <Input
                  id="arrivedOn"
                  type="date"
                  value={form.arrivedOn ?? ''}
                  max={form.docDate}
                  disabled={locked}
                  onChange={(e) => patch({ arrivedOn: e.target.value })}
                  className="h-10"
                  data-testid="receipt-arrived-on"
                />
              </Field>
            )}

            {type === 'receipt' && (
              <>
                <Field label="供应商" htmlFor="supplier">
                  <SupplierSelect
                    id="supplier"
                    value={form.supplierId}
                    items={data.suppliers}
                    disabled={locked}
                    onChange={(id) => pickSupplier(id || null, false)}
                    other={central ? { text: '自购（不选供应商）', on: selfReceipt, onPick: () => pickSupplier(null, true) } : undefined}
                    placeholder="选择供应商"
                    testId="receipt-supplier"
                  />
                </Field>
                {central && (
                  <ReceiptPoPicker
                    chosen={poIds.map((id) => {
                      const o = openPos.data?.find((x) => x.id === id);
                      return { id, docNo: pos.find((x) => x.id === id)?.docNo ?? o?.docNo ?? '…', summary: o?.summary };
                    })}
                    options={(openPos.data ?? []).filter((p) => p.receiving !== 'full' && !poIds.includes(p.id)).map((p) => ({ id: p.id, docNo: p.docNo, summary: p.summary }))}
                    directReceipt={data.directReceipt}
                    hasSupplier={!!form.supplierId || selfReceipt}
                    disabled={locked}
                    editing={!!editing}
                    max={RECEIPT_BATCH_MAX_POS}
                    onAdd={addPo}
                    onRemove={removePo}
                  />
                )}
                {(central || direct) && (
                  <Field
                    label="入库仓库"
                    htmlFor="receipt-doc-warehouse"
                    hint={perLine ? '在明细里逐行选进哪个仓；进了几个仓的，提交后按仓各生成一张收货单' : '默认总仓；选了部门小仓，入库数量记到那个小仓；也可以不选，在明细里逐行选'}
                  >
                    <Select
                      id="receipt-doc-warehouse"
                      value={perLine ? 'lines' : (form.warehouseId ?? CENTRAL_WAREHOUSE_ID)}
                      disabled={locked}
                      onChange={(e) => chooseDocWarehouse(e.target.value === 'lines' ? 'lines' : Number(e.target.value) || CENTRAL_WAREHOUSE_ID)}
                      data-testid="receipt-doc-warehouse"
                    >
                      <option value={CENTRAL_WAREHOUSE_ID}>总仓</option>
                      <RowOptions rows={receiptWarehouses} />
                      {/* 编辑时原来选的小仓已经停用：照样列出来，保存时服务端会拒 */}
                      {form.warehouseId && !receiptWarehouses.some((w) => w.id === form.warehouseId) && <option value={form.warehouseId}>{chosenWarehouse?.name ?? '已停用的仓'}</option>}
                      {/* 不选（2026-12-12）：明细逐行选；修改已有的单不能分到几个仓 */}
                      {!editing && <option value="lines">不选（在明细里逐行选）</option>}
                    </Select>
                  </Field>
                )}
                {(central || direct) && <CoAcceptorSelect value={form.coAcceptorId} disabled={locked} enabled={type === 'receipt'} onChange={(id) => patch({ coAcceptorId: id })} />}
                {urgent && (
                  <Field label="给哪个部门买的" htmlFor="urgent-dept" hint="验收后进这个部门的小仓">
                    <Select id="urgent-dept" value={form.departmentId ?? ''} disabled={locked} onChange={(e) => patch({ departmentId: Number(e.target.value) || null })} data-testid="urgent-dept">
                      <option value="">选择部门</option>
                      <RowOptions rows={departments.data} />
                    </Select>
                  </Field>
                )}
                <Field label={urgent ? '经手人' : '收货人'} htmlFor="handler">
                  <Input
                    id="handler"
                    value={form.handler}
                    disabled={locked}
                    onChange={(e) => patch({ handler: e.target.value })}
                    placeholder={urgent ? '实际去买的人' : '默认为当前账号'}
                    className="h-10"
                  />
                </Field>
              </>
            )}

            {type === 'issue' && (
              <>
                <Field label="领料部门" className="sm:col-span-2 lg:col-span-2" hint="领到这个部门的小仓">
                  <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="领料部门">
                    {departments.data?.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        role="radio"
                        aria-checked={form.departmentId === d.id}
                        disabled={locked}
                        onClick={() => patch({ departmentId: d.id })}
                        className={cn(
                          'tap relative h-10 rounded-md border px-3.5 text-[14px] font-semibold transition-colors',
                          form.departmentId === d.id ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink-2 hover:border-ink-3',
                        )}
                      >
                        {d.name}
                      </button>
                    ))}
                  </div>
                </Field>
                <TextField label="领料人" id="handler" value={form.handler} onValue={(v) => patch({ handler: v })} disabled={locked} placeholder="实际来领的人" className="h-10" />
              </>
            )}

            {sourceType && (
              <>
                <SourcePicker type={sourceType} value={form.sourceDocId} disabled={locked || !!editing} onChange={chooseSource} className="sm:col-span-2 lg:col-span-2" />
                {type === 'issue_return' && <TextField label="退回人" id="handler" value={form.handler} onValue={(v) => patch({ handler: v })} disabled={locked} className="h-10" />}
              </>
            )}

            {type === 'direct_use' && (
              <>
                <Field label="用途" htmlFor="use-purpose" hint={scope.dept ? undefined : '在经营规则「可调的数值」里改'}>
                  <Select id="use-purpose" value={form.usePurpose} disabled={locked} onChange={(e) => patch({ usePurpose: e.target.value })} className="h-10" data-testid="use-purpose">
                    <option value="">选择用途</option>
                    <ValueOptions values={session.rules.consumptionPurposes} />
                  </Select>
                </Field>
                {data.staff && (
                  <Field label="经办人" htmlFor="use-handler">
                    <StaffPicker
                      id="use-handler"
                      value={form.useHandlerId ?? session.staff.id}
                      people={data.staff}
                      disabled={locked}
                      onChange={(useHandlerId) => patch({ useHandlerId })}
                      title="选经办人"
                      testId="use-handler"
                    />
                  </Field>
                )}
              </>
            )}
            {countLocationsOn && locationOptions.length > 0 && (
              <Field label="盘点库位" className="sm:col-span-2 lg:col-span-4" hint="默认全部；可以只盘一个或几个库位（按物料档案的库位），带出物料只带这几个库位的">
                <CountLocationPicker
                  options={locationOptions}
                  value={countLocations}
                  disabled={locked}
                  onChange={(next) => patch({ countLocations: next })}
                  outside={outsideCount.length}
                  onDropOutside={() => setForm((f) => ({ ...f, lines: f.lines.filter((l) => inCountLocations(materials.get(l.materialId))) }))}
                />
              </Field>
            )}
            <Field
              label={type === 'direct_use' ? (form.usePurpose === '其他' ? '说明' : '说明（选填）') : type === 'damage' ? '报损原因' : type === 'supplier_return' ? '退货原因' : '备注'}
              htmlFor="note"
              className={NOTE_SPAN[type]}
            >
              {type === 'damage' && !locked && <ReasonChips reasons={damageReasons} value={form.note} onPick={(r) => patch({ note: r })} testId="damage-reason-chips" />}
              <Input
                id="note"
                value={form.note}
                disabled={locked}
                onChange={(e) => patch({ note: e.target.value })}
                placeholder={type === 'direct_use' ? '用在哪了' : type === 'damage' ? '例如：搬运摔裂' : type === 'supplier_return' ? '例如：开胶、批次不合格' : '可选'}
                maxLength={200}
                className="h-10"
              />
            </Field>
          </section>

          {urgent && (
            <Notice tone={urgentOver ? 'error' : 'warning'} title={`急采：合计不超过 ¥${((data.urgentCapCents ?? 0) / 100).toFixed(2)}`} icon={<CircleAlert className="size-5" />}>
              没有采购单的临时采购登记成急采：提交后按金额分级审批，批了以后仓库到部门验收、确认后才进部门小仓；之后在「采购 → 急采」里补采购单（提交即确认）。上限是采购规则里急采分级的最高一档{' '}
              <SimRule className="align-middle" />
            </Notice>
          )}
          {type === 'receipt' && pos.length > 0 && (
            <Notice tone="info" title={`按采购单 ${pos.map((p) => p.docNo).join('、')} 收货`}>
              {showPrice ? '照送货单核对每一样的价：一样的直接收，不一样的填实际价，采购确认后才改货款和成本。' : '价格与包装换算以采购单为准（这里不用填价格）；'}
              本次合格实收不能超过未到数量，拒收部分不入库、不计货款。数量可以按实际改，没到的行可以删掉；采购单以外另加的物品{showPrice ? '照票据填价' : '按物料档案的参考价入账'}
              ，不算这张采购单的到货。
              {pos.length > 1 && <> 几张一起验收：提交后按采购单和入库仓库各生成一张收货单，一起生效（有一张不过，整次都不保存）；另加的物品记在同一个仓里排在最前面的那张采购单的收货单上。</>}
              {pos.some((p) => p.lines.some((l) => l.weighed)) && <> 称重的物料按实际称重填，可以比订购数量多出 {data.weighTolerancePct}%，货款按实收重量算。</>}
            </Notice>
          )}
          {/* 8.0.21 供应商门户：供应商的承诺到货日与发货预告 */}
          {type === 'receipt' && pos.map((p) => <DeliveryNoticesHint key={p.id} po={p} />)}
          {type === 'receipt' && pos.map((p) => <ReissueReceiptHint key={p.id} po={p} />)}

          {/* ── 明细 ── */}
          <section className="@container rounded-lg border border-line bg-card shadow-card">
            <div className={cn('flex flex-wrap items-center gap-3 border-b border-line px-5 py-3', fill && 'hidden')}>
              <h2 className="text-[14px] font-bold">明细</h2>
              <span className="num text-[12.5px] text-ink-3">{lineCount} 行</span>
              <div className="flex-1" />
              {type === 'issue' && (
                <UsualChips departmentId={form.departmentId} materials={materials} taken={takenMaterials} disabled={locked} onAdd={(m, qty) => addMaterial(m, { qty: qtyEntryFromMilli(qty, m) })} />
              )}
              {type === 'count' && !locked && (
                <CountFillMenu
                  materials={scope.kind !== 'dept' ? (data.materials ?? []).filter((m) => inCountLocations(m)) : (data.materials ?? []).filter((m) => m.hasMoves && !m.counterUse)}
                  taken={takenMaterials}
                  onAdd={(list) => setForm((f) => ({ ...f, lines: [...f.lines, ...list.map((m) => blankLine(m.id))] }))}
                />
              )}
              {receiptForm && !locked && rows.length > 0 && (
                <BatchShelf
                  listId={shelfListId}
                  total={rows.length}
                  picked={rows.filter((r) => picked.has(r.line.key)).length}
                  onPickAll={(all) => setPicked(all ? new Set(rows.map((r) => r.line.key)) : new Set())}
                  onApply={(shelf) => {
                    setShelf(picked, shelf);
                    setPicked(new Set());
                  }}
                />
              )}
              {type === 'count' && editing && form.lines.some((l) => l.stale) && (
                <Button size="sm" variant="accent" icon={<RotateCw className="size-4" />} onClick={refreshBook}>
                  按最新账面重新核对
                </Button>
              )}
            </div>

            {fill ? (
              <StockFill
                key={data.materials ? 'ready' : 'loading'}
                kind={type}
                dept={scope.kind === 'dept'}
                materials={data.materials}
                locked={locked}
                lines={
                  new Map(
                    rows.map((r) => [
                      r.line.materialId,
                      { qty: r.line.qty, note: r.line.note, error: r.error, after: r.after ?? null, inputRef: (el: HTMLInputElement | null) => void qtyRefs.current.set(r.line.key, el) },
                    ]),
                  )
                }
                onQty={fillQty}
                onNote={(m, note) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.materialId === m.id ? { ...l, note } : l)) }))}
              />
            ) : (
              <LineHeader type={type} priced={urgent} />
            )}

            {!fill && rows.length === 0 && (isReturn ? !form.sourceDocId : true) && (
              <EmptyState
                art="leaf"
                title={isReturn ? (type === 'issue_return' ? '先选择原领料单' : '先选择原收货单') : poReceipt ? '先选择采购单' : '还没有物料'}
                description={
                  isReturn
                    ? '选好原单后，这里会列出可退的物料与数量上限。'
                    : poReceipt
                      ? '收货必须按已确认的采购单；选好采购单后，这里会列出还没到齐的物料，也可以在下方另加物品。'
                      : receiptForm
                        ? '在下方输入名称 / 编号查找，或直接扫条形码：每扫一次加一行，整单一起保存。'
                        : '在下方搜索框输入编码或名称，回车加入；可以连续录入多行。'
                }
                className="py-8"
              />
            )}
            {isReturn && form.sourceDocId && source.isPending && (
              <div className="flex justify-center py-8">
                <Spinner />
              </div>
            )}

            <ul className="divide-y divide-line/70">
              {(fill ? [] : rows).map((r, i) => (
                <LineRow
                  key={r.line.key}
                  type={type}
                  row={r}
                  locked={locked}
                  qtyRef={(el) => qtyRefs.current.set(r.line.key, el)}
                  priced={urgent}
                  showPrice={showPrice}
                  priceHint={priceHints.get(r.line.materialId)}
                  onPatch={(p) => patchLine(r.line.key, p)}
                  onRemove={isReturn ? undefined : () => removeLine(r.line.key)}
                  place={
                    receiptForm
                      ? {
                          index: i + 1,
                          warehouseName: perLine ? whName(lineWh(r.line)!) : (docWarehouse?.name ?? (urgent ? '先选部门' : '总仓')),
                          warehouseId: lineWh(r.line),
                          warehouses: lineWhChoices,
                          onWarehouse: (wh) => setLineWarehouse(r.line.key, wh),
                          poNo: pos.length > 1 && r.line.poLineId !== null ? (poOfLine.get(r.line.poLineId)?.docNo ?? null) : null,
                          extra: pos.length > 0 && r.line.poLineId === null,
                          listId: shelfListId,
                          picked: picked.has(r.line.key),
                          onPick: (on) =>
                            setPicked((cur) => {
                              const next = new Set(cur);
                              if (on) next.add(r.line.key);
                              else next.delete(r.line.key);
                              return next;
                            }),
                        }
                      : undefined
                  }
                />
              ))}
            </ul>

            {receiptForm && (
              <datalist id={shelfListId}>
                {knownShelves.map((x) => (
                  <option key={x} value={x} />
                ))}
              </datalist>
            )}
            {receiptForm && !locked && (!poReceipt || !!form.purchaseOrderId) && (
              <div className="border-t border-line px-5 py-3.5">
                <InboundPicker
                  ref={inboundRef}
                  materials={data.materials ?? []}
                  countOf={(id) => form.lines.filter((l) => l.materialId === id).length}
                  canCreate={can('inventory.master')}
                  returnTo={location.pathname + location.search}
                  initialQuery={pendingQuery}
                  onPick={(m, o) => addMaterial(m, { barcode: o.barcode, shelf: defaultShelf(m), ...poLineFor(m) })}
                />
              </div>
            )}
            {!isReturn && !fill && !locked && !receiptForm && (
              <div className="border-t border-line px-5 py-3.5">
                <MaterialPicker
                  ref={pickerRef}
                  materials={data.materials ?? []}
                  taken={takenMaterials}
                  disabledReason={(m) => {
                    // 台面日耗品领到部门即算耗用，部门小仓不登记它的初始库存、耗用、报损、盘点（急采是收货，走上面的物品输入栏，v0.7.13）
                    if (!central && m.counterUse) return '台面日耗品，领到即耗用';
                    if (type === 'opening') return m.hasMoves ? '已有库存记录' : null;
                    if (OUTBOUND.includes(type)) return m.stockMilli <= 0 ? '无库存' : null;
                    return null;
                  }}
                  onPick={(m) => addMaterial(m)}
                  placeholder={type === 'opening' ? '搜索还没有录入初始库存的物料' : '搜索物料：编码 / 名称 / 规格，回车加入'}
                />
              </div>
            )}
          </section>

          {receiptForm && (
            <ReceiptPoCheck
              diffs={poDiffs}
              nameOf={(id) => materials.get(id)?.name ?? '物品'}
              confirmed={poChecked}
              onConfirm={(v) => setPoCheckedKey(v ? poDiffKey : null)}
              onRestore={restorePoLine}
              disabled={locked}
            />
          )}

          {error && (
            <Notice tone="error" title={error.message} icon={<CircleAlert className="size-5" />}>
              {error.code === 'COUNT_STALE' ? '期间有新的收发，账面数已更新。请按新的账面重新核对实盘数后再提交。' : '单据没有生效，内容仍保留在页面上，可修改后再提交。'}
            </Notice>
          )}

          {/* 开领料单会用掉留给别的部门的货（docs/DEPT_ASSETS.md 第 7 节）：写了原因照开，用原来的操作编号 */}
          {takenHolds(error) && (
            <TakeHeldDialog
              holds={takenHolds(error)!}
              busy={false}
              onClose={() => setError(null)}
              onConfirm={(takeHeldReason) => void send({ ...buildBody('submit'), clientKey: form.clientKey, approveNow: needsApproval && approveNow, takeHeldReason })}
            />
          )}
          {phase.kind === 'uncertain' && (
            <Notice
              tone="warning"
              title={phase.reason === 'timeout' ? '服务器长时间没有响应，结果待确认' : phase.reason === 'server' ? '服务器出了点问题，结果待确认' : '网络中断，结果待确认'}
              icon={<CloudOff className="size-5" />}
              action={
                <>
                  <Button size="sm" variant="primary" loading={phase.checking} icon={<Search className="size-4" />} onClick={checkResult}>
                    查回结果
                  </Button>
                  {phase.notFound && (
                    <Button size="sm" variant="secondary" icon={<RotateCw className="size-4" />} onClick={() => void send(phase.body)}>
                      按原内容重新提交
                    </Button>
                  )}
                </>
              }
            >
              {phase.notFound ? '服务器上没有这张单，可以按原内容重新提交（使用同一操作编号，不会重复生效）。' : '单据可能已经生效。请先查回结果，不要重新填写，以免重复记账。'}
            </Notice>
          )}
        </div>
      </div>

      {/* ── 底部操作条 ── */}
      <footer className="shrink-0 border-t border-line bg-card/95 px-5 py-3 backdrop-blur md:px-7">
        <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-center gap-x-5 gap-y-2.5">
          {/* 起始宽 basis-56：手机宽度放不下时整组换到按钮上面一行，不被按钮挤成一列一个字（2026-12-14） */}
          <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-4 gap-y-1">
            {/* 合计货款：急采（要对上限）、看得到入库价格的收货、退供应商 */}
            {(urgent || showPrice || type === 'supplier_return') && (
              <span className="flex items-baseline gap-2">
                <span className="text-[12.5px] font-semibold text-ink-3">{urgent ? '确认货款' : type === 'receipt' ? '入库金额' : '退货扣款'}</span>
                <Money cents={totalAmount} className={cn('text-[20px] font-bold', type === 'receipt' ? 'text-pine' : 'text-clay')} />
              </span>
            )}
            {type === 'count' && (
              <span className="text-[13px] text-ink-2">
                <b className="num">{countDiffs}</b> 项有差异
                {countDiffs > 0 && <span className="ml-1.5 text-ink-3">· 确认前按「{COUNT_REASON_LABELS.pending}」处理，不改库存</span>}
              </span>
            )}
            <span className="flex items-center gap-2 text-[12.5px]">
              {urgent ? (
                <span className="font-semibold text-yuzu-deep">提交后按金额分级审批，批了以后仓库到部门验收、进部门小仓</span>
              ) : needsApproval ? (
                <>
                  <span className="font-semibold text-yuzu-deep">提交后需负责人确认</span>
                  {type !== 'count' && <SimRule />}
                </>
              ) : (
                <span className="font-semibold text-pine">提交即生效，库存立即更新</span>
              )}
            </span>
            {blocking && phase.kind === 'edit' && <span className="text-[12.5px] font-semibold text-clay">{blocking}</span>}
          </div>
          {type === 'count' && scope.kind !== 'dept' && blankCounts.length > 0 && (
            <CheckLine
              checked={blankCounts.every((r) => r.same)}
              onChange={(on) => setSameIds(new Set(on ? blankCounts.map((r) => r.line.materialId) : []))}
              disabled={locked}
              testId="count-blank-same"
              label={<>没填的 {blankCounts.length} 项都点过，和账面一样</>}
            />
          )}
          {needsApproval && canApprove && <CheckLine checked={approveNow} onChange={setApproveNow} disabled={locked} label="同时以负责人身份确认" />}
          {(type === 'count' || editing || type === 'opening') && (
            <Button
              variant="secondary"
              // 照片还在上传时不能存（Codex 审查 b0dc8e4）：照片传完才进表单，这时存会漏掉它们
              disabled={locked || noLines || !!headerError || photoUploading}
              loading={phase.kind === 'submitting'}
              onClick={() => submit('save')}
            >
              存草稿
            </Button>
          )}
          <Button variant="primary" size="lg" disabled={locked || !!blocking} loading={phase.kind === 'submitting'} icon={<CircleCheck className="size-[18px]" />} onClick={() => submit('submit')}>
            {urgent ? '提交急采' : needsApproval ? (approveNow ? '提交并确认' : '提交确认') : `确认${meta.verb}`}
          </Button>
        </div>
      </footer>
    </>
  );
}

// ───────────────────────── 完成 ─────────────────────────

function DoneView({ scope, type, doc, docs, replayed, onAgain }: { scope: FormScope; type: InvDocType; doc: InvDoc; docs?: InvDoc[]; replayed: boolean; onAgain: () => void }) {
  const navigate = useNavigate();
  const meta = doc.urgent ? { ...INV_DOC_META[type], title: '急采' } : doc.direct ? { ...INV_DOC_META[type], title: '库管入库' } : INV_DOC_META[type];
  const effective = doc.status === 'confirmed';
  return (
    <>
      <PageHeader dateMode="calendar" title={meta.title} />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-lg flex-col items-center px-6 py-14 text-center">
          <span className={cn('flex size-16 animate-pop items-center justify-center rounded-full', effective ? 'bg-pine text-paper' : 'bg-yuzu text-on-bright')}>
            <svg viewBox="0 0 24 24" className="size-8" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round">
              <path className="draw-check" d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </span>
          <h2 className="mt-5 text-[22px] font-bold">
            {effective
              ? `${meta.title}已生效`
              : doc.status === 'draft'
                ? '草稿已保存'
                : doc.urgent
                  ? doc.urgentApprovedAt
                    ? '已批准，等仓库到部门验收'
                    : '已提交，按金额分级审批'
                  : '已提交，等待负责人确认'}
          </h2>
          {docs && docs.length > 1 ? (
            <>
              {/* 几张采购单一起收、逐行选仓（2026-12-12）：按采购单和入库仓库生成的几张，一起生效 */}
              <p className="mt-1 text-[13.5px] text-ink-3">这次一起验收，按采购单和入库仓库生成了 {docs.length} 张收货单：</p>
              <ul className="mt-2 w-full space-y-1.5 text-left" data-testid="receipt-done-docs">
                {docs.map((d) => (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => navigate(scope.docLink(d.id))}
                      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-line bg-card px-4 py-2 text-[13.5px] transition-colors hover:border-ink-4"
                    >
                      <span className="num font-semibold text-ink-2">{d.docNo}</span>
                      <span className="min-w-0 truncate text-ink-3">
                        {d.purchaseOrder ? `采购单 ${d.purchaseOrder.docNo}` : '库管入库'} · {d.warehouse?.name ?? '总仓'}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="num mt-1 text-[15px] font-semibold text-ink-2">{doc.docNo}</p>
          )}
          <div className="mt-3">
            <StatusChip status={doc.status} />
          </div>
          <p className="mt-4 text-[13.5px] leading-relaxed text-ink-3">
            {replayed
              ? '这是同一次操作的结果，服务器只记录了一次。'
              : effective
                ? '库存与库存卡已经更新。'
                : doc.status === 'draft'
                  ? '草稿不影响库存，可以稍后继续修改再提交。'
                  : doc.urgent
                    ? '审批人在审批中心批了以后，仓库到部门验收；验收确认前不影响库存或货款，确认后进部门小仓，再由采购补采购单（提交即确认）。'
                    : '确认前不影响库存或货款。负责人可以在「待办」里确认或退回修改。'}
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-2.5">
            <Button variant="secondary" onClick={() => navigate(scope.docLink(doc.id))}>
              查看单据
            </Button>
            <Button variant="secondary" onClick={() => navigate(scope.home)}>
              {scope.dept ? '回到部门资产' : scope.kind === 'urgent' ? '回到急采' : '回到库存'}
            </Button>
            <Button variant="primary" onClick={onAgain}>
              再录一张{meta.title}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
