import { useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, Outlet, useLocation, useNavigate, useParams, useSearchParams, type RouteObject } from 'react-router';
// 带 ReactDOM.flushSync 的那一个：跳转时传 flushSync 才生效（收银台换手牌，同一下的状态一起画，不闪一帧）；别的跳转照旧
import { RouterProvider } from 'react-router/dom';
import {
  FRONTLINE_PAGES,
  FRONTLINE_PATHS,
  isSwitched,
  GROUP_TAB,
  LOCKER_TAB,
  MASTER_TAB,
  MERGE_PAGES,
  oldAddressTarget,
  SCREEN_PATHS,
  type FrontlineKey,
  type MergeKey,
} from './features/frontline/frontlinePaths';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ApiError, onAuthError, queryRetryDelay, shouldRetryQuery } from './lib/api';
import { qk, useSessionQuery } from './lib/queries';
import { refreshFromOtherTab } from './lib/queryDomains';
import { SessionProvider } from './lib/session';
import { onDomainsChanged } from './lib/tabSignal';
import { useApplyTheme } from './lib/theme';
import { setDisplayTimeZone } from './lib/utils';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { NetworkBanner } from './components/NetworkBanner';
import { ToastProvider } from './components/Toast';
import { DeskPresenceHost } from './components/DeskPresenceHost';
import { RepeatOrderAsk } from './components/RepeatOrderAsk';
import { Button, Spinner } from './components/ui';
import { LogoMark } from './components/Brand';
import { LoginPage } from './features/auth/LoginPage';
// 网络与同步随首屏加载：断网时还要打得开（按需加载的页面那时可能下载不下来）
import { NetworkPage } from './features/network/NetworkPage';
import { ChangePasswordPage } from './features/auth/ChangePasswordPage';
import { ChoosePositionPage } from './features/auth/ChoosePositionPage';
import { DeskLayout } from './features/frontdesk/desk';
import { ADMIN_SECTIONS } from '@shared/admin';
import { adminRoutes, erpBoardAdminRoutes } from './features/admin/AdminPage';
import { homeIsEmenu, homeIsRoomTerminal } from './lib/landing';
import { useCan, useOptionalSession } from './lib/session';
import { sectionAllowed, type DeptSection } from '@shared/store-sections';
import { visibleStoreNav } from './components/storeNav';
import { canReadPurchaseOrders, useErpAccess } from './features/erp/access';
import { lazyPage } from './lib/lazyPage';

