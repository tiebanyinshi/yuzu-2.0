import { SUPPLIER_SETTLEMENT_LABELS, type SupplierSettlement } from '@shared/expenses';
import { LICENSE_KIND_LABELS } from '@shared/supply';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { FileText, Plus, ShieldCheck, Upload } from 'lucide-react';
import {
  RECONCILE_CYCLE_LABELS,
  RECONCILE_CYCLES,
  REPLENISH_MODE_LABELS,
  REPLENISH_MODES,
  hasPendingCode,
  seesPrices,
  type Material,
  type ReconcileCycle,
  type ReplenishMode,
  type Supplier,
  type SupplierContractFile,
} from '@shared/inventory';
import { centsToInput, formatAmount, parseYuan } from '@shared/money';
import { conversionText, formatQty, parseQty } from '@shared/quantity';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { pdfMaxBytes } from '@shared/tunables';
import { cn, formatDateTime } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { EmptyState } from '../../components/EmptyState';
import { CustomFieldInline, CustomFieldsCard, useCustomListValues } from '../custom-fields/CustomFieldsCard';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Field, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { SimRule } from './parts';
import { DepartmentsPanel } from './DepartmentsPanel';
import { useInvalidateInventory, useMaterials, useSuppliers } from './queries';
import { SUPPLIER_FILTERS, suppliersInView, type SupplierFilter } from './supplierFilters';
import {
  AdmissionBadges,
  AdmissionSection,
  BatchAdmissionDialog,
  blankLicense,
  LicenseDraftsEditor,
  licenseDraftEmpty,
  licenseDraftProblem,
  registerLicense,
  type LicenseDraft,
} from './SupplierAdmission';
import { SupplierBankSection } from './SupplierBank';
import { profileForm, profilePayload, SupplierProfileFields, SupplierProfileSummary } from './SupplierProfileFields';
import { usePurchaseRules } from '../purchasing/queries';
import { MaterialImagesSection, MaterialShopPending, MaterialShopToolbar } from './MaterialExtras';
import { lacksPhoto, matchesPhoto, MaterialExportButton, MaterialPhotoDialog, MaterialThumb, type PhotoFilter } from './MaterialPhotos';
import { BatchClassifyButton, classifyForm, ClassifyFields, MaterialPartsDialog, similarOf, SimilarNotice, willRecode, type ClassifyForm } from './categories/MaterialClassify';
import { useCategoryWrite, useMaterialCategories } from './categories/useCategories';
import { FillDialog } from './old-stock/FillDialog';
import { isIssuedCode, MANAGE_MODE_LABELS } from '@shared/material-categories';
import { materialReview } from './materialReview';
import { skuProblems } from '@shared/material-rules';
import type { SimilarMaterial } from '@shared/material-similar';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { SupplierSelect } from '../../components/ItemPicker';
import { matchesMaterial } from './inputs';
import { CategoryCascader } from './CategoryCascader';
import { categoryTree, inCategory, inRefPriceFilter, materialsInView, validPick, type CategoryPick, type RefPriceFilter } from './materialCategories';
import { SupplierShopSection, useShopQuoteAccess, useShopSupplierRows } from '../shop/SupplierShopSection';
import { DialogActions, TextField, MoneyField } from './formParts';
import { SearchBox } from './listParts';
import { useRun } from './useRun';
import { fileBase64 } from './fileBase64';

export type MasterSectionKey = 'materials' | 'suppliers' | 'departments';

/**
 * 档案的一块（物料 / 供应商 / 部门）。2026-12-09（《ERP 供应链模块优化》需求 4，docs/ERP_SUPPLY_1209.md 第 5 节）起
 * 不再是「库存 → 档案」里的三段切换，而是「信息管理」的三个页签，每个页签里还是原来那一块。
 */
/** SKU 维护（店主 2026-12-10 物料档案并进来）：能看报价的人，物品资料每一行多一列「报价」，点了到这一样的供应商报价 */
export interface MaterialQuotes {
  of: (materialId: number) => { total: number; onSale: number };
  open: (materialId: number) => void;
}

export function MasterSection({ section, extra, quotes }: { section: MasterSectionKey; extra?: ReactNode; quotes?: MaterialQuotes }) {
  const can = useCan();
  // 部门档案另有一项权限（2026-12-25 DA3，docs/DEPT_ASSETS.md 第 3.1 节）
  const editable = can(section === 'departments' ? 'inventory.department' : 'inventory.master');
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-5 py-4 md:px-7" data-testid={`info-${section}`}>
      <p className="mb-3 text-[12.5px] text-ink-3">档案停用而不删除，历史单据始终可追溯。{!editable && (section === 'departments' ? '部门档案由总裁或技术支持部维护。' : '新增和修改由采购维护。')}</p>
      {extra}
      {section === 'materials' && <Materials editable={editable} quotes={quotes} />}
      {section === 'suppliers' && <Suppliers editable={editable} />}
      {section === 'departments' && <DepartmentsPanel editable={editable} />}
    </div>
  );
}

// ───────────────────────── 物料 ─────────────────────────

