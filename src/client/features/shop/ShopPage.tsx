// 采购商城（8.1.32，店主 2026-11-24：商城模块并进柚子，docs/MALL_V8132.md）。地址 /erp/shop/…：
//   · 首页（目录）/erp/shop：按门店（业态）看能采购的物料，分类、搜索；每样物料写最低含税价与几家可选
//   · 比价 /erp/shop/item/<物料>：这样物料所有供应商的报价，能买的可以填数量加进清单（不低于起订量）；
//     这家门店现在没有能下单报价的物品按物品下单（不指定供应商、没有价，提交后先核库：有货领用、没货平替、都没有再采购，ES38）
//   · 清单 /erp/shop/cart → 提交 /erp/shop/checkout：业务信息一起填，生成一张采购需求单（来源「商城」）
//   · 自主申请 /erp/shop/custom：物品资料里没有的（没录入的），写名称、规格、数量、理由
//   · 我的采购需求 /erp/shop/mine（与 /erp/shop/mine/<单>）；需求池 /erp/shop/pool（采购、库管）；部门只管下单，采购收到单以后核库（ES39）；SKU 维护 /erp/shop/skus（采购；
//     店主 2026-12-10 起进得去信息管理的跳到 /erp/info?view=quotes，SKU 维护的「供应商报价」）
// 清单存在本机（每个账号一份）；提交时服务端按 SKU 重新核对价格版本、能不能买、起订量。
// 提交带操作编号：先在本机记下这一笔再发，结果不确定时可以原样重提、查回或确认作废（AGENTS.md「结果待确认」）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ChevronDown, ClipboardList, Download, Eye, LayoutDashboard, PencilLine, Search, ShoppingCart, Store as StoreIcon, Warehouse, X } from 'lucide-react';
import { formatYuan } from '@shared/money';
import { PRICE_HIDDEN_TEXT } from '@shared/request-prices';
import { formatQty, parseQty } from '@shared/quantity';
import { MALL_GROUP_LABELS, MALL_REQUEST_GROUPS, type MallRequest, type MallRequestBrief, type MallRequestGroup } from '@shared/mall';
import { MATERIAL_ARCHIVE_PATH, SKU_ADMIN_PATH, SUPPLIER_ARCHIVE_PATH } from '@shared/erp';
import { MALL_CUSTOM_KIND_LABELS, PRIORITY_LABELS, REQUEST_PRIORITIES, type RequestPriority } from '@shared/requests';
import {
  buildCompareOffers,
  catalogCardSummary,
  customPrefillOf,
  addMaterialCartLine,
  formatTaxRate,
  normalizeShopCart,
  resolveCompareQtyMilli,
  shopCartCount,
  SHOP_BLOCK_LABELS,
  SHOP_CATALOG_PAGE,
  SHOP_COMPARE_BLOCK_LABELS,
  type ShopCart,
  type ShopCatalog,
  type ShopItem,
  type ShopOffer,
  type ShopOverview,
} from '@shared/shop';
import { api } from '../../lib/api';
import { useErpRecorded } from '../../lib/erpPending';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { lazyPage } from '../../lib/lazyPage';
import { useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Select, Skeleton } from '../../components/ui';
import { ErpPage } from '../erp/ErpHome';
import { PriorityDot } from '../requests/parts';
import { emptyHeader, headerBody, HeaderFields, headerMissingFields, MissingDeptNotice, RoutePreviewCard, type HeaderForm, type HeaderRequiredKey } from './ShopRequestForm';
import { ShopCartView } from './ShopCartView';
import { ProductGallery, ProductImage } from './ProductImage';
import { useCustomDraft } from './ShopDraft';
import { CustomItemFields, customItemBody, customItemProblem, emptyCustomItem } from './ShopPilot';
import { SkuAdmin } from './SkuAdmin';
import { useInfoArchives } from './useInfoArchives';
import { SUBSTITUTE_URL_RE } from './ShopStock';
import { DISPLAY_TONE, RequestDetail } from './ShopRequestDetail';
import { RowOptions, ValueOptions } from '../inventory/formParts';
import { usePickGroups } from '../../lib/pickGroups';
import { useErpSubmit } from '../inventory/useErpSubmit';
import { ShopCategoryDialog, ShopCategorySidebar, ShopCategoryToolbar } from './ShopCategoryNav';
import { buildShopIndex, filterShopCatalog, majorLabel, parseLegacyCategory, type ShopCategoryScope } from './shopCatalogFilter';

const ShopComparePage = lazyPage(() => import('./ShopComparePage').then((m) => m.ShopComparePage));
const ShopSuppliersPage = lazyPage(() => import('./ShopMasterPages').then((m) => m.ShopSuppliersPage));
const ShopOverviewPage = lazyPage(() => import('./ShopOverviewPage').then((m) => m.ShopOverviewPage));
const ShopCheckoutView = lazyPage(() => import('./ShopCheckoutView').then((m) => m.ShopCheckoutView));

const BASE = '/erp/shop';
const SUBMIT_URL = '/api/erp/shop/requests';
/** 按原单再提（8.2.38）的提交地址：结果待确认的同样在上方查回、原样重提或作废（Codex 审查 #86） */
const REORDER_URL_RE = /^\/api\/erp\/shop\/requests\/\d+\/reorder$/;
const CATALOG_RESTORE_KEY = 'yuzu.shop.catalogRestore';
const SIDEBAR_COLLAPSED_KEY = 'yuzu.shop.sidebarCollapsed';
const catalogKey = (storeId: number | null) => ['shop', 'catalog', storeId] as const;

// ───────────────────────── 本机的清单与待确认的提交 ─────────────────────────

type Cart = ShopCart;
const memory: Record<string, string> = {};
const store = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return memory[key] ?? null;
    }
  },
  set(key: string, value: string | null): boolean {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
      return true;
    } catch {
      if (value === null) delete memory[key];
      else memory[key] = value;
      return false;
    }
  },
};

function useCart() {
  const session = useSession();
  const key = `yuzu.shop.cart.${session.staff.id}`;
  const [cart, setCartState] = useState<Cart>(() => {
    try {
      // 旧版本存的清单没有按物品下单的行（ES38）：读出来补成空的
      return normalizeShopCart(JSON.parse(store.get(key) ?? ''));
    } catch {
      return normalizeShopCart(null);
    }
  });
  const setCart = (next: Cart) => {
    store.set(key, JSON.stringify(next));
    setCartState(next);
  };
  return { cart, setCart };
}

/** 旧地址「物料主档」：没有「查看库存」的人进不了信息管理，说一声去哪、找谁开，不悄悄跳走 */
function MaterialsMoved() {
  return (
    <Notice tone="info" title="物料档案并进了「信息管理 → SKU 维护」" data-testid="shop-materials-moved">
      采购商城原来的「物料主档」与库存的物料档案合成一份（2026-12-09），在 ERP「信息管理 → SKU 维护」的物品资料里；那里要「查看库存」权限，需要的话请店长在岗位权限里打开。
    </Notice>
  );
}

// ───────────────────────── 外壳 ─────────────────────────