// 通过会话与岗位判断、进入会员工作台时再下载会员与收款界面。网络诊断和前台布局仍随首屏加载。
const WorkbenchPage = lazyPage(() => import('./features/workbench/WorkbenchPage').then((m) => m.WorkbenchPage));
// 前端线 8.3.0（docs/FRONTLINE.md）：收银台、发卡台、点单整页换新的三页，先放 /crm/new/*
const CashierDeskPage = lazyPage(() => import('./features/frontline/CashierDeskPage').then((m) => m.CashierDeskPage));
const IssueDeskPage = lazyPage(() => import('./features/frontline/IssueDeskPage').then((m) => m.IssueDeskPage));
// 前端线第二波（docs/FRONTLINE.md 第 8 节）：钟房、房态整页换新（8.3.23 换到原地址，旧版删了）
const ClockDeskPage = lazyPage(() => import('./features/frontline/ClockDeskPage').then((m) => m.ClockDeskPage));
const RoomDeskPage = lazyPage(() => import('./features/frontline/RoomDeskPage').then((m) => m.RoomDeskPage));
const RoomWaitsPage = lazyPage(() => import('./features/frontline/RoomWaitsPage').then((m) => m.RoomWaitsPage));
const RoomArrangePage = lazyPage(() => import('./features/frontline/RoomArrangePage').then((m) => m.RoomArrangePage));
const RoomRecordsPage = lazyPage(() => import('./features/frontline/RoomRecordsPage').then((m) => m.RoomRecordsPage));
// 前端线第三波第 1 组：休闲娱乐、沽清整页换新，先放 /crm/new/*
const LeisureDeskPage = lazyPage(() => import('./features/frontline/LeisureDeskPage').then((m) => m.LeisureDeskPage));
const SoldoutDeskPage = lazyPage(() => import('./features/frontline/SoldoutDeskPage').then((m) => m.SoldoutDeskPage));
// 前端线第三波第 2–4 组：客诉台账、餐厅入口、桌台、平板点餐与上菜、后厨出品整页换新，先放 /crm/new/*
const CsBoardPage = lazyPage(() => import('./features/cs-reviews/CsBoardPage').then((m) => m.CsBoardPage));
const ComplaintDeskPage = lazyPage(() => import('./features/frontline/ComplaintDeskPage').then((m) => m.ComplaintDeskPage));
const MealGateDeskPage = lazyPage(() => import('./features/frontline/MealGateDeskPage').then((m) => m.MealGateDeskPage));
const TabletDeskPage = lazyPage(() => import('./features/frontline/TabletDeskPage').then((m) => m.TabletDeskPage));
// 前端线第三波第 5–6 组：柜况、泡池、大屏（上钟播报、上钟轮播、导览；8.3.55 换到旧版三页的原地址，旧版删了）、吧台整页换新，先放 /crm/new/*
const LockerDeskPage = lazyPage(() => import('./features/frontline/LockerDeskPage').then((m) => m.LockerDeskPage));
const GroupDeskPage = lazyPage(() => import('./features/frontline/GroupDeskPage').then((m) => m.GroupDeskPage));
const MasterTagsDeskPage = lazyPage(() => import('./features/frontline/MasterTagsDeskPage').then((m) => m.MasterTagsDeskPage));
const GroupBookingsPage = lazyPage(() => import('./features/frontdesk/GroupBookingsPage').then((m) => m.GroupBookingsPage));
const PoolDeskPage = lazyPage(() => import('./features/frontline/PoolDeskPage').then((m) => m.PoolDeskPage));
const ScreenDeskPage = lazyPage(() => import('./features/frontline/ScreenDeskPage').then((m) => m.ScreenDeskPage));
const BarDeskPage = lazyPage(() => import('./features/frontline/BarDeskPage').then((m) => m.BarDeskPage));
const RefundRequestsPage = lazyPage(() => import('./features/refund-approval/RefundRequestsPage').then((m) => m.RefundRequestsPage));
const CashierRequestsPage = lazyPage(() => import('./features/frontdesk/CashierRequests').then((m) => m.CashierRequestsPage));
const ComplaintsPrintPage = lazyPage(() => import('./features/print/ComplaintsPrintPage').then((m) => m.ComplaintsPrintPage));
const CsReviewsPrintPage = lazyPage(() => import('./features/print/CsReviewsPrintPage').then((m) => m.CsReviewsPrintPage));
const RoomTerminalPage = lazyPage(() => import('./features/room-terminal/RoomTerminalPage').then((m) => m.RoomTerminalPage));
const RoomTerminalGate = lazyPage(() => import('./features/room-terminal/RoomTerminalGate').then((m) => m.RoomTerminalGate));
const GuestSeatPage = lazyPage(() => import('./features/netcafe/GuestSeatPage').then((m) => m.GuestSeatPage));
const NetcafeAdminPage = lazyPage(() => import('./features/netcafe/NetcafeAdminPage').then((m) => m.NetcafeAdminPage));
const NetcafeDeskPage = lazyPage(() => import('./features/netcafe/NetcafeDeskPage').then((m) => m.NetcafeDeskPage));
const GuestMassageDeviceGate = lazyPage(() => import('./features/guest-massage/GuestMassageDeviceGate').then((m) => m.GuestMassageDeviceGate));
const RoomTerminalAdminPage = lazyPage(() => import('./features/room-terminal/RoomTerminalAdminPage').then((m) => m.RoomTerminalAdminPage));
const TechnicianAdminPage = lazyPage(() => import('./features/technicians/TechnicianAdminPage').then((m) => m.TechnicianAdminPage));
const DiningPage = lazyPage(() => import('./features/dining/DiningPage').then((m) => m.DiningPage));
const BookingsPage = lazyPage(() => import('./features/bookings/BookingsPage').then((m) => m.BookingsPage));
const TechBookingsPage = lazyPage(() => import('./features/bookings/TechBookingsPage').then((m) => m.TechBookingsPage));
const ParkingLogPage = lazyPage(() => import('./features/membership/ParkingLogCard').then((m) => m.ParkingLogPage));
const CouponIssuePage = lazyPage(() => import('./features/coupons/CouponIssuePage').then((m) => m.CouponIssuePage));
const ConciergePage = lazyPage(() => import('./features/concierge/ConciergePage').then((m) => m.ConciergePage));
const CustomerPage = lazyPage(() => import('./features/customer/CustomerPage').then((m) => m.CustomerPage));
const PlatformPage = lazyPage(() => import('./features/platform/PlatformPage').then((m) => m.PlatformPage));
const OfficePage = lazyPage(() => import('./features/oa/OfficePages').then((m) => m.OfficePage));
// 系统门户页（店主 2026-11-24，docs/PORTAL.md）：登录后的第一个界面，四大板块入口
const PortalPage = lazyPage(() => import('./features/portal/PortalPage').then((m) => m.PortalPage));
const DevicesPage = lazyPage(() => import('./features/devices/DevicesPage').then((m) => m.DevicesPage));
// 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）：放在餐桌上的平板，没有导航
const EmenuPage = lazyPage(() => import('./features/emenu/EmenuPage').then((m) => m.EmenuPage));
// UI 工作台的编辑器（8.1.1）：整屏，只在打开时加载（平板不带编辑器）
const StudioPage = lazyPage(() => import('./features/studio/StudioPage').then((m) => m.StudioPage));
const PhonePreviewPage = lazyPage(() => import('./features/studio/PhonePreviewPage').then((m) => m.PhonePreviewPage));
const LedgerPage = lazyPage(() => import('./features/ledger/LedgerPage').then((m) => m.LedgerPage));
const SettlementPage = lazyPage(() => import('./features/settlement/SettlementPage').then((m) => m.SettlementPage));
const ShiftPage = lazyPage(() => import('./features/shift/ShiftPage').then((m) => m.ShiftPage));
const LookupPage = lazyPage(() => import('./features/membership/LookupPage').then((m) => m.LookupPage));
const AdminShell = lazyPage(() => import('./features/admin/AdminShell').then((m) => m.AdminShell));
const CheckoutPrintPage = lazyPage(() => import('./features/print/CheckoutPrintPage').then((m) => m.CheckoutPrintPage));
const ContractPrintPage = lazyPage(() => import('./features/print/ContractPrintPage').then((m) => m.ContractPrintPage));
const MemberRefundPrintPage = lazyPage(() => import('./features/print/MemberRefundPrintPage').then((m) => m.MemberRefundPrintPage));
const RefundPrintPage = lazyPage(() => import('./features/print/RefundPrintPage').then((m) => m.RefundPrintPage));
const CupLabelsPrintPage = lazyPage(() => import('./features/print/CupLabelsPrintPage').then((m) => m.CupLabelsPrintPage));
const PrebillPrintPage = lazyPage(() => import('./features/print/PrebillPrintPage').then((m) => m.PrebillPrintPage));
const PrintWaitPage = lazyPage(() => import('./features/print/PrintWaitPage').then((m) => m.PrintWaitPage));
const PrepayPrintPage = lazyPage(() => import('./features/print/PrepayPrintPage').then((m) => m.PrepayPrintPage));
const AwayPrintPage = lazyPage(() => import('./features/print/AwayPrintPage').then((m) => m.AwayPrintPage));
const CashierKeysPrintPage = lazyPage(() => import('./features/print/CashierKeysPrintPage').then((m) => m.CashierKeysPrintPage));
const SettlementPrintPage = lazyPage(() => import('./features/print/SettlementPrintPage').then((m) => m.SettlementPrintPage));
const PatrolCodesPrintPage = lazyPage(() => import('./features/patrol/CodesPrintPage').then((m) => m.PatrolCodesPrintPage));
const ShiftPrintPage = lazyPage(() => import('./features/print/ShiftPrintPage').then((m) => m.ShiftPrintPage));
const RoomOpenPrintPage = lazyPage(() => import('./features/print/RoomOpenPrintPage').then((m) => m.RoomOpenPrintPage));
const RoomWaitPrintPage = lazyPage(() => import('./features/print/RoomWaitPrintPage').then((m) => m.RoomWaitPrintPage));
const RoomUsagePrintPage = lazyPage(() => import('./features/print/RoomUsagePrintPage').then((m) => m.RoomUsagePrintPage));
const RoomOvernightPrintPage = lazyPage(() => import('./features/print/RoomOvernightPrintPage').then((m) => m.RoomOvernightPrintPage));
const LocalPrintSetupPage = lazyPage(() => import('./features/print/LocalPrintSetupPage').then((m) => m.LocalPrintSetupPage));
const TestReceiptPrintPage = lazyPage(() => import('./features/print/TestPrintPages').then((m) => m.TestReceiptPrintPage));
const TestLabelPrintPage = lazyPage(() => import('./features/print/TestPrintPages').then((m) => m.TestLabelPrintPage));
// ERP 工作区
// 供应商在线对账确认（8.0.7 2.6）：供应商打开链接，不用登录
const ReconPublicPage = lazyPage(() => import('./features/payables/ReconPublicPage').then((m) => m.ReconPublicPage));
const DrinkPublicPage = lazyPage(() => import('./features/print-design/DrinkPublicPage').then((m) => m.DrinkPublicPage));
const InvoiceQrPublicPage = lazyPage(() => import('./features/sales-invoices/InvoiceQrPublicPage').then((m) => m.InvoiceQrPublicPage));
const SupplierPublicPage = lazyPage(() => import('./features/purchasing/SupplierPublicPage').then((m) => m.SupplierPublicPage));
// 8.2.19：客人扫水吧小票二维码看取餐进度（不登录）
const PickupPublicPage = lazyPage(() => import('./features/dining/PickupPublicPage').then((m) => m.PickupPublicPage));
const ShopPage = lazyPage(() => import('./features/shop/ShopPage').then((m) => m.ShopPage));
const ErpShell = lazyPage(() => import('./features/erp/ErpShell').then((m) => m.ErpShell));
// WCP 的外壳（店主 2026-11-24）：办公不再套 CRM 的侧栏
const CanteenTerminalPage = lazyPage(() => import('./features/canteen-terminal/CanteenTerminalPage').then((m) => m.CanteenTerminalPage));
const WcpEntry = lazyPage(() => import('./features/oa/OfficePages').then((m) => m.WcpEntry));
const WcpShell = lazyPage(() => import('./features/oa/WcpShell').then((m) => m.WcpShell));
const ErpHome = lazyPage(() => import('./features/erp/ErpHome').then((m) => m.ErpHome));
const ErpSettingsPage = lazyPage(() => import('./features/erp/ErpSettingsPage').then((m) => m.ErpSettingsPage));
const ErpModulesMoved = lazyPage(() => import('./features/erp/ErpSettingsPage').then((m) => m.ErpModulesMoved));
const ExpensesPage = lazyPage(() => import('./features/expenses/ExpensesPage').then((m) => m.ExpensesPage));
const ClaimFormPage = lazyPage(() => import('./features/expenses/ClaimFormPage').then((m) => m.ClaimFormPage));
const PettyPage = lazyPage(() => import('./features/expenses/PettyPage').then((m) => m.PettyPage));
const PettyAccountsPage = lazyPage(() => import('./features/expenses/PettyAccountsPage').then((m) => m.PettyAccountsPage));
const BudgetsPage = lazyPage(() => import('./features/expenses/BudgetsPage').then((m) => m.BudgetsPage));
const AssetsPage = lazyPage(() => import('./features/assets/AssetsPage').then((m) => m.AssetsPage));
const LinenPage = lazyPage(() => import('./features/linen/LinenPage').then((m) => m.LinenPage));
const CostCardsPage = lazyPage(() => import('./features/cost-cards/CostCardsPage').then((m) => m.CostCardsPage));
const PettyUsesPage = lazyPage(() => import('./features/expenses/PettyUsesPage').then((m) => m.PettyUsesPage));
const PlaceLabelsPrintPage = lazyPage(() => import('./features/dept-assets/PlaceLabelsPrintPage').then((m) => m.PlaceLabelsPrintPage));
const AssetLabelsPrintPage = lazyPage(() => import('./features/assets/AssetLabelsPrintPage').then((m) => m.AssetLabelsPrintPage));
const ReceivablesPage = lazyPage(() => import('./features/receivables/ReceivablesPage').then((m) => m.ReceivablesPage));
const InvoicesPage = lazyPage(() => import('./features/invoices/InvoicesPage').then((m) => m.InvoicesPage));
const SalesInvoicesPage = lazyPage(() => import('./features/sales-invoices/SalesInvoicesPage').then((m) => m.SalesInvoicesPage));
const BankPage = lazyPage(() => import('./features/bank/BankPage').then((m) => m.BankPage));
const RequestsPage = lazyPage(() => import('./features/requests/RequestsPage').then((m) => m.RequestsPage));
const RequestFormPage = lazyPage(() => import('./features/requests/RequestFormPage').then((m) => m.RequestFormPage));
const RequestSheetImportPage = lazyPage(() => import('./features/requests/RequestSheetImportPage').then((m) => m.RequestSheetImportPage));
const DeptCostPage = lazyPage(() => import('./features/dept-cost/DeptCostPage').then((m) => m.DeptCostPage));
const DeptCountPage = lazyPage(() => import('./features/dept-count/DeptCountPage').then((m) => m.DeptCountPage));
const CountPage = lazyPage(() => import('./features/dept-count/DeptCountPage').then((m) => m.CountPage));
const CountSpotPage = lazyPage(() => import('./features/dept-count/CountSpotPage').then((m) => m.CountSpotPage));
const CountCheckPage = lazyPage(() => import('./features/dept-count/CountCheckPage').then((m) => m.CountCheckPage));
const CountOverviewPage = lazyPage(() => import('./features/dept-count/CountOverviewPage').then((m) => m.CountOverviewPage));
const MissingAssetsPage = lazyPage(() => import('./features/dept-count/CountOverviewPage').then((m) => m.MissingAssetsPage));
const DeptInboundPage = lazyPage(() => import('./features/dept-inbound/DeptInboundPage').then((m) => m.DeptInboundPage));
const InboundFormPage = lazyPage(() => import('./features/dept-inbound/InboundFormPage').then((m) => m.InboundFormPage));
const DeptRequestPage = lazyPage(() => import('./features/dept-request/DeptRequestPage').then((m) => m.DeptRequestPage));
const DeptAssetsPage = lazyPage(() => import('./features/dept-assets/DeptAssetsPage').then((m) => m.DeptAssetsPage));
const DeptDocFormPage = lazyPage(() => import('./features/dept-stock/DeptDocFormPage').then((m) => m.DeptDocFormPage));
const PurchaseLedgerPage = lazyPage(() => import('./features/purchase-ledger/PurchaseLedgerPage').then((m) => m.PurchaseLedgerPage));
const AuditPage = lazyPage(() => import('./features/purchase-ledger/AuditPage').then((m) => m.AuditPage));
const LegacyPage = lazyPage(() => import('./features/legacy/LegacyPage').then((m) => m.LegacyPage));
const ContractsPage = lazyPage(() => import('./features/contracts/ContractsPage').then((m) => m.ContractsPage));
const ContractDetailPage = lazyPage(() => import('./features/contracts/ContractDetailPage').then((m) => m.ContractDetailPage));
const ContractFormPage = lazyPage(() => import('./features/contracts/ContractFormPage').then((m) => m.ContractFormPage));
const PaymentsPage = lazyPage(() => import('./features/payments/PaymentsPage').then((m) => m.PaymentsPage));
const PaymentRequestPage = lazyPage(() => import('./features/payments/PaymentRequestPage').then((m) => m.PaymentRequestPage));
const PaymentRequestFormPage = lazyPage(() => import('./features/payments/PaymentRequestFormPage').then((m) => m.PaymentRequestFormPage));
const DocFormPage = lazyPage(() => import('./features/inventory/DocFormPage').then((m) => m.DocFormPage));
const InventoryPage = lazyPage(() => import('./features/inventory/InventoryPage').then((m) => m.InventoryPage));
const InfoPage = lazyPage(() => import('./features/inventory/InfoPage').then((m) => m.InfoPage));
const UsagePage = lazyPage(() => import('./features/inventory/UsagePage').then((m) => m.UsagePage));
const TodoPage = lazyPage(() => import('./features/inventory/TodoPage').then((m) => m.TodoPage));
const ApprovalsPage = lazyPage(() => import('./features/approvals/ApprovalsPage').then((m) => m.ApprovalsPage));
const PurchasingPage = lazyPage(() => import('./features/purchasing/PurchasingPage').then((m) => m.PurchasingPage));
const PoFormPage = lazyPage(() => import('./features/purchasing/PoFormPage').then((m) => m.PoFormPage));
const OrderedPage = lazyPage(() => import('./features/purchasing/OrderedPage').then((m) => m.OrderedPage));
const SuggestionsPage = lazyPage(() => import('./features/purchasing/SuggestionsPage').then((m) => m.SuggestionsPage));
const SourcingPage = lazyPage(() => import('./features/purchasing/SourcingPage').then((m) => m.SourcingPage));
const SourcingDetailPage = lazyPage(() => import('./features/purchasing/SourcingPage').then((m) => m.SourcingDetailPage));
const UrgentPage = lazyPage(() => import('./features/purchasing/UrgentPage').then((m) => m.UrgentPage));
const RequestImportPage = lazyPage(() => import('./features/purchasing/RequestImportPage').then((m) => m.RequestImportPage));
const ComparePage = lazyPage(() => import('./features/purchasing/ComparePage').then((m) => m.ComparePage));
const PriceDiffsPage = lazyPage(() => import('./features/inventory/PriceDiffs').then((m) => m.PriceDiffsPage));
const ScoresPage = lazyPage(() => import('./features/purchasing/ScoresPage').then((m) => m.ScoresPage));
const UrgentDocFormPage = lazyPage(() => import('./features/inventory/DocFormPage').then((m) => m.UrgentDocFormPage));
const DirectDocFormPage = lazyPage(() => import('./features/inventory/DocFormPage').then((m) => m.DirectDocFormPage));
const OldStockPage = lazyPage(() => import('./features/inventory/old-stock/OldStockPage').then((m) => m.OldStockPage));
const LedgerImportPage = lazyPage(() => import('./features/inventory/LedgerImportPage').then((m) => m.LedgerImportPage));
const MaterialImportPage = lazyPage(() => import('./features/inventory/MaterialImportPage').then((m) => m.MaterialImportPage));
const SupplierImportPage = lazyPage(() => import('./features/inventory/SupplierImportPage').then((m) => m.SupplierImportPage));
const PayablesPage = lazyPage(() => import('./features/payables/PayablesPage').then((m) => m.PayablesPage));
const PaymentFormPage = lazyPage(() => import('./features/payables/PaymentFormPage').then((m) => m.PaymentFormPage));
const ImportPage = lazyPage(() => import('./features/payables/ImportPage').then((m) => m.ImportPage));
// 菜品管理的单独入口（8.1.15）：只有菜品权限、进不了餐饮的岗位用；别的人在餐饮的「菜品管理」页签里
const DishesPage = lazyPage(() => import('./features/dining/DishesPage').then((m) => m.DishesPage));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 明确的拒绝不再取；系统忙、太频繁、过载在请求里已经重发过，不再叠一层；其余最多 2 次，间隔带随机（8.1.3 WL5）
      retry: shouldRetryQuery,
      retryDelay: queryRetryDelay,
      refetchOnWindowFocus: true,
      staleTime: 5_000,
    },
  },
});