function Materials({ editable, quotes }: { editable: boolean; quotes?: MaterialQuotes }) {
  const can = useCan();
  const session = useSession();
  const invalidate = useInvalidateInventory();
  // 财务能改小类与管法，库管能补条码与库位：点开是只有那几项的小窗
  const partly = !editable && (can('inventory.category') || can('inventory.operate'));
  const classifies = editable || can('inventory.category');
  const materials = useMaterials(true);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Material | 'new' | null>(null);
  // 入库页「物品未建档 → 去建档」（docs/INBOUND.md 第 3 节，IB10）：?new=1&name=|barcode=&return= 打开新增并预填，建好回到入库页
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [fromInbound, setFromInbound] = useState<{ name: string; barcode: string; returnTo: string } | null>(null);
  useEffect(() => {
    if (params.get('new') !== '1' || !editable) return;
    const back = params.get('return') ?? '';
    setFromInbound({ name: params.get('name') ?? '', barcode: params.get('barcode') ?? '', returnTo: back.startsWith('/') && !back.startsWith('//') ? back : '' });
    setEditing('new');
    setParams({}, { replace: true });
  }, [params, editable, setParams]);
  // 列表只列在用的（店主 2026-12-13，LS13，docs/CONVENTIONS.md 第 4 节）：停用的默认不列、不算进分类与「全部」的件数，在状态筛选「已停用」里单独看。
  // 和「供应商档案」一样用下拉（店主 2026-12-27）：原来是一个「已停用 N」按钮，看着像操作，点了也看不出怎么回去
  const [status, setStatus] = useState<'active' | 'inactive'>('active');
  const inactiveOn = status === 'inactive';
  const inactiveCount = (materials.data ?? []).filter((m) => !m.active).length;
  const pool = useMemo(() => materialsInView(materials.data ?? [], inactiveOn), [materials.data, inactiveOn]);
  // 分类下拉（店主 2026-12-11，ES31；一级一级选，ES34）：与搜索一起筛；选的分类已经没有了（改了分类）回到全部
  const [catPick, setCatPick] = useState<CategoryPick>('');
  const tree = useMemo(() => categoryTree(pool), [pool]);
  const cat = validPick(tree, catPick);
  // 新编号待确认（店主 2026-12-11，ES35）：先用原物品编号导入、备注开头记了这几个字的，单独筛出来看还有几样没定
  const [pendingOnly, setPendingOnly] = useState(false);
  const pendingCount = pool.filter((m) => hasPendingCode(m.note)).length;
  const pendingOn = pendingOnly && pendingCount > 0;
  // 待补资料（docs/OLD_STOCK.md 第 4 节）：旧货入库时自动新建的，小类、参考价、供应商还没填齐
  const [fillOnly, setFillOnly] = useState(false);
  const [filling, setFilling] = useState<Material | null>(null);
  const fillCount = pool.filter((m) => m.infoPending).length;
  const fillOn = fillOnly && fillCount > 0;
  const [reviewOnly, setReviewOnly] = useState(false);
  const review = useMemo(() => {
    const rows = new Map<number, string>();
    for (const m of pool) {
      if (!m.tracked) continue;
      const reasons = materialReview(m);
      if (reasons.length) rows.set(m.id, reasons.join('；'));
    }
    return rows;
  }, [pool]);
  // 有没有商品图（店主 2026-12-27）：筛出没图的，照着去补
  const [photo, setPhoto] = useState<PhotoFilter>('all');
  const [viewing, setViewing] = useState<Material | null>(null);
  // 按参考价筛（店主 2026-12-27，ES69）：还没设参考价的单独筛出来补。件数跟着选的分类算；看不到单价的人那一列都是空的，不给这个下拉
  const pricesShown = seesPrices(can);
  const [priceFilter, setPriceFilter] = useState<RefPriceFilter>('');
  const inCat = pool.filter((m) => inCategory(m.category, cat));
  const unsetCount = inCat.filter((m) => inRefPriceFilter(m, 'unset')).length;
  const filtered = !!q.trim() || !!cat || pendingOn || fillOn || reviewOnly || inactiveOn || !!priceFilter || photo !== 'all';
  const list = inCat.filter(
    (m) =>
      (!pendingOn || hasPendingCode(m.note)) && (!fillOn || m.infoPending) && (!reviewOnly || review.has(m.id)) && inRefPriceFilter(m, priceFilter) && matchesPhoto(m, photo) && matchesMaterial(m, q),
  );
  const allPriced = priceFilter === 'unset' && unsetCount === 0;
  const custom = useCustomListValues(
    'material',
    list.map((m) => m.id),
  );
  // 勾几样一起改小类（原来是改分类那段字，2026-12-25 起归到分类表里的小类）
  const [picked, setPicked] = useState<number[]>([]);
  const togglePick = (id: number) => setPicked((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  return (
    <>
      <MaterialShopPending />
      {/* 新增 / 编辑的窗口开着时，由窗口里那一份查回（查到了要接着往下走） */}
      {editing === null && (
        <ErpPendingPanel
          types={['material_save', 'material_category', 'material_merge']}
          filter={(op) => op.staffId === session.staff.id}
          onFound={() => void invalidate()}
          className="mb-3 space-y-2"
        />
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="编码（旧编码也行）/ 名称 / 拼音首字母" label="搜索物品资料" />
        <CategoryCascader tree={tree} total={pool.length} value={cat} onChange={setCatPick} disabled={!materials.data} className="w-48" testId="material-category-filter" />
        <Select
          value={status}
          onChange={(e) => setStatus(e.target.value as typeof status)}
          fullWidth={false}
          aria-label="按状态筛选"
          className="h-9! w-36 text-[13px] font-semibold"
          disabled={!materials.data}
          data-testid="material-status-filter"
        >
          <option value="active">在用（{(materials.data ?? []).length - inactiveCount}）</option>
          <option value="inactive">已停用（{inactiveCount}）</option>
        </Select>
        {pricesShown && (
          <Select
            value={priceFilter}
            onChange={(e) => setPriceFilter(e.target.value as RefPriceFilter)}
            fullWidth={false}
            aria-label="按参考价筛选"
            className="h-9! w-44 text-[13px] font-semibold"
            disabled={!materials.data}
            data-testid="material-price-filter"
          >
            <option value="">参考价不限</option>
            <option value="unset">未设参考价（{unsetCount}）</option>
            <option value="set">已设参考价（{inCat.length - unsetCount}）</option>
          </Select>
        )}
        <Select
          value={photo}
          onChange={(e) => setPhoto(e.target.value as PhotoFilter)}
          fullWidth={false}
          aria-label="按有没有商品图筛选"
          className="h-9! w-40 text-[13px] font-semibold"
          disabled={!materials.data}
          data-testid="material-photo-filter"
        >
          <option value="all">商品图不限</option>
          <option value="without">没有图（{inCat.filter(lacksPhoto).length}）</option>
          <option value="with">有图（{inCat.filter((m) => m.coverImageId !== null).length}）</option>
        </Select>
        {pendingCount > 0 && (
          <button
            type="button"
            aria-pressed={pendingOn}
            onClick={() => setPendingOnly((v) => !v)}
            data-testid="material-pending-code-filter"
            className={cn(
              'tap relative h-9 rounded-md px-3 text-[13px] font-semibold whitespace-nowrap transition-colors',
              pendingOn ? 'bg-ink text-paper' : 'border border-yuzu/60 bg-yuzu-soft/50 text-ink-2 hover:border-ink-3',
            )}
          >
            新编号待确认 {pendingCount}
          </button>
        )}
        <button
          type="button"
          aria-pressed={reviewOnly}
          disabled={!materials.data}
          onClick={() => setReviewOnly((v) => !v)}
          data-testid="material-review-filter"
          className={cn(
            'tap relative h-9 rounded-md px-3 text-[13px] font-semibold whitespace-nowrap transition-colors',
            reviewOnly ? 'bg-ink text-paper' : 'border border-line text-ink-2 hover:border-ink-3',
          )}
        >
          SKU 待核对 {review.size}
        </button>
        {fillCount > 0 && (
          <button
            type="button"
            aria-pressed={fillOn}
            onClick={() => setFillOnly((v) => !v)}
            data-testid="material-fill-filter"
            className={cn(
              'tap relative h-9 rounded-md px-3 text-[13px] font-semibold whitespace-nowrap transition-colors',
              fillOn ? 'bg-ink text-paper' : 'border border-yuzu/60 bg-yuzu-soft/50 text-ink-2 hover:border-ink-3',
            )}
          >
            待补资料 {fillCount}
          </button>
        )}
        {/* 操作按钮一组靠右：一行放不下时整组换到下一行，不会单掉一个。用自动外边距，多出来的宽度先给搜索框（flex-1 会和它对半分，提示字放不下） */}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {classifies && <BatchClassifyButton picked={picked} onDone={() => setPicked([])} />}
          <MaterialShopToolbar />
          {editable && <MaterialExportButton materials={materials.data} />}
          {editable && (
            <Link
              to="/inventory/materials/import"
              className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
              data-testid="material-import-link"
            >
              <Upload className="size-4" />
              SKU 物料信息导入
            </Link>
          )}
          {editable && (
            <Button size="sm" variant="primary" className="h-9" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
              新增物料
            </Button>
          )}
        </div>
      </div>
      {reviewOnly && (
        <p className="mb-2 text-[13px] text-ink-2" role="status">
          按新建标准核对{inactiveOn ? '已停用' : '在用'}库存物料，当前显示 <span className="num">{list.length}</span> 项。旧档案缺项仅作提醒，领料、出库仍按库存单位。
        </p>
      )}
      <DataTable
        onPage
        tableClassName="min-w-[920px]"
        rows={materials.data && list}
        failed={!!materials.error}
        failedTitle={materials.error ? errorMessage(materials.error) : undefined}
        onRetry={() => void materials.refetch()}
        retrying={materials.isFetching}
        rowKey={(m) => m.id}
        onRowClick={editable || partly ? (m) => setEditing(m) : undefined}
        empty={allPriced ? '参考价都设好了' : filtered ? '没有符合条件的物品' : inactiveCount > 0 ? '没有在用的物品' : '还没有物品资料'}
        emptyDescription={
          allPriced
            ? '这里没有还没设参考价的物品。'
            : filtered
              ? '换个分类或关键词再找。'
              : inactiveCount > 0
                ? '停用的在状态筛选「已停用」里看。'
                : '先建立首批试点物料：明确名称、规格、库存单位与采购包装换算。'
        }
        emptyAction={
          filtered ? (
            <Button
              size="sm"
              onClick={() => {
                setQ('');
                setCatPick('');
                setPendingOnly(false);
                setFillOnly(false);
                setReviewOnly(false);
                setStatus('active');
                setPriceFilter('');
                setPhoto('all');
              }}
              data-testid="material-filter-clear"
            >
              清除筛选
            </Button>
          ) : undefined
        }
        columns={[
          ...(classifies
            ? [
                {
                  key: 'pick',
                  header: '选',
                  headerClassName: 'w-[40px]',
                  cell: (m: Material) => (
                    <label className="tap relative -m-2 inline-flex min-h-9 min-w-9 cursor-pointer items-center justify-center" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="size-4 accent-pine"
                        checked={picked.includes(m.id)}
                        onChange={() => togglePick(m.id)}
                        aria-label={`选择 ${m.name}`}
                        data-testid={`material-pick-${m.id}`}
                      />
                    </label>
                  ),
                },
              ]
            : []),
          { key: 'photo', header: '商品图', headerClassName: 'w-[64px]', cell: (m) => <MaterialThumb material={m} onOpen={setViewing} /> },
          { key: 'code', header: 'SKU 编码', headerClassName: 'w-[64px]', cellClassName: 'num font-semibold text-ink-3', cell: (m) => m.code },
          {
            key: 'name',
            header: '名称与规格',
            cell: (m) => (
              <>
                <p className="font-bold">{m.name}</p>
                <p className="text-[12px] text-ink-3">
                  {m.specification || '—'}
                  {m.brand && <span className="ml-2">品牌 {m.brand}</span>}
                  {m.location && <span className="ml-2">库位 {m.location}</span>}
                  {m.barcode && <span className="num ml-2">条码 {m.barcode}</span>}
                </p>
                {reviewOnly && (
                  <p className="mt-1 text-[13px] whitespace-normal text-ink-2 [overflow-wrap:anywhere]" data-testid={`material-review-${m.id}`}>
                    {review.get(m.id)}
                  </p>
                )}
                <CustomFieldInline data={custom.data} id={m.id} />
                {m.infoPending && editable && (
                  <Button
                    size="sm"
                    className="mt-1.5"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFilling(m);
                    }}
                    data-testid={`material-fill-${m.id}`}
                  >
                    补资料
                  </Button>
                )}
              </>
            ),
          },
          { key: 'category', header: '分类', headerClassName: 'w-[112px]', cellClassName: 'text-ink-2', cell: (m) => m.category || '—' },
          {
            key: 'conversion',
            header: '包装换算',
            headerClassName: 'w-[150px]',
            cellClassName: 'num text-ink-2',
            cell: (m) => (
              <>
                {conversionText(m.purchaseUnit, m.purchaseFactorMilli, m.inventoryUnit)}
                {m.issueUnit && m.issueUnit !== m.inventoryUnit && (
                  <span className="block text-[12px] text-ink-3">领用：{conversionText(m.issueUnit, m.issueFactorMilli ?? 1000, m.inventoryUnit)}</span>
                )}
              </>
            ),
          },
          {
            key: 'refPrice',
            header: '参考价',
            numeric: true,
            headerClassName: 'w-[110px]',
            cell: (m) => (m.refPriceCents !== null ? `¥${formatAmount(m.refPriceCents)}/${m.purchaseUnit}` : <span className="text-ink-4">—</span>),
          },
          ...(quotes
            ? [
                {
                  key: 'quotes',
                  header: '供应商报价',
                  headerClassName: 'w-[110px]',
                  cell: (m: Material) => {
                    const n = quotes.of(m.id);
                    return (
                      <button
                        type="button"
                        className="tap relative -mx-1 rounded px-1 text-left text-[12.5px] font-semibold text-pine hover:underline"
                        onClick={(e) => {
                          e.stopPropagation();
                          quotes.open(m.id);
                        }}
                        data-testid={`material-quotes-${m.id}`}
                      >
                        {n.total ? `${n.total} 条${n.onSale < n.total ? `（上架 ${n.onSale}）` : ''}` : '去加报价'}
                      </button>
                    );
                  },
                },
              ]
            : []),
          {
            key: 'low',
            header: '提醒线',
            numeric: true,
            headerClassName: 'w-[100px]',
            cell: (m) =>
              m.replenishMode === 'on_demand' ? (
                <span className="text-ink-3">不提醒</span>
              ) : m.coverDays !== null ? (
                `可用不足 ${m.coverDays} 天`
              ) : m.lowStockMilli !== null ? (
                `${formatQty(m.lowStockMilli)} ${m.inventoryUnit}`
              ) : (
                <span className="text-ink-4">—</span>
              ),
          },
          {
            key: 'status',
            header: '状态',
            headerClassName: 'w-[110px]',
            cell: (m) => (
              <span className="flex flex-wrap gap-1">
                {!m.tracked ? <Badge tone="lake">候选</Badge> : m.active ? <Badge tone="pine">库存物料</Badge> : <Badge>已停用</Badge>}
                {!m.categoryId && <Badge tone="yuzu">没归类</Badge>}
                {m.effectiveMode && m.effectiveMode !== 'consume' && <Badge>{MANAGE_MODE_LABELS[m.effectiveMode]}</Badge>}
                {m.replenishMode === 'on_demand' && <Badge tone="lake">按需采购</Badge>}
                {m.replenishMode === 'stock' && <Badge tone="lake">常备</Badge>}
                {m.counterUse && <Badge tone="lake">台面日耗品</Badge>}
                {m.weighed && <Badge tone="lake">称重</Badge>}
                {m.isSynthetic && <Badge tone="ember">合成</Badge>}
                {hasPendingCode(m.note) && <Badge tone="yuzu">新编号待确认</Badge>}
                {m.infoPending && <Badge tone="yuzu">资料待补</Badge>}
              </span>
            ),
          },
        ]}
      />
      <MaterialPhotoDialog material={viewing} onClose={() => setViewing(null)} />
      <FillDialog item={filling} onClose={() => setFilling(null)} />
      <MaterialPartsDialog material={partly && editing !== 'new' ? editing : null} onClose={() => setEditing(null)} />
      <MaterialDialog
        editing={partly ? null : editing}
        onClose={() => {
          setEditing(null);
          setFromInbound(null);
        }}
        initial={fromInbound ? { name: fromInbound.name, barcode: fromInbound.barcode } : undefined}
        onSaved={
          fromInbound?.returnTo
            ? () => {
                const back = fromInbound.returnTo;
                setFromInbound(null);
                void navigate(back);
              }
            : undefined
        }
      />
    </>
  );
}

/** 物料档案的新增 / 编辑。转采购单时（v0.7.8）新产品在这里建档：initial 带入需求单的名称与规格，onSaved 拿到新物料 */
export function MaterialDialog({
  editing,
  onClose,
  initial,
  onSaved,
}: {
  editing: Material | 'new' | null;
  onClose: () => void;
  initial?: Partial<Pick<ReturnType<typeof toForm>, 'name' | 'barcode' | 'specification' | 'inventoryUnit' | 'purchaseUnit' | 'supplierId'>>;
  onSaved?: (m: Material) => void;
}) {
  const toast = useToast();
  const session = useSession();
  const invalidate = useInvalidateInventory();
  const suppliers = useSuppliers();
  // 带操作编号（docs/DEPT_ASSETS.md 第 3.1 节）：没收到结果的留在本机，原样重提不会建出两样
  const write = useCategoryWrite('material_save');
  const saving = write.busy;
  const [classify, setClassify] = useState<ClassifyForm>(() => classifyForm(null));
  const [similar, setSimilar] = useState<SimilarMaterial[] | null>(null);
  const [form, setForm] = useState(() => toForm(null));
  const [last, setLast] = useState<typeof editing>(null);
  const [error, setError] = useState<string | null>(null);
  if (editing !== last) {
    setLast(editing);
    setForm(editing === 'new' ? { ...toForm(null), ...initial } : toForm(editing));
    setClassify(classifyForm(editing === 'new' ? null : editing));
    setSimilar(null);
    setError(null);
  }
  const m = editing && editing !== 'new' ? editing : null;
  // 任何一个仓有流水（部门小仓的初始库存、急采也算）就不能再改库存单位（v0.7.11）；小数位只能增加（例如改成称重，v0.7.13）
  const unitLocked = !!m?.anyMoves;
  const minDecimals = unitLocked && m ? m.decimals : 0;
  const set = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const categories = useMaterialCategories();
  const issued = !!m && isIssuedCode(m.code, new Set(categories.data?.rows.map((c) => c.code)));
  const recoding = willRecode(m, classify, categories.data?.rows ?? []);
  const decimals = Number(form.decimals);
  const factor = parseQty(form.factor, decimals);
  const low = form.low.trim() ? parseQty(form.low, decimals) : null;
  const price = form.price.trim() ? parseYuan(form.price) : null;

  // 采购单位与库存单位相同时换算固定为 1（输入框显示 1、不可改）
  const same = form.purchaseUnit.trim() !== '' && form.purchaseUnit.trim() === form.inventoryUnit.trim();
  // 领用单位没动过就跟着库存单位；和库存单位一样换算是 1，和采购单位一样跟采购换算
  const issueUnit = (form.issueUnit ?? form.inventoryUnit).trim();
  const issueSame = !issueUnit || issueUnit === form.inventoryUnit.trim();
  const issueFixed = issueSame || issueUnit === form.purchaseUnit.trim();
  const issueFactor = issueSame ? 1000 : issueFixed ? factor : parseQty(form.issueFactor, decimals);
  const must = m ? undefined : <span className="text-[12px] font-semibold text-clay">必填</span>;

  const save = async (confirmSimilar = false) => {
    if (!form.name.trim()) return setError('请填写名称');
    if (!m && !classify.categoryId) return setError('请选小类：编码按小类自动编');
    if (m && !form.code.trim() && !recoding) return setError('请填写编码');
    if (m && (!form.inventoryUnit.trim() || !form.purchaseUnit.trim())) return setError('请填写库存单位和采购单位');
    if (m && !issueFactor) return setError('请填写领用换算');
    if (!same && form.factor.trim() && !factor) return setError(`换算数量格式不正确（最多 ${decimals} 位小数）`);
    if (!issueFixed && form.issueFactor.trim() && !issueFactor) return setError(`领用换算格式不正确（最多 ${decimals} 位小数）`);
    // 新建要填齐（店主 2026-12-26，@shared/material-rules）：和服务端、导入同一份规则，缺的一次说全。修改以前建的不拦
    const shelfLifeDays = form.expiryTracked && form.shelfLifeDays.trim() ? Number(form.shelfLifeDays) : null;
    const problems = m ? [] : skuProblems({ ...form, purchaseFactorMilli: same ? 1000 : factor, issueUnit, issueFactorMilli: issueFactor, expiryTracked: form.expiryTracked, shelfLifeDays });
    if (problems.length) return setError(problems.join('；'));
    if (!same && !factor) return setError(`换算数量格式不正确（最多 ${decimals} 位小数）`);
    if (form.low.trim() && low === null) return setError('提醒线格式不正确');
    const coverDays = form.coverDays.trim() ? Number(form.coverDays) : null;
    if (coverDays !== null && (!Number.isInteger(coverDays) || coverDays < 1 || coverDays > 90)) return setError('提醒天数要是 1 到 90 的整数');
    if (form.price.trim() && price === null) return setError('参考价格式不正确');
    const expiryRemindDays = form.expiryRemindDays.trim() ? Number(form.expiryRemindDays) : null;
    if (expiryRemindDays !== null && (!Number.isInteger(expiryRemindDays) || expiryRemindDays < 1 || expiryRemindDays > 365)) return setError('保质期提前提醒天数要是 1 到 365 的整数');
    if (form.weighed && decimals < 1) return setError('称重的物料按实际重量记，小数位至少 1 位（例如斤保留 2 位）');
    const body = {
      code: form.code.trim(),
      name: form.name.trim(),
      // 归了类的文字分类由服务端照小类写；还没归类的保持原来那段字
      category: m?.category ?? '',
      categoryId: classify.categoryId,
      manageMode: classify.manageMode || null,
      recode: classify.recode,
      confirmSimilar,
      specification: form.specification.trim(),
      location: form.location.trim(),
      barcode: form.barcode.trim(),
      inventoryUnit: form.inventoryUnit.trim(),
      decimals,
      purchaseUnit: form.purchaseUnit.trim(),
      purchaseFactorMilli: same ? 1000 : factor,
      brand: form.brand.trim(),
      // 没动过领用单位的老物料不带：保持原样
      ...(m && form.issueUnit === null ? {} : { issueUnit, issueFactorMilli: issueFactor }),
      refPriceCents: price,
      defaultSupplierId: Number(form.supplierId) || null,
      lowStockMilli: low,
      coverDays,
      counterUse: form.counterUse,
      weighed: form.weighed,
      expiryTracked: form.expiryTracked,
      shelfLifeDays: m && !form.expiryTracked && form.shelfLifeDays.trim() ? Number(form.shelfLifeDays) : shelfLifeDays,
      lowStockRemindAt: form.remindAt,
      expiryRemindDays,
      replenishMode: form.replenishMode,
      tracked: form.tracked,
      active: form.active,
      note: form.note.trim(),
    };
    setError(null);
    const r = await write.run<Material>({
      method: m ? 'PUT' : 'POST',
      url: m ? `/api/inventory/materials/${m.id}` : '/api/inventory/materials',
      body,
      summary: `${m ? '修改' : '新增'}「${body.name}」`,
    });
    if (r.status === 'error') {
      const found = similarOf(r.error);
      if (found) setSimilar(found);
      else setError(errorMessage(r.error));
      return;
    }
    setSimilar(null);
    // 没收到结果：窗口留着，上面能查回、原样重提；查到了照保存成功走（下面 onFound）
    if (r.status === 'uncertain') return;
    toast({ tone: 'success', title: m ? '已保存' : `已建好，编码 ${r.result.code}`, body: m && r.result.code !== m.code ? `${body.name}，编码换成 ${r.result.code}` : body.name });
    onSaved?.(r.result);
    onClose();
  };
  const found = async (id: number) => {
    await invalidate();
    try {
      onSaved?.(await api.get<Material>(`/api/inventory/materials/${id}`));
    } catch {
      /* 已经建好，只是这会儿取不回来：列表里照样看得到 */
    }
    onClose();
  };

  // 按需采购（迁移 161）：不提补货、不做低库存提醒，两个提醒填了也不用（留着，改回来还在）
  const onDemand = form.replenishMode === 'on_demand';
  return (
    <Dialog
      open={!!editing}
      onClose={onClose}
      width="max-w-2xl"
      title={m ? `编辑物料 · ${m.name}` : '新增物料'}
      description="相似名称、不同规格的物资请分开建档，不能直接合并比价。"
      footer={
        <>
          {/* 表单长，缺什么写在按钮上面：不用滚到底才看得见 */}
          {error && <Notice tone="error" title={error} className="w-full" />}
          <DialogActions onCancel={onClose} cancelVariant="secondary" keepCancel busy={saving} disabled={write.blocked} onConfirm={() => save()} confirmLabel="保存" />
        </>
      }
    >
      <ErpPendingPanel types={['material_save']} filter={(op) => op.staffId === session.staff.id} onFound={(_op, ref) => void found(ref.refId)} className="mb-3 space-y-2" />
      <div className="grid gap-4 sm:grid-cols-6">
        <Field label="名称" htmlFor="m-name" className="sm:col-span-6" aside={must}>
          <Input
            id="m-name"
            value={form.name}
            maxLength={40}
            onChange={(e) => {
              set({ name: e.target.value });
              setSimilar(null);
            }}
            data-autofocus
          />
        </Field>
        <ClassifyFields material={m} form={classify} onChange={(p) => setClassify((c) => ({ ...c, ...p }))} className="sm:col-span-3" />
        <Field
          label="编码"
          htmlFor="m-code"
          className="sm:col-span-3"
          hint={!m ? '空着就行，保存时按小类自动编' : recoding ? '跟着小类换，保存时自动编' : issued ? '系统按小类编的，换小类才会变' : '改了编码，旧编码照样搜得到'}
        >
          <Input
            id="m-code"
            value={recoding ? '' : form.code}
            maxLength={16}
            disabled={recoding || issued}
            onChange={(e) => set({ code: e.target.value })}
            placeholder={m && !recoding ? undefined : '自动编号'}
            className="num"
          />
        </Field>
        <Field label="规格" htmlFor="m-spec" className="sm:col-span-4" aside={must} hint="如 500ml × 24 瓶、均码独立包装；不限规格的写「通用」">
          <Input id="m-spec" value={form.specification} maxLength={80} onChange={(e) => set({ specification: e.target.value })} data-testid="material-spec" />
        </Field>
        <Field label="品牌（选填）" htmlFor="m-brand" className="sm:col-span-2">
          <Input id="m-brand" value={form.brand} maxLength={40} onChange={(e) => set({ brand: e.target.value })} data-testid="material-brand" />
        </Field>
        <Field label="库位" htmlFor="m-loc" className="sm:col-span-3" hint="放在仓库哪个架位，出入库台账导入时也会写">
          <Input id="m-loc" value={form.location} maxLength={20} onChange={(e) => set({ location: e.target.value })} placeholder="如 J-2" data-testid="material-location" />
        </Field>
        <Field label="对外条形码（选填）" htmlFor="m-barcode" className="sm:col-span-3" hint="商城等外部渠道用的条码，扫码枪对准这里扫一下即可；与上面的内部编码指同一样物料，两个都能搜">
          <Input
            id="m-barcode"
            value={form.barcode}
            maxLength={32}
            inputMode="text"
            onChange={(e) => set({ barcode: e.target.value.replace(/\s/g, '') })}
            onKeyDown={(e) => {
              // 扫码枪扫完会带一个回车：别把整张表单提交了
              if (e.key === 'Enter') e.preventDefault();
            }}
            placeholder="如 6901234567892"
            className="num"
            data-testid="material-barcode"
          />
        </Field>

        <div className="rounded-lg border border-line bg-paper-2/50 p-4 sm:col-span-6">
          <p className="mb-3 text-[13px] font-bold text-ink-2">单位与换算</p>
          <div className="grid gap-4 sm:grid-cols-4">
            <Field label="库存单位" htmlFor="m-unit" aside={must} hint={unitLocked ? '已有流水，不能修改' : '按实际可盘点的颗粒度'}>
              <Input id="m-unit" value={form.inventoryUnit} maxLength={8} disabled={unitLocked} onChange={(e) => set({ inventoryUnit: e.target.value })} placeholder="双 / 瓶 / 卷" />
            </Field>
            <Field label="小数位" htmlFor="m-dec" hint={unitLocked ? '已有流水，只能增加' : '称重类可用小数'}>
              <Select id="m-dec" value={form.decimals} onChange={(e) => set({ decimals: e.target.value })}>
                {['0', '1', '2', '3'].map((d) => (
                  <option key={d} value={d} disabled={Number(d) < minDecimals}>
                    {d === '0' ? '整数' : `${d} 位`}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="采购单位" htmlFor="m-punit" aside={must}>
              <Input id="m-punit" value={form.purchaseUnit} onChange={(e) => set({ purchaseUnit: e.target.value })} maxLength={8} placeholder="箱 / 提 / 桶" />
            </Field>
            <Field label={`1 ${form.purchaseUnit || '采购单位'} =`} htmlFor="m-factor" aside={must} hint={same ? '与库存单位相同' : form.inventoryUnit || '库存单位'}>
              <Input id="m-factor" value={same ? '1' : form.factor} disabled={same} inputMode="decimal" onChange={(e) => set({ factor: e.target.value })} className="num text-right" />
            </Field>
            <Field label="领用单位" htmlFor="m-iunit" aside={must} className="sm:col-span-2" hint="部门领的时候说的单位；和库存单位一样就不用改">
              <Input id="m-iunit" value={form.issueUnit ?? form.inventoryUnit} maxLength={8} onChange={(e) => set({ issueUnit: e.target.value })} data-testid="material-issue-unit" />
            </Field>
            <Field
              label="领用换算"
              htmlFor="m-ifactor"
              aside={must}
              className="sm:col-span-2"
              hint={issueSame ? '与库存单位相同' : issueFixed ? '与采购单位相同，跟采购换算' : `1 ${issueUnit} 合多少${form.inventoryUnit || '库存单位'}`}
            >
              <Input
                id="m-ifactor"
                value={issueSame ? '1' : issueFixed ? form.factor : form.issueFactor}
                disabled={issueFixed}
                inputMode="decimal"
                onChange={(e) => set({ issueFactor: e.target.value })}
                className="num text-right"
                data-testid="material-issue-factor"
              />
            </Field>
          </div>
          {factor && !same && (
            <p className="mt-2 text-[12.5px] font-semibold text-pine">{conversionText(form.purchaseUnit, factor, form.inventoryUnit)} · 换算随每张单据留存，以后改包装不会改写历史数量</p>
          )}
        </div>

        <MoneyField label={`参考价（元/${form.purchaseUnit || '采购单位'}）`} id="m-price" value={form.price} onValue={(v) => set({ price: v })} fieldClassName="sm:col-span-3" />
        <Field label="常用供应商" htmlFor="m-sup" className="sm:col-span-3">
          <SupplierSelect id="m-sup" value={form.supplierId} items={suppliers.data} onChange={(id) => set({ supplierId: id ? String(id) : '' })} emptyText="不指定" testId="material-supplier" />
        </Field>
        {/* 补货方式（迁移 161）在前：它管下面两个提醒用不用 */}
        <Field label="补货方式" className="sm:col-span-6" hint={REPLENISH_MODE_LABELS[form.replenishMode].hint}>
          <Segmented
            value={form.replenishMode}
            onChange={(v) => set({ replenishMode: v })}
            ariaLabel="补货方式"
            className="w-full"
            options={REPLENISH_MODES.map((v) => ({ value: v, label: REPLENISH_MODE_LABELS[v].title }))}
          />
        </Field>
        <TextField
          label="提醒天数"
          id="m-cover"
          value={form.coverDays}
          onValue={(v) => set({ coverDays: v.replace(/\D/g, '') })}
          inputMode="numeric"
          placeholder="不按天数"
          disabled={onDemand}
          className="num text-right"
          fieldClassName="sm:col-span-3"
          hint={onDemand ? '按需采购的不提醒' : '可用天数少于它时提醒：一般用品约 7 天，新鲜食材 1–2 天；按近期用量算，没有用量时用右边的固定数量'}
        />
        <Field
          label={
            <span className="flex items-center gap-1.5">
              低库存提醒线 <SimRule>人工设定</SimRule>
            </span>
          }
          htmlFor="m-low"
          className="sm:col-span-3"
          hint={onDemand ? '按需采购的不提醒' : `低于此数提醒（${form.inventoryUnit || '库存单位'}，只看总仓），留空不提醒`}
        >
          <Input id="m-low" value={form.low} inputMode="decimal" disabled={onDemand} onChange={(e) => set({ low: e.target.value })} className="num text-right" />
        </Field>
        <Field label="低库存提醒时间" htmlFor="m-remind-at" className="sm:col-span-3" hint="低于提醒线时什么时候提醒（8.3.16）：实时 = 一低就提醒；也可以每天固定一个时间。预警记录在「库存 → 预警」里">
          <span className="flex items-center gap-2">
            <Select
              id="m-remind-mode"
              value={form.remindAt ? 'daily' : 'realtime'}
              disabled={onDemand}
              onChange={(e) => set({ remindAt: e.target.value === 'daily' ? '09:00' : '' })}
              aria-label="提醒方式"
              data-testid="m-remind-mode"
            >
              <option value="realtime">实时</option>
              <option value="daily">每天固定时间</option>
            </Select>
            {form.remindAt && (
              <Input
                id="m-remind-at"
                type="time"
                fullWidth={false}
                value={form.remindAt}
                disabled={onDemand}
                onChange={(e) => set({ remindAt: e.target.value })}
                className="h-10 w-28"
                data-testid="m-remind-at"
              />
            )}
          </span>
        </Field>

        <div className="space-y-2.5 rounded-lg border border-line bg-paper-2/50 p-4 sm:col-span-6">
          <label className="flex items-start gap-2.5 text-[13px]">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-pine)]" checked={form.counterUse} onChange={(e) => set({ counterUse: e.target.checked })} />
            <span>
              <span className="font-bold">台面日耗品</span>
              <span className="block text-[12px] text-ink-3">
                放到部门台面给客人用的（牙刷、梳子、浴帽等）：领到部门即算耗用，部门小仓不留结存、月初盘点不用清点；总仓照常。改成台面日耗品前，各部门小仓里要先清零
              </span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[13px]">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--color-pine)]"
              checked={form.weighed}
              onChange={(e) => set(e.target.checked && Number(form.decimals) < 1 ? { weighed: true, decimals: '2' } : { weighed: e.target.checked })}
            />
            <span>
              <span className="font-bold">称重</span>
              <span className="block text-[12px] text-ink-3">按斤等计量的：按实际称重记数量（至少 1 位小数），收货可以比采购单多出称重容差（规则总表里调），货款按实收重量算</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 text-[13px]">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-[var(--color-pine)]"
              checked={form.expiryTracked}
              onChange={(e) => set({ expiryTracked: e.target.checked })}
              data-testid="m-expiry"
            />
            <span>
              <span className="font-bold">效期管理</span>
              <span className="block text-[12px] text-ink-3">食品、药品、化学品等：收货时填批号与到期日，库存「久未出库与快过期」里看快过期的批次（先进先出推算剩下的是哪几批）</span>
              {form.expiryTracked && (
                <span className="mt-1 flex items-center gap-1.5">
                  保质期
                  <Input fullWidth={false} inputMode="numeric" value={form.shelfLifeDays} onChange={(e) => set({ shelfLifeDays: e.target.value })} className="h-8 w-20" aria-label="保质期天数" />
                  天（{m ? '选填' : '必填'}：填了的收货时只填生产日期也行）
                </span>
              )}
              <span className="mt-1 flex flex-wrap items-center gap-1.5">
                到期前
                <Input
                  fullWidth={false}
                  inputMode="numeric"
                  value={form.expiryRemindDays}
                  onChange={(e) => set({ expiryRemindDays: e.target.value })}
                  className="h-8 w-20"
                  aria-label="保质期提前提醒天数"
                  placeholder="默认"
                  data-testid="m-expiry-remind-days"
                />
                天提醒（选填，空着按全店默认；没填有效期的批次不提醒）
              </span>
            </span>
          </label>
        </div>

        <Field label="纳入库存" className="sm:col-span-3" hint="候选物料只保留档案，不进入首轮库存">
          <Segmented
            value={form.tracked ? 'on' : 'off'}
            onChange={(v) => set({ tracked: v === 'on' })}
            className="w-full"
            options={[
              { value: 'on', label: '库存物料（管库存）' },
              { value: 'off', label: '候选（暂不管）', disabled: unitLocked },
            ]}
          />
        </Field>
        <Field label="状态" className="sm:col-span-3">
          <Segmented
            value={form.active ? 'on' : 'off'}
            onChange={(v) => set({ active: v === 'on' })}
            className="w-full"
            options={[
              { value: 'on', label: '启用' },
              { value: 'off', label: '停用' },
            ]}
          />
        </Field>
        <TextField label="备注" id="m-note" value={form.note} onValue={(v) => set({ note: v })} maxLength={200} fieldClassName="sm:col-span-6" />
        {similar && (
          <div className="sm:col-span-6">
            <SimilarNotice
              list={similar}
              action={
                <Button size="sm" variant="secondary" loading={saving} onClick={() => void save(true)} data-testid="material-similar-confirm">
                  不是同一样，照样新建
                </Button>
              }
            />
          </div>
        )}
        {/* 自定义字段（8.0.21）：单独保存，不动物料本身 */}
        {m && <CustomFieldsCard entity="material" entityId={m.id} bare className="border-t border-line pt-3 sm:col-span-6" />}
        {/* 商品图（2026-12-09 需求 1，从采购商城「物料主档」挪过来）：单独保存 */}
        {m && m.tracked && <MaterialImagesSection materialId={m.id} name={m.name} />}
      </div>
    </Dialog>
  );
}

function toForm(m: Material | null) {
  return {
    code: m?.code ?? '',
    name: m?.name ?? '',
    specification: m?.specification ?? '',
    location: m?.location ?? '',
    barcode: m?.barcode ?? '',
    inventoryUnit: m?.inventoryUnit ?? '',
    decimals: String(m?.decimals ?? 0),
    purchaseUnit: m?.purchaseUnit ?? '',
    factor: m ? formatQty(m.purchaseFactorMilli).replace(/,/g, '') : '',
    brand: m?.brand ?? '',
    /** null = 跟着库存单位 */
    issueUnit: m?.issueUnit && m.issueUnit !== m.inventoryUnit ? m.issueUnit : (null as string | null),
    issueFactor: m?.issueFactorMilli ? formatQty(m.issueFactorMilli).replace(/,/g, '') : '',
    price: m?.refPriceCents != null ? centsToInput(m.refPriceCents) : '',
    supplierId: m?.defaultSupplierId ? String(m.defaultSupplierId) : '',
    low: m?.lowStockMilli != null ? formatQty(m.lowStockMilli).replace(/,/g, '') : '',
    coverDays: m?.coverDays != null ? String(m.coverDays) : '',
    counterUse: m?.counterUse ?? false,
    weighed: m?.weighed ?? false,
    expiryTracked: m?.expiryTracked ?? false,
    shelfLifeDays: m?.shelfLifeDays != null ? String(m.shelfLifeDays) : '',
    remindAt: m?.lowStockRemindAt ?? '',
    expiryRemindDays: m?.expiryRemindDays != null ? String(m.expiryRemindDays) : '',
    replenishMode: (m?.replenishMode ?? 'auto') as ReplenishMode,
    tracked: m?.tracked ?? true,
    active: m?.active ?? true,
    note: m?.note ?? '',
  };
}

// ───────────────────────── 供应商 ─────────────────────────

/**
 * 供应商档案（店主 2026-12-11 两个视图合成一个，ES33）：原来商城那个视图的搜索、按状态筛、在架报价几条并进来，
 * 这家的报价与历史采购在对话框里看（能维护或审核报价的人才有）
 */
function Suppliers({ editable }: { editable: boolean }) {
  const suppliers = useSuppliers(true);
  const can = useCan();
  const session = useSession();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<SupplierFilter>('all');
  const quoteAccess = useShopQuoteAccess();
  const shopRows = useShopSupplierRows(quoteAccess);
  const shopById = useMemo(() => new Map((shopRows.data ?? []).map((r) => [r.id, r])), [shopRows.data]);
  // 列表只列在用的（店主 2026-12-13，LS13，#549）：默认「全部在用」，停用的在状态筛选「已停用」里单独看（supplierFilters.ts）
  const filtered = !!q.trim() || status !== 'all';
  const list = suppliersInView(suppliers.data ?? [], status, q);
  // 负责人（「审核」权限）没有维护档案的权限也能打开，看证照、准入或暂停（8.0.7 2.1）
  const openable = editable || can('inventory.approve') || can('payable.manage');
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  // 新增时有证照没登记上：转到建好的这家，直接展开「补登 / 换证」
  const [openLicenseForm, setOpenLicenseForm] = useState(false);
  // 批量准入（店主 2026-12-10）：负责人勾选待准入的一次准入
  const [batchOpen, setBatchOpen] = useState(false);
  const pendingCount = (suppliers.data ?? []).filter((s) => s.active && s.admission === 'pending').length;
  const supplierCustom = useCustomListValues(
    'supplier',
    (suppliers.data ?? []).map((s) => s.id),
  );
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchBox value={q} onChange={setQ} placeholder="名称 / 编码 / 联系人 / 供货品类" label="搜索供应商" testId="supplier-search" />
        <Select
          value={status}
          onChange={(e) => setStatus(e.target.value as SupplierFilter)}
          fullWidth={false}
          aria-label="按准入状态筛选"
          className="h-9 w-36 text-[13px]"
          disabled={!suppliers.data}
          data-testid="supplier-status-filter"
        >
          {SUPPLIER_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}（{(suppliers.data ?? []).filter(f.test).length}）
            </option>
          ))}
        </Select>
        <span className="flex-1" />
        {/* 按模板导入（需求 10）：主档由维护档案的人导，结算资料由应付岗导 */}
        {(editable || can('payable.manage')) && (
          <Link
            to="/inventory/suppliers/import"
            className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="supplier-import-link"
          >
            <Upload className="size-4" />
            按模板导入
          </Link>
        )}
        {can('inventory.approve') && pendingCount > 0 && (
          <Button size="sm" variant="secondary" icon={<ShieldCheck className="size-4" />} onClick={() => setBatchOpen(true)} data-testid="batch-admission-open">
            批量准入（待准入 {pendingCount}）
          </Button>
        )}
        {editable && (
          <Button size="sm" variant="primary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')}>
            新增供应商
          </Button>
        )}
      </div>
      <BatchAdmissionDialog open={batchOpen} onClose={() => setBatchOpen(false)} />
      {suppliers.isPending ? (
        <Skeleton className="h-48" />
      ) : suppliers.data?.length === 0 ? (
        <EmptyState art="leaf" title="还没有供应商" className="rounded-lg border border-dashed border-line-strong" />
      ) : list.length === 0 ? (
        <EmptyState
          art="search"
          title={filtered ? '没有符合条件的供应商' : '没有在用的供应商'}
          description={filtered ? '换个关键词或状态再找。' : '停用的在状态筛选「已停用」里看。'}
          className="rounded-lg border border-dashed border-line-strong"
          action={
            filtered ? (
              <Button
                size="sm"
                onClick={() => {
                  setQ('');
                  setStatus('all');
                }}
                data-testid="supplier-filter-clear"
              >
                清除筛选
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="grid gap-2.5 md:grid-cols-2 xl:grid-cols-3" data-testid="supplier-list">
          {list.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                disabled={!openable}
                onClick={() => setEditing(s)}
                className={cn('w-full rounded-lg border border-line bg-card px-4 py-3 text-left shadow-card transition-colors enabled:hover:border-line-strong', !s.active && 'opacity-55')}
              >
                <p className="flex items-center gap-2">
                  <span className="num text-[12px] font-semibold text-ink-3">{s.code}</span>
                  <span className="truncate text-[14px] font-bold">{s.name}</span>
                  {s.contracted ? <Badge tone="pine">签约{s.contractFiles ? ` · 合同 ${s.contractFiles} 份` : ''}</Badge> : <Badge>未签约</Badge>}
                  {s.settlement === 'cash' && <Badge tone="lake">现付</Badge>}
                  {s.settlement === 'credit' && s.reconcileCycle === 'batch' && <Badge tone="lake">按批次对账</Badge>}
                  {!s.active && <Badge>已停用</Badge>}
                  {s.isSynthetic && <Badge tone="ember">合成</Badge>}
                  <AdmissionBadges s={s} today={session.calendarToday} remindDays={session.rules.licenseRemindDays} />
                </p>
                <p className="mt-0.5 truncate text-[12.5px] text-ink-3">{[s.contact, s.phone].filter(Boolean).join(' · ') || '未填写联系人'}</p>
                {s.note && <p className="truncate text-[12px] text-ink-3">{s.note}</p>}
                <ShopQuoteLine row={shopById.get(s.id)} />
                <CustomFieldInline data={supplierCustom.data} id={s.id} />
              </button>
            </li>
          ))}
        </ul>
      )}
      <SupplierDialog
        editing={editing}
        readOnly={!editable}
        openLicenseForm={openLicenseForm}
        onClose={() => {
          setEditing(null);
          setOpenLicenseForm(false);
        }}
        onLicenseFailed={(s) => {
          setOpenLicenseForm(true);
          setEditing(s);
        }}
      />
    </>
  );
}