export function ShopPage() {
  const params = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const session = useSession();
  const path = (params['*'] ?? '').replace(/\/+$/, '');
  const rawUrlStore = searchParams.get('storeId');
  const urlStoreId = rawUrlStore && /^[1-9]\d*$/.test(rawUrlStore) ? Number(rawUrlStore) : null;
  const [storeId, setStoreId] = useState<number | null>(null);
  // URL 显式指定了 storeId（比价页分享/浏览器后退）时以 URL 为准，避免被此前目录页切换的本地状态覆盖
  const activeStoreId = urlStoreId ?? storeId;
  const pickStore = (next: number) => {
    setStoreId(next);
    if (searchParams.has('storeId')) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('storeId', String(next));
      setSearchParams(nextParams, { replace: true });
    }
  };
  const q = useQuery({ queryKey: catalogKey(activeStoreId), queryFn: () => api.get<ShopCatalog>(`/api/erp/shop/catalog${activeStoreId ? `?storeId=${activeStoreId}` : ''}`) });
  const qc = useQueryClient();
  const { cart, setCart } = useCart();
  const count = shopCartCount(cart);
  const c = q.data;
  // 地址栏显式带了已核验的 storeId（例如从比价页进入清单）时同步进持久门店状态，后续跳结算/目录不回退
  useEffect(() => {
    if (urlStoreId !== null && c && c.storeId === urlStoreId) setStoreId(urlStoreId);
  }, [urlStoreId, c]);
  const canAdminView = !!c && (c.me.canManageSku || c.me.canApproveSku);
  const canInfo = useInfoArchives();
  const overviewQ = useQuery({
    queryKey: ['shop', 'overview'],
    queryFn: () => api.get<ShopOverview>('/api/erp/shop/overview'),
    enabled: canAdminView,
  });
  const todoCount = overviewQ.data?.counts.totalTodos ?? 0;
  const tabs: { to: string; label: string; icon: ReactNode; show: boolean; badge?: number; testId?: string }[] = [
    { to: BASE, label: '商城', icon: <StoreIcon className="size-4" />, show: true },
    { to: `${BASE}/cart`, label: `采购清单${count ? `（${count}）` : ''}`, icon: <ShoppingCart className="size-4" />, show: true },
    { to: `${BASE}/custom`, label: '自主申请', icon: <PencilLine className="size-4" />, show: true },
    { to: `${BASE}/mine`, label: '我的采购需求', icon: <ClipboardList className="size-4" />, show: true },
    { to: `${BASE}/pool`, label: '需求池', icon: <Warehouse className="size-4" />, show: !!c?.me.canPool },
    { to: `${BASE}/overview`, label: '后台总览', icon: <LayoutDashboard className="size-4" />, show: canAdminView, badge: todoCount, testId: 'shop-tab-overview' },
    // SKU 维护（店主 2026-12-10 收进「信息管理」，docs/ERP_SUPPLY_1209.md 第 13 节）：进得去信息管理的去那里，商城里不再有这个页签；
    // 进不去的（只有采购或 SKU 审核权限、没有「查看库存」，或 ERP 关着信息管理）照旧在商城里维护
    { to: `${BASE}/skus`, label: 'SKU 维护', icon: <Warehouse className="size-4" />, show: canAdminView && !canInfo },
  ];
  const active = (to: string) => (to === BASE ? path === '' || path.startsWith('item') || path.startsWith('compare') : `${BASE}/${path}`.startsWith(to));
  const nav = (
    <nav
      aria-label="采购商城"
      className="scroll-thin mb-4 flex gap-1 overflow-x-auto rounded-full bg-card/70 p-1 ring-1 ring-line/60 shadow-[0_8px_24px_-18px_rgb(28_35_31/0.35)] backdrop-blur-xl"
      data-testid="shop-tabs"
    >
      {tabs
        .filter((t) => t.show)
        .map((t) => (
          <Link
            key={t.to}
            to={t.to}
            data-testid={t.testId}
            className={cn(
              'tap relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold whitespace-nowrap transition',
              active(t.to) ? 'bg-ink text-paper shadow-[0_6px_16px_-8px_rgb(28_35_31/0.6)]' : 'text-ink-2 hover:bg-paper-2/70 hover:text-ink',
            )}
          >
            {t.icon}
            {t.label}
            {t.badge !== undefined && t.badge > 0 && (
              <span
                className={cn('inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-[12.5px] leading-5 font-bold', active(t.to) ? 'bg-paper text-pine' : 'bg-clay text-paper')}
                data-testid="shop-todo-badge"
              >
                {t.badge}
              </span>
            )}
          </Link>
        ))}
    </nav>
  );
  const compareSlug = path.startsWith('compare/') ? (path.slice(8).split('/')[0] ?? '') : '';
  const compareMaterialId = /^[1-9]\d*$/.test(compareSlug) ? Number(compareSlug) : 0;
  const updatedAt = q.dataUpdatedAt ? new Date(q.dataUpdatedAt).toISOString() : new Date().toISOString();
  let body: ReactNode;
  if (path.startsWith('compare/')) {
    body = <ShopComparePage materialId={compareMaterialId} storeId={activeStoreId} cart={cart} setCart={setCart} onSyncStore={setStoreId} />;
  } else if (q.isPending) body = <Skeleton className="h-80" />;
  else if (q.error) body = <LoadFailed title="商城没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;
  else if (path === '') body = <Home c={q.data} setStore={pickStore} updatedAt={updatedAt} cart={cart} setCart={setCart} />;
  else if (path.startsWith('item/')) body = <ItemPage c={q.data} materialId={Number(path.slice(5))} cart={cart} setCart={setCart} />;
  else if (path === 'cart') body = <ShopCartView c={q.data} cart={cart} setCart={setCart} />;
  else if (path === 'checkout') body = <Checkout c={q.data} cart={cart} setCart={setCart} />;
  else if (path === 'custom') body = <CustomForm c={q.data} />;
  else if (path === 'mine' || path === 'pool') body = <RequestList scope={path} />;
  else if (path.startsWith('mine/') || path.startsWith('pool/')) body = <RequestDetail id={Number(path.split('/')[1])} cart={cart} setCart={setCart} c={q.data} />;
  else if (path === 'overview') body = canAdminView ? <ShopOverviewPage catalog={q.data} /> : <Navigate to={BASE} replace />;
  else if (path === 'skus') body = canInfo ? <Navigate to={SKU_ADMIN_PATH} replace /> : <SkuAdmin catalog={q.data} />;
  // 供应商档案（8.1.50）：2026-12-09《ERP 供应链模块优化》需求 4 并进「信息管理 → 供应商档案」；2026-12-11（ES33）那里只留一个视图
  else if (path === 'suppliers') body = canInfo ? <Navigate to={SUPPLIER_ARCHIVE_PATH} replace /> : canAdminView ? <ShopSuppliersPage catalog={q.data} /> : <Navigate to={BASE} replace />;
  // 物料主档（8.1.50）：店主 2026-12-09《ERP 供应链模块优化》需求 1 与库存的物料档案去重，只留物料档案一份（商品图、批量改分类也挪过去了）
  else if (path === 'materials') body = canInfo ? <Navigate to={MATERIAL_ARCHIVE_PATH} replace /> : canAdminView ? <MaterialsMoved /> : <Navigate to={BASE} replace />;
  else body = <Navigate to={BASE} replace />;
  return (
    <ErpPage
      title="采购商城"
      description="选品比价、加清单、提采购需求；已录入的物品没有报价、仓库没货也能直接下单（先核库：有货领用，没货推荐平替，都没有再采购），没录入的才走自主申请。提交后就是一张采购需求单，主管确认、核库、采购审核照常办。"
    >
      {nav}
      {/* 结果待确认的提交：与 ERP 其他单据同一套（本机先存、读回核对再发；查回、原样重提、确认作废） */}
      <ErpPendingPanel
        types={['purchase_request']}
        // 本机的登记是整个浏览器共用的：只认这个账号自己提的（换人登录不会替别人查回、清别人的清单，Codex 审查）
        filter={(op) => (op.url === SUBMIT_URL || REORDER_URL_RE.test(op.url)) && op.staffId === session.staff.id}
        onFound={(op, ref) => {
          // 查回或原样重提确认已经登记：清单里这一笔买过的行拿掉（之后又加的留着），免得再提一次重复下单（Codex 审查）
          const body = op.body as { kind?: string; lines?: ({ skuId: number } | { materialId: number })[] };
          if (body.kind === 'catalog' && body.lines) {
            const done = new Set(body.lines.flatMap((l) => ('skuId' in l ? [l.skuId] : [])));
            const doneMaterials = new Set(body.lines.flatMap((l) => ('materialId' in l ? [l.materialId] : [])));
            setCart({ ...cart, lines: cart.lines.filter((l) => !done.has(l.skuId)), materialLines: cart.materialLines.filter((l) => !doneMaterials.has(l.materialId)) });
          }
          // 按原单再提的：查到的就是新提的那张单
          navigate(`${BASE}/mine/${ref.refId}`);
        }}
        className="mb-4"
      />
      <ErpPendingPanel
        types={['shop_master', 'mall_quote', 'mall_resubmit', 'mall_quote_act', 'mall_terminate', 'request_stock']}
        // request_stock 只认商城里答复平替的那一类（ES38）；采购、库管核库在 ERP 需求单页处理
        filter={(op) => op.staffId === session.staff.id && (op.type !== 'request_stock' || SUBSTITUTE_URL_RE.test(op.url))}
        onFound={() => void qc.invalidateQueries({ queryKey: ['shop'] })}
        className="mb-4"
      />
      {body}
      {/* 浮在右下角的清单（玻璃质感）：逛的时候随时看得到加了几样；提醒在页面上方，不挡它 */}
      {count > 0 && (path === '' || path.startsWith('item/')) && (
        <Link
          to={`${BASE}/cart`}
          className="tap fixed right-5 bottom-5 z-30 inline-flex h-12 items-center gap-2 rounded-full bg-ink/85 pr-5 pl-4 text-[14px] font-semibold text-paper shadow-[0_18px_40px_-14px_rgb(28_35_31/0.7)] ring-1 ring-white/15 backdrop-blur-xl hover:bg-ink"
          data-testid="shop-fab-cart"
        >
          <ShoppingCart className="size-[18px]" />
          采购清单
          <span className="inline-flex min-w-6 items-center justify-center rounded-full bg-yuzu px-1.5 text-[12.5px] leading-6 font-bold text-on-bright">{count}</span>
        </Link>
      )}
    </ErpPage>
  );
}

// ───────────────────────── 目录 ─────────────────────────