/** 登录守卫：未登录跳转登录页；首次登录强制修改密码。shell：app 为门店（带导航栏），admin 为管理后台，erp 为 ERP 工作区，bare 用于打印页 */
function AuthGate({ shell = 'app' }: { shell?: 'app' | 'admin' | 'erp' | 'wcp' | 'bare' }) {
  const session = useSessionQuery();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();

  // 登录后回到原来那一页：路径、查询参数、# 都带上（测试会话报告：未登录打开书签，会话接口的 401 先把人送到登录页、没带原页面，登录后落在门户）
  const here = location.pathname + location.search + location.hash;
  const hereRef = useRef(here);
  hereRef.current = here;

  useEffect(
    () =>
      onAuthError((error) => {
        if (error.status === 401) {
          // 本来登录着、会话失效了才写「登录已过期」；没登录就打开的（员工扫码打开 /oa 等）只是去登录
          const expired = !!qc.getQueryData(qk.session);
          qc.clear();
          navigate('/login', { replace: true, state: { expired, from: hereRef.current } });
        } else {
          void qc.invalidateQueries({ queryKey: qk.session });
        }
      }),
    [navigate, qc],
  );

  useEffect(() => {
    if (session.data) setDisplayTimeZone(session.data.timezone);
  }, [session.data]);

  if (session.isPending) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-paper">
        <LogoMark className="size-12 animate-pulse" />
        <Spinner />
      </div>
    );
  }
  // 只有 401 才是会话失效：服务器一时出错、断网时不跳登录页，已打开的页面与没提交的内容保留（PR #13 P2-2）
  const expired = session.error instanceof ApiError && session.error.status === 401;
  if (!session.data && session.error && !expired) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-paper px-6 text-center" data-testid="session-unavailable">
        <LogoMark className="size-12" />
        <p className="text-[16px] font-bold text-ink">暂时连不上服务器</p>
        <p className="max-w-sm text-[13px] text-ink-3">登录状态没有丢，稍后重试即可；一直连不上请联系值班经理。</p>
        <Button variant="primary" loading={session.isFetching} onClick={() => void session.refetch()}>
          重试
        </Button>
      </div>
    );
  }
  if (!session.data || expired) {
    return <Navigate to="/login" replace state={{ from: here }} />;
  }
  if (session.data.staff.mustChangePassword) {
    return (
      <SessionProvider value={session.data}>
        <ChangePasswordPage forced />
      </SessionProvider>
    );
  }
  // 老账号这一版以后第一次登录先选新岗位（8.1.18，GW7）
  if (session.data.staff.needsPosition) {
    return (
      <SessionProvider value={session.data}>
        <ChoosePositionPage />
      </SessionProvider>
    );
  }
  // 内容区出错只换掉内容区（8.1.3 WL7）：导航还能用，换页面自动重置；后台、ERP 的在各自的外壳里包
  return (
    <SessionProvider value={session.data}>
      {shell === 'bare' ? (
        <ErrorBoundary resetKey={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      ) : shell === 'admin' ? (
        <AdminShell />
      ) : shell === 'erp' ? (
        <ErpShell />
      ) : shell === 'wcp' ? (
        <WcpShell>
          <ErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </WcpShell>
      ) : (
        <AppShell>
          <ErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </AppShell>
      )}
    </SessionProvider>
  );
}