/** 列表上一家供应商在商城里的报价：在架几条 / 共几条（看得到报价的人才有） */
function ShopQuoteLine({ row }: { row: { id: number; activeSkuCount: number; totalSkuCount: number; avgLeadDays: number | null } | undefined }) {
  if (!row) return null;
  return (
    <p className="truncate text-[12px] text-ink-3" data-testid={`supplier-quotes-${row.id}`}>
      商城报价：{row.totalSkuCount ? `在架 ${row.activeSkuCount} / 共 ${row.totalSkuCount}` : '还没有'}
      {row.avgLeadDays !== null ? ` · 交期约 ${row.avgLeadDays} 天` : ''}
    </p>
  );
}

/**
 * 新增 / 打开一家供应商。店主 2026-12-10（docs/ERP_SUPPLY_1209.md 第 13 节）：证照由新增供应商的人在「新增」里一并填好，
 * 保存时先建供应商再逐张登记；打开已有的一家是管理与审批（准入与证照只读，补登、换证收起来）。
 * 新增时有证照没登记上（供应商已经建好）：onLicenseFailed 转到这家，展开「补登 / 换证」接着登记。
 */
function SupplierDialog({
  editing,
  readOnly,
  openLicenseForm,
  onClose,
  onLicenseFailed,
}: {
  editing: Supplier | 'new' | null;
  readOnly: boolean;
  openLicenseForm: boolean;
  onClose: () => void;
  onLicenseFailed: (created: Supplier) => void;
}) {
  const toast = useToast();
  const rules = useSession().rules;
  const invalidate = useInvalidateInventory();
  const purchaseRules = usePurchaseRules(!!editing);
  const quoteAccess = useShopQuoteAccess();
  const blank = {
    code: '',
    name: '',
    contact: '',
    phone: '',
    note: '',
    settlement: 'credit' as SupplierSettlement,
    reconcileCycle: 'monthly' as ReconcileCycle,
    defaultChannel: null as string | null,
    // 签约 / 未签约（8.0.1 采购组整改 08，CG08）：签约的可以上传合同 PDF
    contracted: false,
    active: true,
    // 入库资料与结算资料（需求 10，供应商入库模版）
    profile: profileForm(undefined),
  };
  const [form, setForm] = useState(blank);
  const [licenses, setLicenses] = useState<LicenseDraft[]>(() => [blankLicense(1)]);
  // 「补登 / 换证」里填了、还没点「登记证照」的：这里的「保存」不登记它，先拦下（店主 2026-12-27，照片选了却没登记上）
  const [licensePending, setLicensePending] = useState(false);
  const [last, setLast] = useState<typeof editing>(null);
  const { run, busy: saving, error, setError } = useRun();
  if (editing !== last) {
    setLast(editing);
    setForm(
      editing && editing !== 'new'
        ? {
            code: editing.code,
            name: editing.name,
            contact: editing.contact,
            phone: editing.phone,
            note: editing.note,
            settlement: editing.settlement,
            reconcileCycle: editing.reconcileCycle,
            defaultChannel: editing.defaultChannel ?? null,
            contracted: editing.contracted,
            active: editing.active,
            profile: profileForm(editing.profile),
          }
        : blank,
    );
    setLicenses([blankLicense(1)]);
    setLicensePending(false);
    setError(null);
  }
  const s = editing && editing !== 'new' ? editing : null;
  const save = async () => {
    if (!form.code.trim() || !form.name.trim()) return setError('请填写供应商编码和名称');
    if (s && licensePending) return setError('「补登 / 换证」里填的证照还没登记：先点「登记证照」，不登记就点「收起」，再保存');
    const checked = profilePayload(form.profile);
    if ('error' in checked) return setError(checked.error);
    const body = { ...form, profile: checked.profile };
    // 新增时填了的证照先在本机核对（没填的不登记；一张都不填也能存，只是准入不了）
    const filled = s ? [] : licenses.filter((d) => !licenseDraftEmpty(d));
    for (const [i, d] of filled.entries()) {
      const problem = licenseDraftProblem(d, rules.pdfMaxMb);
      if (problem) return setError(`第 ${i + 1} 张证照：${problem}`);
    }
    await run(async () => {
      if (s) await api.put(`/api/inventory/suppliers/${s.id}`, body);
      else {
        const list = await api.post<Supplier[]>('/api/inventory/suppliers', body);
        const created = list.find((x) => x.code === form.code.trim());
        if (!created && filled.length > 0) throw new Error('供应商已建好，但列表里没找到它，证照没有登记：请刷新后打开这家供应商，在「补登 / 换证」里登记');
        // 供应商建好了，再逐张登记证照；有一张没登记上就停下，转到这家接着补登（建好的供应商不会因为证照失败而不见）
        for (const d of created ? filled : []) {
          try {
            await registerLicense(created!.id, d, rules);
          } catch (e) {
            await invalidate();
            // 结果不确定（超时、断网、5xx）的这一张可能已经登记上了：先看列表，没有再登（同种类、号码、有效期的服务端不重复记）
            const uncertain = e instanceof UncertainError;
            toast({
              tone: uncertain ? 'info' : 'error',
              title: uncertain ? '供应商已建好，证照结果待确认' : '供应商已建好，证照没登记完',
              body: `${LICENSE_KIND_LABELS[d.kind]} ${d.licenseNo.trim()}：${errorMessage(e)}。${uncertain ? '先看「准入与证照」里有没有这张，没有再' : '请'}在「补登 / 换证」里接着登记（原样再登记不会多记）。`,
            });
            onLicenseFailed(created!);
            return;
          }
        }
      }
      await invalidate();
      toast({ tone: 'success', title: '供应商已保存', body: s ? undefined : filled.length ? `证照 ${filled.length} 张已登记，等负责人准入` : '还没有证照：准入前要补登营业执照' });
      onClose();
    });
  };
  return (
    <Dialog
      open={!!editing}
      onClose={onClose}
      title={s ? `${readOnly ? '' : '编辑供应商 · '}${s.name}` : '新增供应商'}
      footer={
        readOnly ? (
          <Button variant="secondary" onClick={onClose}>
            关闭
          </Button>
        ) : (
          <DialogActions onCancel={onClose} cancelVariant="secondary" keepCancel busy={saving} onConfirm={save} confirmLabel="保存" />
        )
      }
    >
      {readOnly && s ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <p className="text-[13px] text-ink-2 sm:col-span-3">
            <span className="num font-semibold">{s.code}</span> · {[s.contact, s.phone].filter(Boolean).join(' · ') || '未填写联系人'}
            {s.note ? ` · ${s.note}` : ''}
          </p>
          <SupplierProfileSummary profile={s.profile} />
          <AdmissionSection key={s.id} supplier={s} />
          <SupplierBankSection supplier={s} />
          {quoteAccess && <SupplierShopSection supplierId={s.id} onNavigate={onClose} />}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-3">
          <TextField label="编码" id="s-code" value={form.code} onValue={(v) => setForm({ ...form, code: v })} maxLength={16} data-autofocus />
          <TextField label="名称" id="s-name" value={form.name} onValue={(v) => setForm({ ...form, name: v })} maxLength={40} fieldClassName="sm:col-span-2" />
          <TextField label="联系人" id="s-contact" value={form.contact} onValue={(v) => setForm({ ...form, contact: v })} maxLength={40} />
          <TextField label="电话" id="s-phone" value={form.phone} onValue={(v) => setForm({ ...form, phone: v })} maxLength={32} fieldClassName="sm:col-span-2" />
          <Field label="备注" htmlFor="s-note" className="sm:col-span-3" hint="如 含税到货价、结算周期（待确认）">
            <Input id="s-note" value={form.note} maxLength={200} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </Field>
          <Field label="结算方式" className="sm:col-span-3" hint={SUPPLIER_SETTLEMENT_LABELS[form.settlement].hint}>
            <Segmented
              ariaLabel="结算方式"
              value={form.settlement}
              onChange={(v) => setForm({ ...form, settlement: v })}
              className="w-full"
              options={(['credit', 'cash'] as const).map((v) => ({ value: v, label: SUPPLIER_SETTLEMENT_LABELS[v].title }))}
            />
          </Field>
          {form.settlement === 'credit' && (
            <Field
              label="对账方式"
              className="sm:col-span-3"
              hint={form.reconcileCycle === 'batch' && s?.reconcileCycle !== 'batch' ? '按批次：每批货到后对一次账，只提醒今天以后的收货' : RECONCILE_CYCLE_LABELS[form.reconcileCycle].hint}
            >
              <Segmented
                ariaLabel="对账方式"
                value={form.reconcileCycle}
                onChange={(v) => setForm({ ...form, reconcileCycle: v })}
                className="w-full"
                options={RECONCILE_CYCLES.map((v) => ({ value: v, label: RECONCILE_CYCLE_LABELS[v].title }))}
              />
            </Field>
          )}
          <Field label="签约" className="sm:col-span-3" hint="签约的供应商可以上传合同 PDF（保存成签约以后在下面上传）">
            <Segmented
              ariaLabel="签约"
              value={form.contracted ? 'yes' : 'no'}
              onChange={(v) => setForm({ ...form, contracted: v === 'yes' })}
              className="w-full"
              options={[
                { value: 'yes', label: '签约' },
                { value: 'no', label: '未签约' },
              ]}
            />
          </Field>
          <Field label="默认采购途径" htmlFor="s-channel" className="sm:col-span-3" hint="新建这家的采购单时按它带出，可改；固定三类：网购、自采（现采/零采）、供应商">
            <Select id="s-channel" value={form.defaultChannel ?? ''} onChange={(e) => setForm({ ...form, defaultChannel: e.target.value || null })} data-testid="s-channel">
              <option value="">不设</option>
              {(purchaseRules.data?.channels ?? []).map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="状态" className="sm:col-span-3">
            <Segmented
              value={form.active ? 'on' : 'off'}
              onChange={(v) => setForm({ ...form, active: v === 'on' })}
              className="w-full"
              options={[
                { value: 'on', label: '启用' },
                { value: 'off', label: '停用' },
              ]}
            />
          </Field>
          <SupplierProfileFields value={form.profile} onChange={(profile) => setForm({ ...form, profile })} />
          {!s && <LicenseDraftsEditor drafts={licenses} onChange={setLicenses} disabled={saving} />}
          {error && <Notice tone="error" title={error} className="sm:col-span-3" />}
          {s && <AdmissionSection key={s.id} supplier={s} openForm={openLicenseForm} onDraftChange={setLicensePending} />}
          {!s && (
            <p className="text-[12.5px] text-ink-3 sm:col-span-3">
              新建的供应商是「待准入」：保存时上面的证照一并登记，负责人在供应商档案里看证照、点「准入」（经营规则里打开「采购单只能给已准入的供应商」以后，没准入的不能下采购单）。
            </p>
          )}
          {s && <ContractFiles supplier={s} pendingContracted={form.contracted} />}
          {/* 收款账户（8.0.21 安全审查后补）：应付岗单独改、另一人复核，不随上面的「保存」 */}
          {s && <SupplierBankSection supplier={s} />}
          {/* 这家的商城报价与历史采购（ES33，原来商城那个视图的详情） */}
          {s && quoteAccess && <SupplierShopSection supplierId={s.id} onNavigate={onClose} />}
          {/* 自定义字段（8.0.21）：单独保存，不动供应商本身 */}
          {s && <CustomFieldsCard entity="supplier" entityId={s.id} bare readOnly={readOnly} className="border-t border-line pt-3 sm:col-span-3" />}
        </div>
      )}
    </Dialog>
  );
}