interface CatalogSavedState {
  /** 新版大类 / 小类定位；同时保留对旧版扁平 cat 的读取兼容 */
  scope?: ShopCategoryScope;
  cat?: string | null;
  onlyQuoted?: boolean;
  kw: string;
  scrollTop: number;
  winY: number;
  /** 当时排出来几张卡（往下翻接着排的）：回来时排到这么多，滚动位置才对得上 */
  shown?: number;
}

function readSavedCatalog(): CatalogSavedState | null {
  try {
    const raw = sessionStorage.getItem(CATALOG_RESTORE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(CATALOG_RESTORE_KEY);
    return JSON.parse(raw) as CatalogSavedState;
  } catch {
    return null;
  }
}

function Home({ c, setStore, updatedAt, cart, setCart }: { c: ShopCatalog; setStore: (id: number) => void; updatedAt: string; cart: Cart; setCart: (c: Cart) => void }) {
  const location = useLocation();
  const toast = useToast();
  // 没有能下单报价的物品（ES38）：卡片上直接按物品加 1 个采购单位，数量在清单里改
  const addByMaterial = (i: ShopItem) => {
    const r = addMaterialCartLine(cart, { id: i.material.id, skuIds: i.offers.map((o) => o.skuId) }, 1000, c.storeId);
    if (r.kind === 'has_offer_line') {
      toast({ tone: 'info', title: `「${i.material.name}」已经按供应商报价加在清单里了`, body: '到清单里改那一行的数量' });
      return;
    }
    setCart(r.cart);
    toast({ tone: 'success', title: `已加入采购清单（${formatQty(r.qtyMilli)} ${i.material.unit}）`, body: '不指定供应商：提交后先核库，有货领用、没货推荐平替；数量在清单里改' });
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const restored = useRef<CatalogSavedState | null>(null);
  if (restored.current === null && ((location.state as { restoreCatalog?: boolean } | null)?.restoreCatalog || typeof window !== 'undefined')) {
    const saved = readSavedCatalog();
    if (saved) restored.current = saved;
  }
  const [scope, setScopeRaw] = useState<ShopCategoryScope>(() => {
    const saved = restored.current;
    if (!saved) return null;
    return saved.scope !== undefined ? saved.scope : parseLegacyCategory(saved.cat);
  });
  const [onlyQuoted, setOnlyQuotedRaw] = useState<boolean>(() => !!restored.current?.onlyQuoted);
  const [kw, setKwRaw] = useState(() => restored.current?.kw ?? '');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => store.get(SIDEBAR_COLLAPSED_KEY) === '1');
  const [expandedMajors, setExpandedMajors] = useState<Set<string>>(() => new Set(scope ? [scope.major] : []));
  const [catDialogOpen, setCatDialogOpen] = useState(false);
  // 物品资料都进商城以后（ES37）几千样：先排一页，往下翻到底再接着排；换分类、搜索从第一页排
  const [shown, setShown] = useState(() => Math.max(SHOP_CATALOG_PAGE, restored.current?.shown ?? 0));
  const selectScope = (next: ShopCategoryScope) => {
    setScopeRaw(next);
    setShown(SHOP_CATALOG_PAGE);
    if (next) {
      setExpandedMajors((prev) => {
        if (prev.has(next.major)) return prev;
        const copy = new Set(prev);
        copy.add(next.major);
        return copy;
      });
    }
  };
  const toggleMajorExpanded = (major: string) => {
    setExpandedMajors((prev) => {
      const copy = new Set(prev);
      if (copy.has(major)) copy.delete(major);
      else copy.add(major);
      return copy;
    });
  };
  const setCollapsed = (next: boolean) => {
    store.set(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
    setSidebarCollapsed(next);
  };
  const setKw = (v: string) => (setKwRaw(v), setShown(SHOP_CATALOG_PAGE));
  const toggleOnlyQuoted = () => (setOnlyQuotedRaw((v) => !v), setShown(SHOP_CATALOG_PAGE));
  const resetFilters = () => {
    setScopeRaw(null);
    setOnlyQuotedRaw(false);
    setKwRaw('');
    setShown(SHOP_CATALOG_PAGE);
  };
  const [previewItem, setPreviewItem] = useState<ShopItem | null>(null);

  // 返回商品列表时恢复进入比价页前的滚动位置（ERP 主内容区在 <main> 里滚动，同时兼容窗口滚动）
  useEffect(() => {
    const target = restored.current;
    if (!target) return;
    restored.current = null;
    requestAnimationFrame(() => {
      const scroller = rootRef.current?.closest('main');
      if (scroller && target.scrollTop > 0) scroller.scrollTop = target.scrollTop;
      if (target.winY > 0) window.scrollTo(0, target.winY);
    });
  }, []);

  const rememberPosition = () => {
    try {
      const scroller = rootRef.current?.closest('main');
      const payload: CatalogSavedState = { scope: filtered.effectiveScope, onlyQuoted, kw, scrollTop: scroller?.scrollTop ?? 0, winY: window.scrollY, shown };
      sessionStorage.setItem(CATALOG_RESTORE_KEY, JSON.stringify(payload));
    } catch {
      // 隐私模式无法写 sessionStorage 时静默降级
    }
  };

  // 与 ERP 其他选物料处共用统一大小类（按 material_categories 编码排序并补条码/旧编码），取不到时自动按物料自身分类兜底
  const groupsQ = usePickGroups('materials');
  const index = useMemo(() => buildShopIndex(c.items, groupsQ.data), [c.items, groupsQ.data]);
  const filtered = useMemo(() => filterShopCatalog(index, { scope, kw, onlyQuoted }), [index, scope, kw, onlyQuoted]);
  const visible = filtered.entries.slice(0, shown);
  const more = filtered.entries.length - visible.length;
  const moreRef = useRef<HTMLDivElement>(null);
  // 底下那一条进了屏幕（提前 800 像素）就接着排；排完还在屏幕里的，换一个观察者马上再排一页
  useEffect(() => {
    const el = moreRef.current;
    if (!el || more <= 0 || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setShown((n) => n + SHOP_CATALOG_PAGE), { rootMargin: '800px' });
    io.observe(el);
    return () => io.disconnect();
  }, [shown, more]);
  const orderable = useMemo(() => c.items.filter((i) => i.purchasable > 0).length, [c.items]);
  const hasFilter = !!(filtered.effectiveScope || onlyQuoted || kw.trim());

  const previewCompare = useMemo(() => {
    if (!previewItem) return null;
    const def = resolveCompareQtyMilli(previewItem, null);
    return buildCompareOffers(c, previewItem.material.id, def.qtyMilli, updatedAt);
  }, [c, previewItem, updatedAt]);

  // FR-10 员工侧一次性引导提示（本会话关闭后不再弹出）
  const [dismissed, setDismissed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(sessionStorage.getItem('yuzu.shop.dismissedNudges') ?? '{}') as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const dismissNudge = (key: string) => {
    const next = { ...dismissed, [key]: true };
    setDismissed(next);
    try {
      sessionStorage.setItem('yuzu.shop.dismissedNudges', JSON.stringify(next));
    } catch {
      // 隐私模式无法写 sessionStorage 时仅内存中关闭
    }
  };
  const showMissingDeptNudge = !c.me.departmentId && !c.me.canPickDepartment && !dismissed.missing_dept;
  const noOffersKey = `no_offers_${c.storeId}`;
  const showNoOffersNudge = c.items.every((i) => i.purchasable === 0) && !dismissed[noOffersKey];

  return (
    <div ref={rootRef} className="space-y-4" data-testid="shop-home">
      {showMissingDeptNudge && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-yuzu-deep/30 bg-yuzu-soft/50 px-3.5 py-2.5 text-[13px] text-ink" data-testid="shop-nudge-missing-dept">
          <MissingDeptNotice testId="shop-nudge-missing-dept-text" />
          <button type="button" onClick={() => dismissNudge('missing_dept')} className="tap relative shrink-0 text-ink-3 hover:text-ink" aria-label="关闭提示">
            <X className="size-4" />
          </button>
        </div>
      )}
      {showNoOffersNudge && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-line bg-paper-2 px-3.5 py-2.5 text-[13px] text-ink-2" data-testid="shop-nudge-no-offers">
          <span>
            当前门店暂无可直接下单的在架报价：已录入的物品照样能「加入清单」按物品下单（先核库，有货领用、没货推荐平替）；物品资料里没有的
            <Link to={`${BASE}/custom`} className="ml-1 font-semibold text-pine hover:underline">
              发起自主申请 →
            </Link>
          </span>
          <button type="button" onClick={() => dismissNudge(noOffersKey)} className="tap relative shrink-0 text-ink-3 hover:text-ink" aria-label="关闭提示">
            <X className="size-4" />
          </button>
        </div>
      )}
      {/* 首屏（8.1.50，店主：淘宝、得物那样逛高级电商的感觉）：深色渐变底 + 玻璃质感的搜索框与门店，数字说明这家店能买什么 */}
      {/* 深色首屏：标记成 rail 面（Codex 审查），深色模式下 paper 换成浅色字，字照样看得清 */}
      <section
        data-surface="rail"
        className="relative isolate overflow-hidden rounded-[28px] bg-rail px-5 py-6 text-paper shadow-[0_30px_80px_-40px_rgb(22_38_31/0.8)] sm:px-8 sm:py-8"
        data-testid="shop-hero"
      >
        <div aria-hidden className="pointer-events-none absolute -top-24 -right-16 -z-10 size-[340px] rounded-full bg-yuzu/35 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-32 left-10 -z-10 size-[300px] rounded-full bg-lake/45 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(120deg,rgb(255_255_255/0.06),transparent_40%)]" />
        <p className="text-[12px] font-semibold tracking-[0.18em] text-paper/60 uppercase">Yuzu Supply · 采购商城</p>
        <h2 className="mt-2 text-[26px] leading-tight font-bold tracking-tight sm:text-[32px]">挑好东西，比好价格。</h2>
        <p className="mt-1.5 text-[13.5px] text-paper/70" data-testid="shop-hero-stats">
          {c.items.length} 样商品 · {orderable} 样可下单 · {new Set(c.items.flatMap((i) => i.offers.map((o) => o.supplier.id))).size} 家供应商同台比价 · 提交即生成采购需求单
        </p>
        <div className="mt-5 flex flex-wrap items-end gap-2.5">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-4 z-10 size-4 -translate-y-1/2 text-paper/70" />
            <input
              value={kw}
              onChange={(e) => setKw(e.target.value)}
              placeholder="搜索物料名称 / 规格 / 编码 / 拼音首字母"
              aria-label="搜索"
              data-testid="shop-search"
              className="h-12 w-full rounded-full bg-white/12 pr-10 pl-11 text-[14.5px] text-paper ring-1 ring-white/25 backdrop-blur-xl outline-none placeholder:text-paper/50 focus:bg-white/18 focus:ring-white/50"
            />
            {kw && (
              <button
                type="button"
                onClick={() => setKw('')}
                aria-label="清空搜索"
                className="tap absolute top-1/2 right-2.5 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-full bg-white/15 text-paper hover:bg-white/25"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            )}
          </div>
          <label className="flex h-12 items-center gap-2 rounded-full bg-white/12 pr-2 pl-4 ring-1 ring-white/25 backdrop-blur-xl" htmlFor="shop-store">
            <span className="text-[12.5px] text-paper/65">门店（业态）</span>
            <select
              id="shop-store"
              value={c.storeId}
              onChange={(e) => setStore(Number(e.target.value))}
              className="h-9 appearance-none rounded-full bg-transparent pr-1 text-[13.5px] font-semibold text-paper outline-none [&>option]:text-ink"
            >
              <RowOptions rows={c.stores} />
            </select>
            <ChevronDown className="pointer-events-none mr-1.5 size-4 shrink-0 text-paper/70" aria-hidden />
          </label>
        </div>
      </section>

      {/* 分类树 + 商品网格：桌面端支持左侧大类/小类手风琴树一键收起，收起后商品网格自动加宽；移动端收敛为顶部触发栏与两栏弹窗 */}
      <div className="flex items-start gap-4" data-testid="shop-categories">
        {!sidebarCollapsed && (
          <ShopCategorySidebar
            majors={filtered.majors}
            allCount={filtered.allCount}
            scope={filtered.effectiveScope}
            expandedMajors={expandedMajors}
            onToggleMajor={toggleMajorExpanded}
            onSelect={selectScope}
            onCollapse={() => setCollapsed(true)}
          />
        )}

        <div className="min-w-0 flex-1 space-y-3.5">
          <ShopCategoryToolbar
            majorsCount={filtered.majors.length}
            scope={filtered.effectiveScope}
            resultCount={filtered.entries.length}
            orderable={orderable}
            onlyQuoted={onlyQuoted}
            hasFilter={hasFilter}
            sidebarCollapsed={sidebarCollapsed}
            onExpandSidebar={() => setCollapsed(false)}
            onOpenDialog={() => setCatDialogOpen(true)}
            onSelect={selectScope}
            onReset={resetFilters}
            onToggleOnlyQuoted={toggleOnlyQuoted}
          />

          {kw.trim() && filtered.effectiveScope && filtered.elsewhereCount > 0 && filtered.entries.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-yuzu-deep/30 bg-yuzu-soft/60 px-3.5 py-2 text-[12.5px] text-ink">
              <span>
                当前限定在「{majorLabel(filtered.effectiveScope.major)}
                {filtered.effectiveScope.minor ? ` › ${filtered.effectiveScope.minor}` : ''}」；其他分类里还有 <strong className="num">{filtered.elsewhereCount}</strong> 样匹配
              </span>
              <button type="button" onClick={() => selectScope(null)} data-testid="shop-cat-elsewhere" className="tap relative shrink-0 font-semibold text-pine hover:underline">
                切到全部一起看 →
              </button>
            </div>
          )}

          {filtered.entries.length === 0 ? (
            <Card className="space-y-2.5 p-6 text-center text-[13.5px] text-ink-3">
              <p className="font-semibold text-ink">
                {filtered.effectiveScope
                  ? `「${majorLabel(filtered.effectiveScope.major)}${filtered.effectiveScope.minor ? ` / ${filtered.effectiveScope.minor}` : ''}」下没有找到匹配商品`
                  : '没有找到匹配商品'}
              </p>
              {filtered.elsewhereCount > 0 && (
                <p className="text-[12.5px] text-ink-2">
                  其他分类里还有 <strong className="num">{filtered.elsewhereCount}</strong> 样符合当前条件。
                </p>
              )}
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {filtered.elsewhereCount > 0 && (
                  <Button size="sm" variant="primary" onClick={() => selectScope(null)} data-testid="shop-cat-elsewhere">
                    在全部商品中查看（{filtered.elsewhereCount} 样）
                  </Button>
                )}
                {hasFilter && (
                  <Button size="sm" variant="secondary" onClick={resetFilters}>
                    清空筛选
                  </Button>
                )}
                <Link to={`${BASE}/custom`} className="ml-1 font-bold text-pine hover:underline">
                  发起自主申请 →
                </Link>
              </div>
            </Card>
          ) : (
            <ul
              className={cn('grid grid-cols-2 gap-3 sm:gap-4', sidebarCollapsed ? 'sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5' : 'sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4')}
              data-testid="shop-items"
            >
              {visible.map(({ item: i, group }) => {
                const meta = catalogCardSummary(i);
                // 还没有报价的（ES37）照样列、写「暂无报价」；这家门店没有能下单报价的（ES38）直接按物品加进清单，不再走自主申请
                const quoted = i.offers.length > 0;
                const direct = i.purchasable === 0;
                const cardTag = group.minor || (group.major ? group.major : '');
                return (
                  <li key={i.material.id}>
                    <div className="group flex h-full flex-col overflow-hidden rounded-[22px] bg-card shadow-[0_1px_2px_rgb(28_35_31/0.06),0_12px_32px_-18px_rgb(28_35_31/0.28)] ring-1 ring-line/60 transition-[transform,box-shadow] duration-300 hover:-translate-y-1 hover:shadow-[0_2px_4px_rgb(28_35_31/0.06),0_28px_48px_-22px_rgb(28_35_31/0.38)]">
                      <Link to={`${BASE}/item/${i.material.id}`} onClick={rememberPosition} className="flex flex-1 flex-col" data-testid={`shop-item-${i.material.id}`}>
                        <div className="relative aspect-square overflow-hidden">
                          <ProductImage
                            imageIds={i.material.imageIds}
                            name={i.material.name}
                            category={i.material.category}
                            rounded="rounded-none"
                            className="size-full transition-transform duration-300 ease-out group-hover:scale-[1.045]"
                          />
                          <span className="absolute top-2.5 left-2.5 rounded-full bg-card/85 px-2.5 py-1 text-[12px] font-semibold text-ink ring-1 ring-line/70 backdrop-blur-md">
                            {quoted ? `${i.purchasable} 家比价` : '暂无报价'}
                          </span>
                          {meta.hasFreeShipping && <span className="absolute top-2.5 right-2.5 rounded-full bg-pine/85 px-2.5 py-1 text-[12px] font-semibold text-paper backdrop-blur-md">包邮</span>}
                        </div>
                        <div className="flex flex-1 flex-col px-3.5 pt-3">
                          {cardTag && filtered.effectiveScope?.minor === undefined && (
                            <span className="mb-1 inline-block max-w-full self-start truncate rounded bg-paper-2 px-1.5 py-0.5 text-[12px] text-ink-3">{cardTag}</span>
                          )}
                          <span className="line-clamp-2 min-h-[38px] text-[14px] leading-[19px] font-semibold text-ink">{i.material.name}</span>
                          <span className="mt-0.5 line-clamp-1 text-[12px] text-ink-3">
                            {i.material.specification || `采购单位：${i.material.unit}`} · {i.material.code}
                          </span>
                          <div className="mt-2 flex items-baseline gap-1">
                            {!c.me.seesPrices && i.purchasable > 0 ? (
                              // 看不到价的人（店主 2026-12-13）：不出价格，写一句由采购确认
                              <span className="text-[13px] font-semibold text-ink-3" data-testid={`shop-card-price-hidden-${i.material.id}`}>
                                {PRICE_HIDDEN_TEXT}
                              </span>
                            ) : i.fromGrossCents !== null ? (
                              <>
                                <Price cents={i.fromGrossCents} />
                                <span className="text-[12px] text-ink-3">/ {i.material.unit} 起</span>
                              </>
                            ) : (
                              <span className="text-[13px] font-semibold text-ink-3">{quoted ? '暂无可采购价' : '暂无报价'}</span>
                            )}
                          </div>
                          <div className="mt-1 flex min-h-[20px] flex-wrap items-center gap-1.5 text-[12px]" data-testid={`shop-card-meta-${i.material.id}`}>
                            {meta.fastestLeadDays !== null ? (
                              <span className="text-ink-2">最快 {meta.fastestLeadDays} 天到</span>
                            ) : (
                              <span className="text-ink-3">{quoted ? '当前门店暂无可下单报价' : '还没有供应商报价'}</span>
                            )}
                          </div>
                        </div>
                      </Link>
                      {!direct ? (
                        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line/60 px-3.5 py-2.5">
                          <button
                            type="button"
                            onClick={() => setPreviewItem(i)}
                            className="tap relative inline-flex items-center gap-1 text-[12px] text-ink-3 hover:text-ink"
                            aria-label={`快捷预览 ${i.material.name} 报价`}
                            data-testid={`shop-preview-btn-${i.material.id}`}
                          >
                            <Eye className="size-3.5" />
                            快捷预览
                          </button>
                          <Link
                            to={`${BASE}/compare/${i.material.id}?from=catalog&storeId=${c.storeId}`}
                            onClick={rememberPosition}
                            className="tap relative inline-flex items-center text-[12.5px] font-semibold text-pine hover:underline"
                            data-testid={`shop-compare-link-${i.material.id}`}
                          >
                            {i.purchasable} 家可选 →
                          </Link>
                        </div>
                      ) : (
                        <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-line/60 px-3.5 py-2.5">
                          {/* 手机上两列卡片很窄：只留「加入清单」，不挤成两行 */}
                          <span className="hidden truncate text-[12px] text-ink-3 sm:inline">先核库 · 采购定价</span>
                          <button
                            type="button"
                            onClick={() => addByMaterial(i)}
                            className="tap relative ml-auto inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold whitespace-nowrap text-pine hover:underline"
                            aria-label={`加入清单 ${i.material.name}`}
                            data-testid={`shop-add-material-${i.material.id}`}
                          >
                            <ShoppingCart className="size-3.5" aria-hidden />
                            加入清单
                          </button>
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {more > 0 && (
            <div ref={moreRef} className="flex justify-center" data-testid="shop-items-more">
              <Button variant="secondary" onClick={() => setShown((n) => n + SHOP_CATALOG_PAGE)}>
                再显示 {Math.min(more, SHOP_CATALOG_PAGE)} 样（还有 {more} 样）
              </Button>
            </div>
          )}
        </div>
      </div>

      <ShopCategoryDialog open={catDialogOpen} onClose={() => setCatDialogOpen(false)} majors={filtered.majors} allCount={filtered.allCount} scope={filtered.effectiveScope} onSelect={selectScope} />
      <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
        <span className="text-[13px] text-ink-2">物品资料里没有（没录入）的？写清名称、规格、数量和理由，采购同事寻源报价。</span>
        <Link to={`${BASE}/custom`}>
          <Button icon={<PencilLine className="size-4" />}>自主申请</Button>
        </Link>
      </Card>

      {/* 卡片快捷只读预览（UX-02：仅预览报价摘要，不提供选供应商操作，正式比价进入独立比价页） */}
      <Dialog
        open={previewItem !== null}
        onClose={() => setPreviewItem(null)}
        title={previewItem ? `${previewItem.material.name} · 报价快捷预览` : '报价快捷预览'}
        width="max-w-lg"
        footer={
          previewItem && (
            <>
              <Button variant="ghost" onClick={() => setPreviewItem(null)}>
                关闭
              </Button>
              <Link
                to={`${BASE}/compare/${previewItem.material.id}?from=catalog&storeId=${c.storeId}`}
                onClick={() => {
                  rememberPosition();
                  setPreviewItem(null);
                }}
              >
                <Button variant="primary" data-testid="shop-preview-to-compare">
                  进入独立比价页 →
                </Button>
              </Link>
            </>
          )
        }
      >
        {previewCompare && previewItem && (
          <div className="space-y-2.5 text-[13px]" data-testid="shop-quick-preview">
            <p className="text-[12.5px] text-ink-3">
              {c.me.seesPrices
                ? `只读快捷预览（按 ${formatQty(previewCompare.qtyMilli)} ${previewItem.material.unit} 试算）；完整横向比价与选供应商请进入独立比价页。`
                : `只读快捷预览：各家的交期、起订量与能不能下单；${PRICE_HIDDEN_TEXT}。选供应商请进入独立比价页。`}
            </p>
            <ul className="divide-y divide-line rounded-lg border border-line">
              {previewCompare.offers.slice(0, 5).map((o) => (
                <li key={o.skuId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-ink">{o.supplierName}</p>
                    {c.me.seesPrices ? (
                      <p className="text-[12.5px] text-ink-3">
                        含税 {formatYuan(o.grossCents)}/{previewItem.material.unit}（税 {formatTaxRate(o.taxRateBp)}）· {o.freightCents === 0 ? '包邮' : `运费 ${formatYuan(o.freightCents)}`} · 交期{' '}
                        {o.leadDays} 天
                      </p>
                    ) : (
                      <p className="text-[12.5px] text-ink-3">
                        起订 {formatQty(o.moqMilli)} {previewItem.material.unit} · 交期 {o.leadDays} 天
                      </p>
                    )}
                  </div>
                  <div className="text-right">
                    {c.me.seesPrices && <p className="font-bold text-clay">{formatYuan(o.totalCents)}</p>}
                    <Badge tone={o.purchasable ? 'pine' : 'ember'}>{o.purchasable ? '可采购' : SHOP_COMPARE_BLOCK_LABELS[o.blockReason!]}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Dialog>
    </div>
  );
}

function CatChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'tap relative h-9 shrink-0 rounded-full px-4 text-[13px] font-semibold whitespace-nowrap transition',
        on ? 'bg-ink text-paper shadow-[0_6px_16px_-8px_rgb(28_35_31/0.6)]' : 'bg-card/80 text-ink-2 ring-1 ring-line/70 hover:bg-card hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}

/** 价格：¥ 小一号、数字大（电商的写法）；读出来与 formatYuan 一样 */
function Price({ cents, size = 'md' }: { cents: number; size?: 'md' | 'lg' }) {
  const text = formatYuan(cents);
  const neg = text.startsWith('-');
  const body = text.replace(/^-?¥/, '');
  const [int, dec] = body.split('.');
  return (
    <span className={cn('font-bold tracking-tight text-clay tabular-nums', size === 'lg' ? 'text-[30px] leading-none' : 'text-[20px] leading-tight')}>
      <span className={size === 'lg' ? 'text-[17px]' : 'text-[13px]'}>{neg ? '-' : ''}¥</span>
      {int}
      {dec !== undefined && <span className={size === 'lg' ? 'text-[18px]' : 'text-[14px]'}>.{dec}</span>}
    </span>
  );
}

function OfferFacts({ o, unit, seesPrices }: { o: ShopOffer; unit: string; seesPrices: boolean }) {
  return (
    <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12.5px]">
      {seesPrices && (
        <>
          <dt className="text-ink-3">未税单价</dt>
          <dd className="text-right">
            {formatYuan(o.priceCents)}（税 {formatTaxRate(o.taxRateBp)}）
          </dd>
        </>
      )}
      <dt className="text-ink-3">起订量</dt>
      <dd className="text-right">
        {formatQty(o.moqMilli)} {unit}
      </dd>
      <dt className="text-ink-3">交期</dt>
      <dd className="text-right">约 {o.leadDays} 天</dd>
      {seesPrices && (
        <>
          <dt className="text-ink-3">运费</dt>
          <dd className="text-right">{o.freightCents ? `${formatYuan(o.freightCents)} / 每次采购` : '包邮'}</dd>
        </>
      )}
      <dt className="text-ink-3">{seesPrices ? '价格有效至' : '报价有效至'}</dt>
      <dd className="text-right">{o.validUntil}</dd>
      <dt className="text-ink-3">适用门店</dt>
      <dd className="text-right">{o.stores.length ? o.stores.map((s) => s.name).join('、') : '全部'}</dd>
    </dl>
  );
}

function ItemPage({ c, materialId, cart, setCart }: { c: ShopCatalog; materialId: number; cart: Cart; setCart: (c: Cart) => void }) {
  const toast = useToast();
  const item = c.items.find((i) => i.material.id === materialId);
  const [qty, setQty] = useState<Record<number, string>>({});
  const [materialQty, setMaterialQty] = useState('1');
  const canInfo = useInfoArchives();
  // 商城列着物品资料里在用的库存物料（ES37）：找不到就是停用了或不是库存物料
  if (!item)
    return (
      <Notice tone="info" title="商城里没有这样物品" data-testid="shop-item-missing">
        可能已经停用。要买的话
        <Link to={`${BASE}/custom`} className="ml-1 font-semibold text-pine hover:underline">
          发起自主申请 →
        </Link>
      </Notice>
    );
  const quoted = item.offers.length > 0;
  // 这家门店现在没有能下单的报价（没有报价、或报价都买不了）：按物品下单（ES38，店主 2026-12-12），不走自主申请
  const direct = item.purchasable === 0;
  const addByMaterial = () => {
    const milli = parseQty(materialQty);
    if (milli === null || milli <= 0) {
      toast({ tone: 'error', title: `请填数量（${item.material.unit}）` });
      return;
    }
    const r = addMaterialCartLine(cart, { id: item.material.id, skuIds: item.offers.map((o) => o.skuId) }, milli, c.storeId);
    if (r.kind === 'has_offer_line') {
      toast({ tone: 'info', title: '这样物品已经按供应商报价加在清单里了', body: '到清单里改那一行的数量' });
      return;
    }
    setCart(r.cart);
    toast({ tone: 'success', title: `已加入采购清单（${formatQty(r.qtyMilli)} ${item.material.unit}）`, body: `清单里共 ${shopCartCount(r.cart)} 行` });
  };
  const add = (o: ShopOffer) => {
    const milli = parseQty(qty[o.skuId] ?? formatQty(o.moqMilli));
    if (milli === null || milli < o.moqMilli) {
      toast({ tone: 'error', title: `数量不能低于起订量 ${formatQty(o.moqMilli)} ${item.material.unit}` });
      return;
    }
    // 清单按门店算：换了门店的清单先清空
    const same = cart.storeId === c.storeId;
    const base = same ? cart.lines : [];
    const has = base.find((l) => l.skuId === o.skuId);
    const lines = has
      ? base.map((l) => (l.skuId === o.skuId ? { ...l, qtyMilli: l.qtyMilli + milli, priceVersion: o.priceVersion } : l))
      : [...base, { skuId: o.skuId, priceVersion: o.priceVersion, qtyMilli: milli }];
    // 按物品下单加过这样物品的（ES38）：换成这家报价，不留两行
    const materialLines = same ? cart.materialLines.filter((l) => l.materialId !== item.material.id) : [];
    setCart({ storeId: c.storeId, lines, materialLines });
    toast({ tone: 'success', title: `已加入采购清单（${formatQty(milli)} ${item.material.unit}）`, body: `清单里共 ${lines.length + materialLines.length} 行` });
  };
  return (
    <div className="space-y-4" data-testid="shop-item-page">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link to={BASE} className="inline-flex items-center gap-1 text-[13px] font-semibold text-ink-2 hover:text-ink">
          <ArrowLeft className="size-4" /> 返回商品列表
        </Link>
        {quoted && (
          <Link to={`${BASE}/compare/${item.material.id}?from=catalog&storeId=${c.storeId}`} className="text-[13px] font-semibold text-pine hover:underline">
            横向比价表 →
          </Link>
        )}
      </div>
      {/* 商品页（8.1.50）：左边大图、右边名字与最低价，下面是各家报价 */}
      <section
        className="grid gap-5 rounded-[28px] bg-card p-4 ring-1 ring-line/60 shadow-[0_20px_60px_-36px_rgb(28_35_31/0.4)] sm:p-6 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]"
        data-testid="shop-item-hero"
      >
        <ProductGallery imageIds={item.material.imageIds} name={item.material.name} category={item.material.category} />
        <div className="flex min-w-0 flex-col">
          <p className="text-[12.5px] font-semibold tracking-wide text-ink-3">
            {item.material.category || '未分类'} · {item.material.code}
          </p>
          <h2 className="mt-1 text-[24px] leading-tight font-bold tracking-tight text-ink sm:text-[28px]">{item.material.name}</h2>
          <p className="mt-1.5 text-[13.5px] text-ink-2">
            {item.material.specification} · 单位 {item.material.unit}
          </p>
          {item.material.note && <p className="mt-1 text-[12.5px] text-ink-3">{item.material.note}</p>}
          <div className="mt-5 rounded-2xl bg-gradient-to-br from-clay-soft/70 via-paper-2/60 to-yuzu-tint p-4 ring-1 ring-white/60">
            <p className="text-[12px] text-ink-3">{c.me.seesPrices ? '可采购最低含税价' : '价格'}</p>
            <div className="mt-1 flex items-baseline gap-1.5">
              {!c.me.seesPrices && item.purchasable > 0 ? (
                <span className="text-[15px] font-semibold text-ink-2" data-testid="shop-item-price-hidden">
                  {PRICE_HIDDEN_TEXT}
                </span>
              ) : item.fromGrossCents !== null ? (
                <>
                  <Price cents={item.fromGrossCents} size="lg" />
                  <span className="text-[13px] text-ink-3">/ {item.material.unit} 起</span>
                </>
              ) : (
                <span className="text-[15px] font-semibold text-ink-3">{quoted ? '暂无可采购价' : '暂无报价'}</span>
              )}
            </div>
            <p className="mt-2 text-[12.5px] text-ink-2">
              {quoted ? `${item.offers.length} 条报价 · ${item.purchasable} 家可选` : '还没有供应商报价'} · 门店 {c.stores.find((s) => s.id === c.storeId)?.name}
            </p>
          </div>
          <div className="mt-auto flex flex-wrap gap-2 pt-5">
            {quoted ? (
              <>
                <Link to={`${BASE}/compare/${item.material.id}?from=catalog&storeId=${c.storeId}`}>
                  <Button variant="primary">横向比价、选供应商</Button>
                </Link>
                <a href="#shop-offers">
                  <Button variant="secondary">看各家报价</Button>
                </a>
              </>
            ) : (
              <>
                <a href="#shop-order-material">
                  <Button variant="primary" icon={<ShoppingCart className="size-4" />} data-testid="shop-item-order">
                    按物品下单
                  </Button>
                </a>
                {c.me.canManageSku && (
                  <Link to={canInfo ? `${SKU_ADMIN_PATH}&material=${item.material.id}` : `${BASE}/skus`}>
                    <Button variant="secondary" data-testid="shop-item-add-quote">
                      去加报价
                    </Button>
                  </Link>
                )}
              </>
            )}
          </div>
        </div>
      </section>
      {direct && (
        <Card id="shop-order-material" className="scroll-mt-20 space-y-3 rounded-[20px] p-4 ring-1 ring-yuzu/40" data-testid="shop-order-material">
          <div>
            <p className="text-[14.5px] font-bold text-ink">按物品下单（不指定供应商）</p>
            <p className="mt-1 text-[12.5px] text-ink-2">
              {quoted ? '这家门店现在没有能下单的报价，' : '这样物品还没有供应商报价，'}
              不用自主申请，填数量加进清单就能提。提交后采购先核库：仓库有的直接领给你们；没货的推荐能平替的现有物品，你们确认；都没有再由采购寻源下单。
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={`数量（${item.material.unit}）`} htmlFor="shop-material-qty">
              <Input id="shop-material-qty" inputMode="decimal" value={materialQty} onChange={(e) => setMaterialQty(e.target.value)} className="w-28" data-testid="shop-material-qty" />
            </Field>
            <Button variant="primary" icon={<ShoppingCart className="size-4" />} onClick={addByMaterial} data-testid="shop-add-material">
              加入采购清单
            </Button>
          </div>
        </Card>
      )}
      {quoted ? (
        <>
          <p id="shop-offers" className="scroll-mt-20 text-[13px] font-bold text-ink-2">
            供应商比选：{item.offers.length} 条报价，{item.purchasable} 条可选（门店：{c.stores.find((s) => s.id === c.storeId)?.name}）
          </p>
          <ul className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {item.offers.map((o) => (
              <li key={o.skuId}>
                <Card className={cn('flex h-full flex-col gap-3 rounded-[20px] p-4 ring-1 ring-line/60', o.block && 'opacity-70')} data-testid={`shop-offer-${o.skuId}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-[14.5px] font-bold text-ink">{o.supplier.name}</p>
                      <p className="text-[12.5px] text-ink-3">
                        {o.skuCode} · V{o.priceVersion}
                      </p>
                    </div>
                    <Badge tone={o.block ? (o.block === 'store' ? 'neutral' : 'ember') : 'pine'}>{o.block ? SHOP_BLOCK_LABELS[o.block] : '可采购'}</Badge>
                  </div>
                  {c.me.seesPrices && (
                    <p>
                      <Price cents={o.grossCents} />
                      <span className="text-[12.5px] font-normal text-ink-3"> / {item.material.unit}（含税）</span>
                    </p>
                  )}
                  <OfferFacts o={o} unit={item.material.unit} seesPrices={c.me.seesPrices} />
                  <div className="mt-auto flex items-end gap-2">
                    <Field label={`数量（${item.material.unit}）`} htmlFor={`shop-qty-${o.skuId}`}>
                      <Input
                        id={`shop-qty-${o.skuId}`}
                        inputMode="decimal"
                        disabled={!!o.block}
                        value={qty[o.skuId] ?? formatQty(o.moqMilli)}
                        onChange={(e) => setQty({ ...qty, [o.skuId]: e.target.value })}
                        className="w-28"
                      />
                    </Field>
                    <Button variant="primary" disabled={!!o.block} onClick={() => add(o)} data-testid={`shop-add-${o.skuId}`}>
                      加入清单
                    </Button>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
          <p className="text-[12.5px] text-ink-3">
            部门选的供应商是采购意向，最终由采购确认；只能选已上架、价格没过期、适用这家门店、没有改价在审核的报价。
            {!c.me.seesPrices && `各家报价已经按从便宜到贵排好，${PRICE_HIDDEN_TEXT}。`}
          </p>
        </>
      ) : (
        <Notice tone="info" title="这样物品还没有供应商报价" data-testid="shop-item-no-quote">
          照上面按物品下单就行；报价审核上架以后这里就能比价、选供应商下单。
        </Notice>
      )}
    </div>
  );
}

// ───────────────────────── 提交 ─────────────────────────

/** 提交：先在本机记下编号与内容再发；记不下就不发；明确被拒的清掉本机记录，结果不确定的留着（上面的提示条里处理） */
function useSubmit(onDone: (r: MallRequest) => void) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const { submit, busy } = useErpSubmit('purchase_request', { mine: true });
  // 上一笔结果还没确认（超时、断网、服务器出错；含刷新页面以后）：不许用新编号再提一笔，先在页面顶部查回、原样重提或确认作废（Codex 审查）
  const recorded = useErpRecorded(['purchase_request']).filter((op) => op.url === SUBMIT_URL && op.staffId === session.staff.id);
  const blocked = recorded.length > 0;
  const send = async (body: Record<string, unknown>, summary: string) => {
    if (blocked) {
      toast({ tone: 'error', title: '上一次提交还没确认结果', body: '先在页面顶部查回、原样重提或确认作废，再提新的' });
      return;
    }
    // 每次提交新的操作编号；本机记不下（读回核对不上）就不发，结果不明的留在页面顶部按原编号处理
    await submit<{ request: MallRequest }>({
      url: SUBMIT_URL,
      body,
      summary: `采购商城 · ${summary}`,
      ok: (r) => {
        void qc.invalidateQueries({ queryKey: ['shop'] });
        toast({ tone: 'success', title: `已提交：${r.request.docNo}`, body: '采购需求单已生成，等部门主管确认' });
        onDone(r.request);
      },
      unsure: { tone: 'info', title: '结果待确认', body: '在页面顶部查回、原样重提或确认作废，不要重新填一张' },
      failed: (message) => toast({ tone: 'error', title: message }),
    });
  };
  return { send, busy, blocked };
}

function Checkout({ c, cart, setCart }: { c: ShopCatalog; cart: Cart; setCart: (c: Cart) => void }) {
  const session = useSession();
  const navigate = useNavigate();
  // 提交成功先跳到这张单，再清清单：清单一空本页会跳回清单页，用 submitted 拦住，不跟跳转抢
  const [submitted, setSubmitted] = useState(false);
  const { send, busy, blocked } = useSubmit((r) => {
    setSubmitted(true);
    navigate(`${BASE}/mine/${r.id}`);
    setCart({ storeId: null, lines: [], materialLines: [] });
  });
  return (
    <ShopCheckoutView
      c={c}
      cart={cart}
      staffId={session.staff.id}
      staffDisplayName={session.staff.displayName}
      busy={busy}
      blocked={blocked}
      submitted={submitted}
      onSubmit={(body, summaryText) => void send(body, summaryText)}
      renderRoutePreview={(f) => (
        <RoutePreviewCard
          storeId={c.storeId}
          departmentId={f.departmentId}
          paymentIntent={f.paymentIntent}
          priority={f.priority}
          kind="catalog"
          lines={cart.lines}
          materialLines={cart.materialLines}
          pickable={c.me.canPickDepartment}
        />
      )}
    />
  );
}

function CustomForm({ c }: { c: ShopCatalog }) {
  const session = useSession();
  const navigate = useNavigate();
  const [f, setF] = useState<HeaderForm>(() => emptyHeader(c));
  // 去员工档案补了所属部门回来（8.2.32 R7）：目录重新取回以后带上，不用刷新
  const myDept = c.me.departmentId;
  useEffect(() => {
    if (myDept) setF((cur) => (cur.departmentId ? cur : { ...cur, departmentId: String(myDept) }));
  }, [myDept]);
  // 8.1.51：先选非定制还是定制，两种要填的不一样（ShopPilot.tsx）
  const [item, setItem, clearDraft] = useCustomDraft(session.staff.id); // 8.2.6：草稿存本机，提交成功清掉
  // 带着 ?material=<物品> 进来（店主 2026-12-11 ES37）：名称、规格与 SKU 编码、单位、分类先填好。ES38（2026-12-12）起商城里已录入的物品
  // 改成「按物品下单」，页面上不再给这个入口；以前存下的链接照样能用
  // 草稿是空的直接填；草稿里写着别的东西先问一句，不悄悄盖掉
  const [params, setParams] = useSearchParams();
  const fromId = Number(params.get('material'));
  const from = fromId > 0 ? (c.items.find((i) => i.material.id === fromId) ?? null) : null;
  const dropFrom = () => {
    const next = new URLSearchParams(params);
    next.delete('material');
    setParams(next, { replace: true });
  };
  const fillFrom = () => {
    if (!from) return;
    const p = customPrefillOf(from.material);
    const blank = emptyCustomItem();
    setItem({ ...blank, name: p.name, details: p.details, unit: p.unit ?? blank.unit, expectedCategory: p.expectedCategory });
    dropFrom();
  };
  const draftEmpty = JSON.stringify(item) === JSON.stringify(emptyCustomItem());
  const draftIsFrom = !!from && item.name.trim() === customPrefillOf(from.material).name;
  useEffect(() => {
    if (!from) return;
    if (draftEmpty) fillFrom();
    else if (draftIsFrom) dropFrom();
    // 只在带进来的物品变了时看一次；填好、问过以后地址里就没有 material 了
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromId, !!from]);
  const [uploading, setUploading] = useState(false);
  const { send, busy, blocked } = useSubmit((r) => (clearDraft(), navigate(`${BASE}/mine/${r.id}`)));
  const problem = customItemProblem(item);
  // 8.2.32 R4：「② 部门与交付」缺的项列在按钮旁（与禁用条件同一份 HEADER_REQUIRED）；缺项时按钮照样能点，点了滚到第一个缺的并标红
  const lacking = headerMissingFields(f);
  const [touched, setTouched] = useState(false);
  const missing = !!problem || blocked || uploading;
  const jumpToMissing = () => {
    setTouched(true);
    const el = document.getElementById(lacking[0]!.id);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.focus();
  };
  return (
    <div className="space-y-4" data-testid="shop-custom">
      {from && !draftEmpty && !draftIsFrom && (
        <Notice
          tone="warning"
          title={`草稿里还有「${item.name.trim() || '没写完的申请'}」`}
          data-testid="shop-custom-replace"
          action={
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" size="sm" onClick={fillFrom} data-testid="shop-custom-replace-yes">
                换成「{from.material.name}」
              </Button>
              <Button variant="ghost" size="sm" onClick={dropFrom}>
                留着草稿
              </Button>
            </div>
          }
        >
          换成「{from.material.name}」会清掉这份草稿，名称、规格、单位、分类按物品资料填好。
        </Notice>
      )}
      <Card className="p-4">
        <p className="mb-3 text-[14px] font-bold">① 要采购什么（填写内容自动存成本机草稿，提交后清掉）</p>
        <CustomItemFields s={item} set={setItem} categories={c.categories.map((x) => x.name)} onUploading={setUploading} />
      </Card>
      <Card className="p-4">
        <p className="mb-3 text-[14px] font-bold">② 部门与交付</p>
        <HeaderFields c={c} f={f} set={setF} invalid={touched ? lacking.map((x): HeaderRequiredKey => x.key) : []} />
      </Card>
      <RoutePreviewCard storeId={c.storeId} departmentId={f.departmentId} paymentIntent={f.paymentIntent} priority={f.priority} kind="custom" lines={[]} pickable={c.me.canPickDepartment} />
      <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2">
        {problem && <span className="text-[12.5px] text-ink-3">{problem}</span>}
        {lacking.length > 0 && (
          <span className="text-[12.5px] font-semibold text-clay" role="status" data-testid="shop-custom-missing-hint">
            还差：{lacking.map((x) => x.label).join('、')}
          </span>
        )}
        <Button
          variant="primary"
          loading={busy}
          disabled={missing}
          onClick={() =>
            lacking.length > 0
              ? jumpToMissing()
              : void send({ ...headerBody(c, f, session.staff.displayName), kind: 'custom', line: customItemBody(item) }, `自主申请（${MALL_CUSTOM_KIND_LABELS[item.kind]}）· ${item.name.trim()}`)
          }
          data-testid="shop-custom-submit"
        >
          提交{MALL_CUSTOM_KIND_LABELS[item.kind]}申请
        </Button>
      </div>
    </div>
  );
}

// ───────────────────────── 我的需求与需求池 ─────────────────────────

function RequestList({ scope }: { scope: 'mine' | 'pool' }) {
  const session = useSession();
  // 需求池按接单人筛（8.1.51）：全部 / 待接单 / 我接的（在已取回的里筛）
  const [owner, setOwner] = useState<'' | 'none' | 'mine'>('');
  const [priority, setPriority] = useState<RequestPriority | ''>('');
  const [group, setGroup] = useState<MallRequestGroup | ''>('');
  const [kw, setKw] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const filterParams = useMemo(() => {
    const qs = new URLSearchParams({ scope });
    if (priority) qs.set('priority', priority);
    if (group) qs.set('group', group);
    if (kw.trim()) qs.set('q', kw.trim());
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    return qs.toString();
  }, [scope, priority, group, kw, from, to]);

  const dateBad = !!from && !!to && from > to;

  // 一页 50 张，从新到旧；状态分组、紧急程度、关键词与日期范围均在服务端先筛再分页（FR-08）
  const q = useInfiniteQuery({
    queryKey: ['shop', 'requests', filterParams],
    initialPageParam: null as number | null,
    enabled: !dateBad,
    queryFn: ({ pageParam }) => api.get<{ requests: MallRequestBrief[]; nextBeforeId: number | null }>(`/api/erp/shop/requests?${filterParams}${pageParam ? `&beforeId=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.nextBeforeId,
  });

  const exportHref = `/api/erp/shop/requests/export?${filterParams}`;
  // 接单筛选只在需求池里用（Codex 审查）：两个页签是同一个组件，切到「我的采购需求」时不带着池里的筛选
  const list = (q.data?.pages.flatMap((p) => p.requests) ?? []).filter((r) =>
    scope !== 'pool' ? true : owner === 'none' ? !r.sourcingOwner : owner === 'mine' ? r.sourcingOwner?.id === session.staff.id : true,
  );
  const hasFilter = !!(priority || group || kw.trim() || from || to || (scope === 'pool' && owner));

  return (
    <div className="space-y-3" data-testid={`shop-${scope}`}>
      {/* 状态分组筛选（FR-08：把现有 13 态归成 4 组，不自造状态） */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" data-testid="shop-req-groups">
          <CatChip on={group === ''} onClick={() => setGroup('')}>
            全部状态
          </CatChip>
          {MALL_REQUEST_GROUPS.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGroup(g)}
              data-testid={`shop-req-group-${g}`}
              className={cn('tap relative h-8 rounded-full px-3 text-[12.5px] font-semibold', group === g ? 'bg-ink text-paper' : 'bg-card text-ink-2 ring-1 ring-line hover:text-ink')}
            >
              {MALL_GROUP_LABELS[g]}
            </button>
          ))}
        </div>
        <a
          href={dateBad ? undefined : exportHref}
          download
          aria-disabled={dateBad}
          onClick={(e) => {
            if (dateBad) e.preventDefault();
          }}
          className={cn(
            'tap relative inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-semibold text-ink hover:bg-paper',
            dateBad && 'pointer-events-none opacity-50',
          )}
          data-testid="shop-req-export"
        >
          <Download className="size-4" />
          导出表格
        </a>
      </div>

      {/* 关键词、日期范围与紧急程度 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-4" />
          <Input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="搜索单号 / 品名 / 预算项目" className="h-9 pl-9" aria-label="搜索需求单" data-testid="shop-req-search" />
        </div>
        <Select aria-label="紧急程度" value={priority} onChange={(e) => setPriority(e.target.value as RequestPriority | '')} fullWidth={false} className="h-9">
          <option value="">全部紧急程度</option>
          <ValueOptions values={REQUEST_PRIORITIES} labels={PRIORITY_LABELS} />
        </Select>
        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] text-ink-3">
          <Input type="date" aria-label="开始日期" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 w-36" data-testid="shop-req-from" />
          <span>至</span>
          <Input type="date" aria-label="结束日期" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-36" data-testid="shop-req-to" />
        </div>
        {hasFilter && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setPriority('');
              setGroup('');
              setKw('');
              setFrom('');
              setTo('');
            }}
            data-testid="shop-req-reset"
          >
            重置筛选
          </Button>
        )}
      </div>

      {scope === 'pool' && (
        <div className="flex flex-wrap gap-1.5" data-testid="shop-pool-owner">
          {(
            [
              ['', '全部'],
              ['none', '待接单'],
              ['mine', '我接的'],
            ] as const
          ).map(([k, label]) => (
            <CatChip key={k} on={owner === k} onClick={() => setOwner(k)}>
              {label}
            </CatChip>
          ))}
        </div>
      )}
      <p className="text-[12.5px] text-ink-3">
        {scope === 'pool' ? '商城来的全部需求单：点进去接单、记成交方案（微信上谈好的供应商、价格、交期）；审核、退回、转采购单在 ERP「采购需求单」里办' : '本部门、自己提的、自己当主管的'}
      </p>

      {dateBad ? (
        <Notice tone="warning" title="开始日期不能晚于结束日期" />
      ) : q.isPending ? (
        <div className="space-y-2.5" data-testid="shop-req-skeleton">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-16 w-full" />
          ))}
        </div>
      ) : q.error ? (
        <LoadFailed title="需求没有取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : list.length === 0 ? (
        <Card className="p-4">
          <EmptyState
            art="search"
            title={q.hasNextPage ? '最近批次内暂未匹配到该筛选条件的单据' : hasFilter ? '当前筛选条件下没有采购需求' : '还没有采购需求单'}
            description={q.hasNextPage ? '还有更早的记录未扫完，可点击下方「加载更早的」继续查找。' : hasFilter ? '放宽状态、日期或关键词条件再看看。' : '去商城选购商品或发起自主申请。'}
            action={
              q.hasNextPage ? (
                <Button size="sm" variant="primary" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                  继续查找更早记录
                </Button>
              ) : hasFilter ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setPriority('');
                    setGroup('');
                    setKw('');
                    setFrom('');
                    setTo('');
                    setOwner('');
                  }}
                >
                  清空筛选
                </Button>
              ) : (
                <Link to={BASE}>
                  <Button size="sm" variant="primary">
                    去选购 →
                  </Button>
                </Link>
              )
            }
          />
        </Card>
      ) : (
        <Card className="divide-y divide-line">
          {list.map((r) => (
            <Link key={r.id} to={`${BASE}/${scope}/${r.id}`} className="flex flex-wrap items-center gap-3 px-4 py-3 hover:bg-paper-2" data-testid={`shop-req-${r.id}`}>
              <PriorityDot priority={r.priority} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-semibold text-ink">{r.summary || '—'}</span>
                <span className="text-[12.5px] text-ink-3">
                  {r.docNo} · {r.department.name} · {formatDateTime(r.createdAt)}
                </span>
              </span>
              {scope === 'pool' && (
                <span className={cn('text-[12px]', r.sourcingOwner ? 'text-ink-2' : 'font-semibold text-ember-deep')} data-testid={`shop-req-owner-${r.id}`}>
                  {r.sourcingOwner ? `${r.sourcingOwner.name} 跟进` : '待接单'}
                </span>
              )}
              <Badge tone={DISPLAY_TONE[r.displayStatus] ?? 'neutral'}>{r.displayLabel}</Badge>
            </Link>
          ))}
        </Card>
      )}
      {q.hasNextPage && (
        <div className="text-center">
          <Button size="sm" loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} data-testid={`shop-${scope}-more`}>
            加载更早的
          </Button>
        </div>
      )}
    </div>
  );
}