// 收藏夹和旧链接也在挂载页面、发起查询前拦住。门店首页会自动进入 ERP，拒绝时留在 ERP 首页。
function PurchaseReadGate() {
  const can = useCan();
  return canReadPurchaseOrders(can) ? <Outlet /> : <Navigate to="/erp" replace />;
}

/** 首页：前台进入会员工作台；只用 ERP 的人（库存、采购、货款职责）直接进 ERP 的第一个模块；只管厨房的岗位进入餐饮，只管客房打扫的进入客房 */
function Home() {
  const can = useCan();
  const erp = useErpAccess();
  const session = useOptionalSession();
  const dining = session?.dining ?? false;
  if (can('member.read')) return <WorkbenchPage />;
  // 设计师（8.1.1）：只进工作台
  if (can('studio.edit') && !can('frontdesk.read')) return <Navigate to="/admin/studio" replace />;
  // 「点餐平板」账号（8.0.10）：只能打开点餐页，登录后直接进去
  if (homeIsEmenu(can)) return <Navigate to="/emenu" replace />;
  // 「包房终端」账号（店主 2026-12-09，docs/ROOM_TERMINAL.md）：技师房里的平板，登录后直接进包房终端
  if (homeIsRoomTerminal(can)) return <Navigate to="/room-terminal" replace />;
  // 他店查询（v0.7.23）：另一家店的同事只能查会员档阶
  if (can('member.lookup')) return <Navigate to="/crm/lookup" replace />;
  if (erp.landing) return <Navigate to={erp.landing} replace />;
  // 管家（8.0.12）：后勤岗位加了管家职责的，登录后直接进管家部。排在「点餐平板」「他店查询」「只用 ERP」之后——
  // 原来排在最前面：以后给别的岗位勾上管家部的查看权限，平板、库管、采购登录都会被带到管家部（整改）
  if (can('concierge.read')) return <Navigate to="/crm/concierge" replace />;
  // 店主 2026-12-15（@shared/store-sections）：餐饮、康美养生按部门分——不归自己部门的不落到那一页，落到侧栏里第一个能用的页面
  const inSection = (x: DeptSection) => !session || sectionAllowed(session.staff, x);
  const firstStore = () => (session ? visibleStoreNav(can, session).flatMap((d) => d.items)[0]?.to : undefined);
  if (dining && (can('dining.kitchen') || can('dining.order'))) {
    if (inSection('dining')) return <Navigate to="/crm/dining" replace />;
    const to = firstStore();
    if (to) return <Navigate to={to} replace />;
  }
  if (session?.rooms && (can('room.operate') || can('room.housekeep'))) {
    if (inSection('kangmei')) return <Navigate to="/crm/room-center" replace />;
    const to = firstStore();
    if (to) return <Navigate to={to} replace />;
  }
  if (erp.canEnter) return <Navigate to="/erp" replace />;
  // 只有「看对客导览」的账号（门店大屏）：直接进大屏的「对客导览」那块屏，按 F10 全屏（8.3.55 起旧版大屏模式删了，店主 2026-12-04 QM15）
  if (can('guide.view')) return <Navigate to={SCREEN_PATHS.guide} replace />;
  return <Navigate to="/crm/password" replace />;
}

/**
 * 原来的「客房」页（/rooms）8.1.16 起并进了房态中心（docs/ROOM_CENTER_V8115.md 第 7 节）：带上查询参数跳过去——
 * 房态看板 → 「客房」页签，派对房看板 → 派对房的页签，平面图 → 「视图 → 平面图」；预约到店（booking）、结果待确认（resume）照旧
 */
/** 跳到别的地址，查询参数与 # 照带（换过去的 /crm/new/* 跳回原地址用） */
function KeepQueryNavigate({ to }: { to: string }) {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: to, search, hash }} replace />;
}

/** 以前的「本部门小仓」地址换到「部门资产」：后半截、查询参数与 # 都照带 */
function DeptStockNavigate() {
  const { pathname } = useLocation();
  return <KeepQueryNavigate to={pathname.replace('/erp/dept-stock', '/erp/dept-assets')} />;
}

/** 发卡台（8.3.36 I10）：?tab=tags 是「柜况」页签，?tab=groups 是「团队」，?tab=master 是「万能卡」，别的是发牌 */
function FrontdeskEntry() {
  const [params] = useSearchParams();
  const tab = params.get('tab');
  return tab === LOCKER_TAB ? <LockerDeskPage /> : tab === GROUP_TAB ? <GroupDeskPage /> : tab === MASTER_TAB ? <MasterTagsDeskPage /> : <IssueDeskPage />;
}

/** 原柜况地址跳到发卡台的「柜况」页签：别的查询参数与 # 照带 */
function LockerTabNavigate() {
  const { search, hash } = useLocation();
  const params = new URLSearchParams(search);
  params.set('tab', LOCKER_TAB);
  return <Navigate to={{ pathname: FRONTLINE_PATHS.frontdesk, search: `?${params}`, hash }} replace />;
}