/** 签约供应商的合同 PDF（8.0.1，CG08）：可以传多份、下载、撤下（撤下保留记录）；同一份文件不重复挂 */
function ContractFiles({ supplier, pendingContracted }: { supplier: Supplier; pendingContracted: boolean }) {
  const rules = useSession().rules;
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidate = useInvalidateInventory();
  const key = ['inv', 'supplier-contracts', supplier.id] as const;
  const files = useQuery({ queryKey: key, queryFn: () => api.get<SupplierContractFile[]>(`/api/inventory/suppliers/${supplier.id}/contract-files`) });
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const manage = can('inventory.master');
  const set = async (next: SupplierContractFile[]) => {
    qc.setQueryData(key, next);
    await invalidate();
  };
  const upload = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    if (file.type && file.type !== 'application/pdf') return setError('只能上传 PDF 文件');
    if (file.size > pdfMaxBytes(rules)) return setError(`文件不能超过 ${rules.pdfMaxMb} MB`);
    setBusy('upload');
    try {
      const name = file.name.replace(/\.pdf$/i, '').slice(0, 80) || '合同';
      const next = await api.post<SupplierContractFile[]>(
        `/api/inventory/suppliers/${supplier.id}/contract-files`,
        { name, mime: 'application/pdf', data: await fileBase64(file) },
        { timeoutMs: 60_000 },
      );
      await set(next);
      toast({ tone: 'success', title: '合同已上传', body: name });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };
  const remove = async (f: SupplierContractFile) => {
    setBusy(`remove-${f.id}`);
    setError(null);
    try {
      await set(await api.post<SupplierContractFile[]>(`/api/inventory/supplier-contract-files/${f.id}/remove`, {}));
      toast({ tone: 'success', title: '合同已撤下', body: `${f.name}（记录保留）` });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="space-y-2 rounded-lg border border-line p-3 sm:col-span-3" data-testid="supplier-contracts">
      <div className="flex flex-wrap items-center gap-2">
        <FileText className="size-4 text-ink-3" />
        <span className="text-[13.5px] font-bold">合同 PDF</span>
        {!supplier.contracted && <span className="text-[12.5px] text-ink-3">{pendingContracted ? '保存成签约以后可以上传' : '未签约的供应商不能上传合同'}</span>}
        {supplier.contracted && manage && (
          <>
            <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => void upload(e.target.files?.[0])} data-testid="supplier-contract-file" />
            <Button size="sm" variant="secondary" className="ml-auto" icon={<Upload className="size-4" />} loading={busy === 'upload'} onClick={() => input.current?.click()}>
              上传合同（PDF，≤ 10 MB）
            </Button>
          </>
        )}
      </div>
      {files.data && files.data.length > 0 ? (
        <ul className="divide-y divide-line/70 rounded-md border border-line">
          {files.data.map((f) => (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13px]" data-testid={`supplier-contract-${f.id}`}>
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate font-semibold text-lake hover:underline">
                {f.name}.pdf
              </a>
              <span className="num text-[12px] text-ink-3">
                {(f.sizeBytes / 1024).toFixed(f.sizeBytes < 102_400 ? 1 : 0)} KB · {f.uploadedByName} · {formatDateTime(f.uploadedAt)}
              </span>
              {manage && (
                <Button size="sm" variant="ghost" loading={busy === `remove-${f.id}`} onClick={() => void remove(f)}>
                  撤下
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        supplier.contracted && <p className="text-[12.5px] text-ink-3">还没有上传合同</p>
      )}
      {error && <Notice tone="error" title={error} />}
    </section>
  );
}