/**
 * 合并页的两个地址（docs/FRONTLINE_MERGE.md 第 1 节）。8.3.25 起都换过去、旧版都删了（店主 2026-12-03 QM9、QM10）：
 * 原地址是新版，/crm/new/* 跳回原地址（查询参数照带：站内通知、书签里还有）。
 */
function replacedRoutes(key: MergeKey, newPage: ReactNode): RouteObject[] {
  const p = MERGE_PAGES[key];
  const at = (path: string) => path.replace(/^\/crm\//, '');
  return [
    { path: at(p.orig), element: newPage },
    { path: at(p.newAt), element: <KeepQueryNavigate to={p.orig} /> },
  ];
}

/**
 * 「原地址-old」（8.3.18–8.3.24 旧版的地址；8.3.25 起旧版都删了，店主 2026-12-03 QM9、QM10）：书签、站内通知里还有，
 * 去掉 -old 跳回原地址，查询参数与 # 照带。只这一条，不按页登记（frontlinePaths.ts 的 oldAddressTarget）；登录以前就跳，登录后回到原地址
 */
function CrmGate() {
  const { pathname, search, hash } = useLocation();
  const orig = oldAddressTarget(pathname);
  return orig ? <Navigate to={{ pathname: orig, search, hash }} replace /> : <AuthGate />;
}

/**
 * 餐饮几页、吧台、平板上菜的 /crm/new/*：换进餐饮页签以后跳到那个页签（查询参数照带），没换的照旧画新版。
 * 换进页签以后新版由餐饮页（DiningPage）在页签下面画。
 */
function newAtRoute(key: Exclude<FrontlineKey, MergeKey>, newPage: ReactNode): RouteObject {
  return { path: FRONTLINE_PAGES[key].newAt.replace(/^\/crm\//, ''), element: isSwitched(key) ? <KeepQueryNavigate to={FRONTLINE_PATHS[key]} /> : newPage };
}

function RoomsMoved() {
  const { search } = useLocation();
  const next = new URLSearchParams(search);
  const view = next.get('view');
  next.delete('view');
  if (view === 'map') next.set('view', 'map');
  else if (!next.has('resume') && !next.has('booking')) next.set('tab', view === 'party' ? 'party' : 'hotel');
  const q = next.toString();
  return <Navigate to={`/crm/room-center${q ? `?${q}` : ''}`} replace />;
}

/** 门店的旧地址 /dashboard、/dashboard/<页签>：看板 2026-11-10 起在后台「数据看板」，带上页签与查询参数跳过去 */
function DashboardMoved() {
  const { tab } = useParams();
  const { search } = useLocation();
  return <Navigate to={`${ADMIN_SECTIONS.dashboard.path}${tab ? `/${tab}` : ''}${search}`} replace />;
}

/** 预约技师的旧地址 /crm/bookings/technicians[/<页签>]（店主 2026-12-14 TB1 挪到技师组）：带上页签与查询参数跳到 /crm/tech-bookings */
function TechBookingsMoved() {
  const { tab } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: `/crm/tech-bookings${tab ? `/${tab}` : ''}`, search, hash }} replace />;
}

/** 差评评查旧地址 /crm/cs-reviews[/<页签>]（2026-12-15 迁至 WCP 应用工作台 /admin/cs-reviews）：带上页签与查询参数跳过去 */
function CsReviewsMoved() {
  const { tab } = useParams();
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: `${ADMIN_SECTIONS.csReviews.path}${tab ? `/${tab}` : ''}`, search, hash }} replace />;
}

/** CRM 的页面搬到 /crm 以前的第一段地址（店主 2026-11-24，docs/BOARDS.md 第 8 节） */
const CRM_MOVED = [
  'frontdesk',
  'cashier',
  'clockroom',
  'announcer',
  'tech-board',
  'dining',
  'room-center',
  'rooms',
  'bookings',
  'coupon-issue',
  'parking-log',
  'concierge',
  'customer',
  'platform',
  'guide',
  'devices',
  'ledger',
  'settlement',
  'shift',
  'dashboard',
  'lookup',
  'technicians',
  'password',
  'dishes',
] as const;

/** 旧地址跳到 /crm 下面：路径、查询参数、# 都带上 */
function ToCrm() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={`/crm${pathname}${search}${hash}`} replace />;
}

const router = createBrowserRouter([
  { path: '/login', element: <LoginPage /> },
  // 网络与同步（8.1.3 WL12）：不用登录也能打开——断网、登录页出问题时也要看得到
  { path: '/network', element: <NetworkPage /> },
  { path: '/r/:token', element: <ReconPublicPage /> },
  // 8.3.35 I20：结账单上的开票码（客人扫码，不用登录）
  { path: '/d/:code', element: <DrinkPublicPage /> },
  { path: '/p/invoice/:token', element: <InvoiceQrPublicPage /> },
  // 8.0.21 供应商门户：报价、订单确认、发货预告（不用登录）
  { path: '/s/:token', element: <SupplierPublicPage /> },
  { path: '/q/:token', element: <PickupPublicPage /> },
  {
    path: '/print',
    element: <AuthGate shell="bare" />,
    children: [
      { path: 'checkout/:id', element: <CheckoutPrintPage /> },
      { path: 'refund/:id', element: <RefundPrintPage /> },
      { path: 'member-refund/:id', element: <MemberRefundPrintPage /> },
      // 杯贴（8.2.30）：一单的饮品一杯一张
      { path: 'cup-labels/:orderNo', element: <CupLabelsPrintPage /> },
      // 收银台「打单」（8.1.44）：几张手牌的预结单
      { path: 'prebill/:ids', element: <PrebillPrintPage /> },
      // 打单并锁单先占住的打印窗口（店主 2026-12-21 现场：原来的空白窗口被 Windows 外壳拦下）：锁好账再跳到上面的预结单
      { path: 'wait', element: <PrintWaitPage /> },
      // 收银台「预付当前消费」的确认单（8.3.28 I05）：明细、这笔预付、客人签字
      { path: 'prepay/:visitId/:depositId', element: <PrepayPrintPage /> },
      // 锁牌外出的手牌保管条（收银台改版 CX35）：几个人一起外出的打在一张上
      { path: 'away/:visitIds', element: <AwayPrintPage /> },
      // 收银台快捷键表（CX59 G5，A4）：贴在收银机旁
      { path: 'cashier-keys', element: <CashierKeysPrintPage /> },
      // 客诉台账（8.2.3，A4）
      { path: 'complaints/:from/:to/:status', element: <ComplaintsPrintPage /> },
      // 差评公示单（代码包第二版 2026-12-14，A4）：公示栏的筛选或勾选的几条
      { path: 'cs-reviews', element: <CsReviewsPrintPage /> },
      { path: 'shift/:id', element: <ShiftPrintPage /> },
      { path: 'settlement/:date', element: <SettlementPrintPage /> },
      // 员工食堂的开通卡片（A4）
      { path: 'patrol-codes/:ids', element: <PatrolCodesPrintPage /> },
      // 资产标签（8.0.7）
      { path: 'asset-labels/:ids', element: <AssetLabelsPrintPage /> },
      // 小仓位置的二维码（docs/DEPT_ASSETS.md 第 4 节）
      { path: 'dept-places/:dept', element: <PlaceLabelsPrintPage /> },
      // 本机打印（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：这台电脑的标签纸、资产标签排版；试打小票与标签
      { path: 'setup', element: <LocalPrintSetupPage /> },
      { path: 'test-receipt', element: <TestReceiptPrintPage /> },
      { path: 'test-label', element: <TestLabelPrintPage /> },
      // 合同（8.0.21）：A4，打印或存为 PDF
      { path: 'contract/:id', element: <ContractPrintPage /> },
      // 康美部出单（2026-12-20，80mm 汤崎极简高定风）：开房派钟单、排队等房凭条/到号领位单、包房派对房开房单、留夜确认单
      { path: 'room-open/:spaces', element: <RoomOpenPrintPage /> },
      { path: 'room-wait/:id', element: <RoomWaitPrintPage /> },
      { path: 'room-usage/:id', element: <RoomUsagePrintPage /> },
      { path: 'room-overnight/:spaceId/:visitId', element: <RoomOvernightPrintPage /> },
    ],
  },
  // 对客导览的大屏模式（v0.7.19）8.3.55 删了（店主 2026-12-04 QM15）：书签、导览屏上开着的跳到新版大屏的「对客导览」，按 F10 全屏
  { path: '/guide/screen', element: <Navigate to={SCREEN_PATHS.guide} replace /> },
  // 平板点餐页（8.0.10）：整页是设计师的电子菜单，没有门店系统的导航
  { path: '/emenu', element: <AuthGate shell="bare" />, children: [{ index: true, element: <EmenuPage /> }] },
  // 包房技师终端（店主 2026-12-09 / 2026-12-28，docs/ROOM_TERMINAL.md）：
  // 持有 yuzu_panel_device 免登钥匙或 ?panel=1 的面板经 RoomTerminalGate 免登录直进；普通浏览器走传统 AuthGate
  {
    path: '/room-terminal',
    element: <RoomTerminalGate fallback={<AuthGate shell="bare" />} />,
    children: [{ index: true, element: <RoomTerminalPage /> }],
  },
  // 旧座位屏已废除（店主 2026-12-22 技师 0→1 断点 5），书签或旧设备地址自动跳到新版休息按摩 APK
  { path: '/seat-screen', element: <Navigate to="/guest-massage/lounge" replace /> },
  { path: '/seat-screen/*', element: <Navigate to="/guest-massage/lounge" replace /> },
  // 对客按摩双 APK（包房按摩 / 休息按摩，店主 2026-12-19，方式 C）：深咖黑金对客界面，员工固定权限卡解锁 + 客人刷手牌下单。
  // 电视不登录（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节）：凭设备钥匙认位置，没绑的显示终端号、在后台绑，所以不套登录守卫
  { path: '/netcafe/seat', element: <GuestSeatPage /> },
  { path: '/netcafe/manage', element: <AuthGate shell="bare" />, children: [{ index: true, element: <NetcafeAdminPage /> }] },
  { path: '/netcafe/desk', element: <AuthGate shell="bare" />, children: [{ index: true, element: <NetcafeDeskPage /> }] },
  { path: '/guest-massage', element: <Navigate to="/guest-massage/room" replace /> },
  { path: '/guest-massage/room', element: <GuestMassageDeviceGate mode="room" /> },
  { path: '/guest-massage/lounge', element: <GuestMassageDeviceGate mode="lounge" /> },
  // UI 工作台的编辑器（8.1.1，docs/WORKBENCH_V811.md）：整屏的画布；后台「工作台」分区点进来
  { path: '/studio/:surface', element: <AuthGate shell="bare" />, children: [{ index: true, element: <StudioPage /> }] },
  // 手机界面（小程序、员工食堂）的预览（8.1.2）：按预览码画出当时的草稿，375 宽
  { path: '/studio-preview/:surface/:code', element: <AuthGate shell="bare" />, children: [{ index: true, element: <PhonePreviewPage /> }] },
  // 成本卡系统（店主 2026-12-06；2026-12-09 按店主样稿重做，docs/COST_CARDS.md 第 10 节）：整屏的页面，照样稿的顶栏与页签，不套 ERP 侧栏；
  // 能看到哪些页签按后台「账号权限」里的成本卡权限（各部门的板块、外联部的填单换价、管理者的全部）
  { path: '/erp/cost-cards', element: <AuthGate shell="bare" />, children: [{ index: true, element: <CostCardsPage /> }] },
  // 系统门户页（店主 2026-11-24）：打开网址先到这里选板块（CRM、ERP、WCP、Design）；自己有顶栏，不套门店的侧栏。
  // 店主 2026-11-24（docs/BOARDS.md 第 8 节）：门户就是首页 /，CRM 搬到 /crm；原来的 /portal 跳过来
  { path: '/', element: <AuthGate shell="bare" />, children: [{ index: true, element: <PortalPage /> }] },
  { path: '/portal', element: <Navigate to="/" replace /> },
  // 饭堂门口的扫码终端（8.2.43）：设备钥匙登录、只能核餐，不用员工登录（docs/V8243_CANTEEN_TERMINAL.md）
  { path: '/canteen-terminal', element: <CanteenTerminalPage /> },
  // CRM 搬到 /crm 以前的地址（书签、发出去的链接、打印出来的二维码）：带着后面的路径、查询参数和 # 跳到 /crm 下面
  ...CRM_MOVED.map((seg) => ({ path: `/${seg}/*`, element: <ToCrm /> })),
  // WCP（员工工作台，原「办公」）：自己的外壳与侧栏，不再套 CRM 的侧栏（店主 2026-11-24）
  // 8.2.42（店主 2026-11-30）：网页 /oa 打开直接是 WCP 后台；员工个人的 WCP 在员工小程序里（8.2.47 网页上的个人首页 /oa/home 删了，回到 /oa）
  { path: '/oa', element: <AuthGate shell="bare" />, children: [{ index: true, element: <WcpEntry /> }] },
  {
    path: '/oa',
    element: <AuthGate shell="wcp" />,
    children: [{ path: '*', element: <OfficePage /> }],
  },
  { path: '/admin/concierge', element: <Navigate to="/crm/concierge" replace /> },
  { path: '/admin', element: <AuthGate shell="admin" />, children: adminRoutes },
  // ERP 工作区（v0.7.3）：首页、模块设置、营业数据，以及库存、采购、货款、待办（原来的地址不变，门店主导航里不再有）。
  // 页面属于哪个模块按注册表（@shared/erp）里的页面前缀认，模块关着时 ERP 外壳提示没有开启
  // 8.3.7（店主 2026-12-02）：ERP 的页面挂在同一个外壳下（一个不带地址的父路由），换页时左边的侧栏不重新挂载、只换右边的内容区；
  // 归 ERP 的四个后台分区（/admin/stores、/admin/integrations、/admin/opening、/admin/audit）也在这一组里
  {
    element: <AuthGate shell="erp" />,
    children: [
      {
        path: '/erp',
        children: [
          { index: true, element: <ErpHome /> },
          // 8.0.18：ERP 的规则收成「ERP 设置」；模块设置、营业数据、员工食堂、安保巡场的旧地址跳到新位置（docs/IA_V8017.md 第 3.3 节）
          { path: 'settings/:tab?', element: <ErpSettingsPage /> },
          { path: 'modules', element: <ErpModulesMoved /> },
          { path: 'revenue', element: <Navigate to="/admin/dashboard/revenue" replace /> },
          { path: 'expenses', element: <ExpensesPage /> },
          { path: 'expenses/new', element: <ClaimFormPage /> },
          // 费用预算与进项发票台账（8.0.3）
          { path: 'expenses/budgets', element: <BudgetsPage /> },
          { path: 'invoices', element: <InvoicesPage /> },
          { path: 'sales-invoices', element: <SalesInvoicesPage /> },
          { path: 'bank', element: <BankPage /> },
          { path: 'receivables', element: <ReceivablesPage /> },
          { path: 'assets', element: <AssetsPage /> },
          // 布草洗涤（8.0.20）
          { path: 'linen', element: <LinenPage /> },
          // 成本卡系统 2026-12-09 起是整屏的页面（照店主样稿，不套 ERP 侧栏），在下面单独一条；以前的页签地址转过去
          { path: 'cost-cards/:tab', element: <Navigate to="/erp/cost-cards" replace /> },
          { path: 'petty', element: <PettyPage /> },
          { path: 'petty/accounts', element: <PettyAccountsPage /> },
          // 备用金申用（8.1.42 并进备用金，docs/V8142_PETTY.md）；/erp/pool 是 8.1.9–8.1.41 的旧地址，收藏的链接转过来
          { path: 'petty/uses', element: <PettyUsesPage /> },
          { path: 'pool', element: <Navigate to="/erp/petty/uses" replace /> },
          { path: 'requests', element: <RequestsPage /> },
          // 信息管理（店主 2026-12-09《ERP 供应链模块优化》需求 4）：物料、供应商、部门档案与用料扣料
          { path: 'info/:tab?', element: <InfoPage /> },
          // 用料与扣料（店主 2026-12-13：从信息管理拎出来，导航里单独一项、排在成本卡上面）
          { path: 'usage', element: <UsagePage /> },
          // 采购商城（8.1.32，docs/MALL_V8132.md）：选品比价、清单、自主申请、我的需求、需求池、SKU 维护
          { path: 'shop/*', element: <ShopPage /> },
          { path: 'dept-cost', element: <DeptCostPage /> },
          { path: 'dept-inbound', element: <DeptInboundPage /> },
          { path: 'dept-inbound/new/:kind', element: <InboundFormPage /> },
          // 一键申购（docs/DEPT_ASSETS.md 第 7.2 节）
          { path: 'dept-request', element: <DeptRequestPage /> },
          // 部门资产（店主 2026-12-25，docs/DEPT_ASSETS.md）；/erp/dept-stock 是以前的「本部门小仓」，收藏的链接、发出去的提醒都转过来
          { path: 'dept-assets', element: <DeptAssetsPage /> },
          { path: 'dept-assets/new/:type', element: <DeptDocFormPage /> },
          { path: 'dept-assets/docs/:id/edit', element: <DeptDocFormPage /> },
          // 按位置盘点（同上第 5 节）
          { path: 'dept-count', element: <DeptCountPage /> },
          { path: 'dept-count/overview', element: <CountOverviewPage /> },
          { path: 'dept-count/missing', element: <MissingAssetsPage /> },
          { path: 'dept-count/:id', element: <CountPage /> },
          { path: 'dept-count/:id/spot/:placeId', element: <CountSpotPage /> },
          { path: 'dept-count/:id/check', element: <CountCheckPage /> },
          { path: 'dept-stock/*', element: <DeptStockNavigate /> },
          { path: 'requests/new', element: <RequestFormPage mode="new" /> },
          { path: 'requests/import', element: <RequestSheetImportPage /> },
          { path: 'requests/:id/edit', element: <RequestFormPage mode="edit" /> },
          { path: 'ledger', element: <PurchaseLedgerPage /> },
          { path: 'audit', element: <AuditPage /> },
          { path: 'legacy', element: <LegacyPage /> },
          // 合同与法务审查（v0.7.31）
          { path: 'contracts', element: <ContractsPage /> },
          { path: 'contracts/new', element: <ContractFormPage mode="new" /> },
          { path: 'contracts/:id', element: <ContractDetailPage /> },
          { path: 'contracts/:id/edit', element: <ContractFormPage mode="edit" /> },
          { path: 'contracts/:id/change', element: <ContractFormPage mode="change" /> },
          { path: 'contracts/:id/changes/:changeId/edit', element: <ContractFormPage mode="change-edit" /> },
          // 付款流（v0.7.32）
          { path: 'payments', element: <PaymentsPage /> },
          { path: 'payments/requests/new', element: <PaymentRequestFormPage /> },
          { path: 'payments/requests/:id', element: <PaymentRequestPage /> },
          // 员工食堂 · 柚子饭堂（docs/CANTEEN.md）
          { path: 'canteen', element: <Navigate to="/admin/canteen" replace /> },
          { path: 'patrol', element: <Navigate to="/admin/patrol" replace /> },
          { path: '*', element: <Navigate to="/erp" replace /> },
        ],
      },
      ...erpBoardAdminRoutes,
      // 库管入库与台账导入（8.1.9）
      { path: 'inventory/direct/new', element: <DirectDocFormPage /> },
      { path: 'inventory/direct/import', element: <LedgerImportPage /> },
      // key 不同：从入库切到出库是另一页，填的内容不串
      { path: 'inventory/old-stock', element: <OldStockPage key="in" way="in" /> },
      { path: 'inventory/old-stock/out', element: <OldStockPage key="out" way="out" /> },
      // 物料批量导入（8.3.14 FR-04）
      { path: 'inventory/materials/import', element: <MaterialImportPage /> },
      // 供应商按模板导入（需求 10，2026-12-10）：信息管理 → 供应商档案的「按模板导入」
      { path: 'inventory/suppliers/import', element: <SupplierImportPage /> },
      { path: 'inventory/direct/:id/edit', element: <DirectDocFormPage /> },
      { path: 'inventory/new/:type', element: <DocFormPage /> },
      { path: 'inventory/docs/:id/edit', element: <DocFormPage /> },
      { path: 'inventory/:tab?', element: <InventoryPage /> },
      { path: 'todo', element: <TodoPage /> },
      { path: 'approvals', element: <ApprovalsPage /> },
      {
        element: <PurchaseReadGate />,
        children: [
          { path: 'purchasing', element: <PurchasingPage /> },
          { path: 'purchasing/ordered', element: <OrderedPage /> },
          { path: 'purchasing/suggestions', element: <SuggestionsPage /> },
          { path: 'purchasing/sourcing', element: <SourcingPage /> },
          { path: 'purchasing/sourcing/:id', element: <SourcingDetailPage /> },
          { path: 'purchasing/urgent', element: <UrgentPage /> },
        ],
      },
      { path: 'purchasing/new', element: <PoFormPage mode="new" /> },
      // 采购「流程进度」页（8.0.17）：店主 2026-12-09《ERP 供应链模块优化》需求 2 移除页面与页签，旧地址回到采购单；单据里的流程图照旧
      { path: 'purchasing/flow', element: <Navigate to="/purchasing" replace /> },
      // 急采（8.0.1 采购组整改 05：由采购登记、按金额分级审批）
      { path: 'purchasing/urgent/new', element: <UrgentDocFormPage /> },
      { path: 'purchasing/urgent/:id/edit', element: <UrgentDocFormPage /> },
      // 采购规则（8.0.1 采购组整改 01：从 ERP「模块设置」挪过来）
      { path: 'purchasing/rules', element: <Navigate to="/erp/settings/purchase" replace /> },
      // 集采导入（8.0.1 采购组整改 06）
      { path: 'purchasing/import', element: <RequestImportPage /> },
      // 供应商比价看板（8.0.1 采购组整改 07）
      { path: 'purchasing/compare', element: <ComparePage /> },
      { path: 'purchasing/prices', element: <PriceDiffsPage /> },
      { path: 'purchasing/scores', element: <ScoresPage /> },
      { path: 'purchasing/:id/edit', element: <PoFormPage mode="edit" /> },
      { path: 'purchasing/:id/revise', element: <PoFormPage mode="revise" /> },
      { path: 'payables', element: <PayablesPage /> },
      { path: 'payables/pay', element: <PaymentFormPage /> },
      { path: 'payables/import', element: <ImportPage /> },
    ],
  },
  {
    path: '/crm',
    element: <CrmGate />,
    children: [
      { index: true, element: <Home /> },
      // 8.1.15：原「前台」拆成发卡台（/frontdesk，地址沿用）与收银台（/cashier）；两个台共用一个补录纸质单的状态
      {
        element: <DeskLayout />,
        children: [
          // 前端线 8.3.0 的新版发卡台、收银台（共用补录纸质单的状态）；8.3.21 换到原地址，8.3.23 旧版删了
          ...replacedRoutes('frontdesk', <FrontdeskEntry />),
          ...replacedRoutes('cashier', <CashierDeskPage />),
        ],
      },
      // 柜况（8.1.49，docs/LOCKERS_V8149.md）：全店手牌柜此刻的状态，只看；接了柜锁控制器的能远程开柜。
      // 8.3.36（I10）起并进发卡台的「柜况」页签（/crm/frontdesk?tab=tags）：原地址与 /crm/new/lockers 跳过去，查询参数与 # 照带
      { path: 'lockers', element: <LockerTabNavigate /> },
      { path: 'new/lockers', element: <LockerTabNavigate /> },
      // 客诉台账（8.2.3，docs/V8223_FRONTDESK.md 第 3 条）
      ...replacedRoutes('complaints', <ComplaintDeskPage />),
      // 收银申请（8.2.30，docs/V8230_CASHIER.md 第 2 节）：没权限的收银员申请退款、反结账，值班经理批准或驳回
      { path: 'cashier-requests', element: <CashierRequestsPage /> },
      // 退储值审批、每日核对（docs/WALLET_LOTS.md 第 6 节）
      { path: 'refund-requests', element: <RefundRequestsPage /> },
      // 团队预订（8.3.38 I09）：管家套餐与团队预订；按预订发牌在发卡台的「团队」页签（/crm/frontdesk?tab=groups）
      { path: 'group-bookings', element: <GroupBookingsPage /> },
      // 前端线第二波：钟房、房态的新版（两页一起换；8.3.23 换到原地址、旧版删了，QM9、QM10）
      ...replacedRoutes('clockroom', <ClockDeskPage />),
      ...replacedRoutes('rooms', <RoomDeskPage />),
      // 康美养生二级页面：排队等房（店主 2026-12-19，迁移 1027；不另建侧栏模块，从「康美养生」页头进入）
      { path: 'room-center/waits', element: <RoomWaitsPage /> },
      // CRM 房态流程优化 P04 需求 12「项目安排」：几位客人一张表、一次出单（与房态中心同级，docs/CRM_ROOM_FLOW.md 第 10 节）
      { path: 'room-arrange', element: <RoomArrangePage /> },
      // 房态优化需求 9（店主 2026-12-11）：排房、下单、提醒、清扫记录的查询与导出（从房态页 jl 进来）
      { path: 'room-records', element: <RoomRecordsPage /> },
      // 前端线第三波第 1 组：休闲娱乐、沽清的新版（8.3.23 旧版删了）
      ...replacedRoutes('leisure', <LeisureDeskPage />),
      // 第二份文档需求 3（店主 2026-12-09）：休闲娱乐的房间（轰趴房、电竞房……），与「康美养生」同一个页面、只看休闲娱乐部门
      { path: 'leisure/rooms', element: <RoomDeskPage dept="leisure" /> },
      newAtRoute('soldout', <SoldoutDeskPage />),
      newAtRoute('mealgate', <MealGateDeskPage />),
      newAtRoute('tablet', <TabletDeskPage />),
      ...replacedRoutes('pool', <PoolDeskPage />),
      // 大屏（8.3.55 换过去、旧版删了，店主 2026-12-04 QM15）：一页三块屏，各占旧版一页的原地址，选哪块屏看地址；
      // 换屏只换地址、页面不重新画（播报终端、全屏投屏照旧），所以几个地址挂在同一个页面下面；/crm/new/screens 由页面跳到这台电脑上次看的那块
      { element: <ScreenDeskPage />, children: [...Object.values(SCREEN_PATHS), FRONTLINE_PAGES.screens.newAt].map((p) => ({ path: p.replace(/^\/crm\//, '') })) },
      newAtRoute('bar', <BarDeskPage />),
      // 8.3.24 点单、厨房出品，8.3.25 桌台换进餐饮的原页签、旧版删了（QM9、QM10）：/crm/new/* 跳到页签上（查询参数照带），新版由餐饮页画
      { path: 'new/order', element: <KeepQueryNavigate to={FRONTLINE_PATHS.order} /> },
      { path: 'new/kitchen', element: <KeepQueryNavigate to={FRONTLINE_PATHS.kitchen} /> },
      { path: 'new/tables', element: <KeepQueryNavigate to={FRONTLINE_PATHS.tables} /> },
      // 上钟播报（回测整改 P03）从钟房里移出来以前的地址：跳到大屏的「上钟播报」那块屏
      { path: 'clockroom/announcer', element: <Navigate to={SCREEN_PATHS.call} replace /> },
      { path: 'dining/:tab?', element: <DiningPage /> },
      { path: 'rooms', element: <RoomsMoved /> },
      { path: 'bookings', element: <BookingsPage /> },
      // 预约技师（店主 2026-12-13 技师需求第 5 条，docs/TECH_1213.md 第 6 节）：「预约技师」「技师预约查询」两个页签。
      // 店主 2026-12-14（TB1）：挪到主导航「技师」组的「技师预约」，准入跟着它；原来「预约」下面的地址跳过来（页签、查询参数照带）
      { path: 'tech-bookings/:tab?', element: <TechBookingsPage /> },
      { path: 'bookings/technicians/:tab?', element: <TechBookingsMoved /> },
      // 发券（8.0.19，IA4）：批量发券、无记名券从后台「券」挪到门店，会员工作台右上角进
      { path: 'coupon-issue/:tab?', element: <CouponIssuePage /> },
      // 停车登记（8.0.19，IA4）：从后台「会员权益」最下面挪到门店
      { path: 'parking-log', element: <ParkingLogPage /> },
      // 管家部（8.0.12）：门店的工作页面；/admin/concierge 是 Codex 最初放的地址，留着跳过来
      // 8.0.18：哪一页写进地址（/concierge/members、/concierge/praise……），见 Workspace.tsx 的 VIEW_SLUG
      { path: 'concierge/:view?', element: <ConciergePage /> },
      { path: 'customer', element: <CustomerPage /> },
      // 差评公示 2026-12-15 起迁至 WCP 应用工作台（/admin/cs-reviews）；管理旧地址跳过去，/crm/cs-board 保留给全店员工从通知铃铛打开查看与回复
      { path: 'cs-reviews/:tab?', element: <CsReviewsMoved /> },
      { path: 'cs-board', element: <CsBoardPage /> },
      { path: 'platform', element: <PlatformPage /> },
      { path: 'devices', element: <DevicesPage /> },
      { path: 'ledger', element: <LedgerPage /> },
      { path: 'settlement/:date?', element: <SettlementPage /> },
      { path: 'shift', element: <ShiftPage /> },
      // 看板 2026-11-10 起在后台（「数据看板」）：门店的旧地址跳过去，页签与查询参数照带
      { path: 'dashboard/:tab?', element: <DashboardMoved /> },
      { path: 'lookup', element: <LookupPage /> },
      // 技师管理（8.1.15）：技师名册、组别、班次、休假四个页签
      { path: 'technicians/:tab?', element: <TechnicianAdminPage /> },
      // 包房终端的后台（店主 2026-12-09）：终端在不在线、钟房处理申请、响应呼叫、替终端恢复计时、绑定房间
      { path: 'room-terminals', element: <RoomTerminalAdminPage /> },
      { path: 'password', element: <ChangePasswordPage /> },
      { path: 'dishes', element: <DishesPage /> },
      { path: '*', element: <Navigate to="/crm" replace /> },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
]);

/** 当前地址（网络提示条在路由外面，按地址决定缩成角落的小提示、打印页不显示） */
const useRouterPath = () =>
  useSyncExternalStore(
    (fn) => router.subscribe(fn),
    () => router.state.location.pathname,
  );

/** 深浅主题落到 <html> 上（8.1.15）：对客与出纸的页面一律浅色 */
function ThemeHost() {
  useApplyTheme(useRouterPath());
  return null;
}

/** 重复下单提醒的弹窗（防并发 BK7）：全局一个，下单、加项目、派钟的页面共用 */
function RepeatOrderAskHost() {
  return <RepeatOrderAsk path={useRouterPath()} />;
}

/** 同一个浏览器别的标签页改了价格、菜品、房间：这一页的缓存跟着刷新（lib/queryDomains.ts） */
function OtherTabRefresh() {
  useEffect(() => onDomainsChanged((domains) => void refreshFromOtherTab(queryClient, domains)), []);
  return null;
}

function NetworkBannerHost() {
  const path = useRouterPath();
  return <NetworkBanner path={path} openNetwork={() => void router.navigate('/network')} />;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
        <NetworkBannerHost />
        <RepeatOrderAskHost />
        <DeskPresenceHost />
        <ThemeHost />
        <OtherTabRefresh />
      </ToastProvider>
    </QueryClientProvider>
  );
}
