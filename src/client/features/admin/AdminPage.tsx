// 管理后台的路由（v0.6.0）：/admin 下各分区；旧的「管理」页的 /admin/<分区> 地址不变。

import type { RouteObject } from 'react-router';
import { Navigate, useLocation } from 'react-router';
import { lazyPage } from '../../lib/lazyPage';

// 各分区第一次打开时再下载（v0.7.22）；门店前台用不到这些代码
const AdminHome = lazyPage(() => import('./AdminHome').then((m) => m.AdminHome));
// Design 首页（店主 2026-11-24，docs/BOARDS.md 第 3 节）
const DesignHome = lazyPage(() => import('./DesignHome').then((m) => m.DesignHome));
// 素材库（docs/BOARDS.md 第 4 节）
const LibrarySection = lazyPage(() => import('../design/LibrarySection').then((m) => m.LibrarySection));
const AdminPage = lazyPage(() => import('./AdminShell').then((m) => m.AdminPage));
const AuditTab = lazyPage(() => import('./AuditTab').then((m) => m.AuditTab));
const CatalogTab = lazyPage(() => import('./CatalogTab').then((m) => m.CatalogTab));
// 商品库（店主 2026-12-11，docs/PRODUCT_LIBRARY.md）
const ProductLibraryTab = lazyPage(() => import('./ProductLibraryTab').then((m) => m.ProductLibraryTab));
const CouponsSection = lazyPage(() => import('./CouponsSection').then((m) => m.CouponsSection));
// 签赠（8.1.9，docs/GIFTS_V819.md）
const GiftsSection = lazyPage(() => import('../gifts/GiftsSection').then((m) => m.GiftsSection));
// 数据看板（店主 2026-11-10：门店主导航的「看板」整合到后台）
const DashboardPage = lazyPage(() => import('../dashboard/DashboardPage').then((m) => m.DashboardPage));
const DevicesSection = lazyPage(() => import('./DevicesSection').then((m) => m.DevicesSection));
const DictionariesSection = lazyPage(() => import('./DictionariesSection').then((m) => m.DictionariesSection));
const IntegrationsSection = lazyPage(() => import('./IntegrationsSection').then((m) => m.IntegrationsSection));
const DiningSection = lazyPage(() => import('./DiningSection').then((m) => m.DiningSection));
// 电子菜单（8.0.10，docs/EMENU.md）：餐桌平板上的菜单在这里排
const PrintDesignSection = lazyPage(() => import('../print-design/PrintDesignSection').then((m) => m.PrintDesignSection));
const EmenuAdminSection = lazyPage(() => import('../emenu/EmenuAdminSection').then((m) => m.EmenuAdminSection));
const StudioSection = lazyPage(() => import('../studio/StudioSection').then((m) => m.StudioSection));
// 微信小程序（小程序线）
const MpAdminSection = lazyPage(() => import('../mp/MpAdminSection').then((m) => m.MpAdminSection));
const MembershipSection = lazyPage(() => import('../membership/MembershipSection').then((m) => m.MembershipSection));
const GuideSection = lazyPage(() => import('./GuideAdminCard').then((m) => m.GuideSection));
const OpeningTab = lazyPage(() => import('./OpeningTab').then((m) => m.OpeningTab));
const PermissionsSection = lazyPage(() => import('./PermissionsSection').then((m) => m.PermissionsSection));
const RoomsSection = lazyPage(() => import('./RoomsSection').then((m) => m.RoomsSection));
const BookingsSection = lazyPage(() => import('./BookingsSection').then((m) => m.BookingsSection));
const RuleCatalog = lazyPage(() => import('./RuleCatalog').then((m) => m.RuleCatalog));
const RulesTab = lazyPage(() => import('./RulesTab').then((m) => m.RulesTab));
const SpacesSection = lazyPage(() => import('./SpacesSection').then((m) => m.SpacesSection));
const StaffTab = lazyPage(() => import('./StaffTab').then((m) => m.StaffTab));
// 门店与主体（8.0.22）
const StoresSection = lazyPage(() => import('./StoresSection').then((m) => m.StoresSection));
const TagsTab = lazyPage(() => import('./TagsTab').then((m) => m.TagsTab));
const TrainingSection = lazyPage(() => import('../training/TrainingSection').then((m) => m.TrainingSection));
const AcademyAdmin = lazyPage(() => import('../academy/AcademyAdmin').then((m) => m.AcademyAdmin));
const StaffMpSection = lazyPage(() => import('../staffmp/StaffMpSection').then((m) => m.StaffMpSection));
const AppsWorkbench = lazyPage(() => import('./AppsWorkbench').then((m) => m.AppsWorkbench));
const CanteenPage = lazyPage(() => import('../canteen/CanteenPage').then((m) => m.CanteenPage));
const PatrolPage = lazyPage(() => import('../patrol/PatrolPage').then((m) => m.PatrolPage));
const TechMobileAdminPage = lazyPage(() => import('../tech-mobile/TechMobileAdminPage').then((m) => m.TechMobileAdminPage));
const CsReviewsPage = lazyPage(() => import('../cs-reviews/CsReviewsPage').then((m) => m.CsReviewsPage));
// OA 办公（docs/OA.md）：组织架构与员工档案
const OrgSection = lazyPage(() => import('../oa/OrgSection').then((m) => m.OrgSection));
const AttendanceSetupSection = lazyPage(() => import('../oa/AttendanceSetupSection').then((m) => m.AttendanceSetupSection));
const OaApprovalAdminSection = lazyPage(() => import('../oa/ApprovalAdminSection').then((m) => m.ApprovalAdminSection));
const PayrollSection = lazyPage(() => import('../oa/PayrollSection').then((m) => m.PayrollSection));
const AnnouncementsSection = lazyPage(() => import('../oa/AnnouncementsSection').then((m) => m.AnnouncementsSection));
// 对客屏（技师板块第 5 批，docs/TECH_1216.md 第 7 节）：技师榜单的口径
const ScreensSection = lazyPage(() => import('./ScreensSection').then((m) => m.ScreensSection));
const TechniciansSection = lazyPage(() => import('./TechniciansSection').then((m) => m.TechniciansSection));

/** 旧地址跳到新地址，查询参数（?view=list 这类）带过去 */
function MovedWithSearch({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={`${to}${search}`} replace />;
}

export const adminRoutes: RouteObject[] = [
  { index: true, element: <AdminHome /> },
  { path: 'dashboard/:tab?', element: <DashboardPage /> },
  { path: 'settings', element: <RuleCatalog /> },
  // 8.0.17：有二级页签的分区路由写成 `<分区>/:tab?`（/admin/rules/shift）；页签的定义在各分区自己的组件里
  // 8.0.18：库存与采购的规则归 ERP（「ERP 设置 → 库存与审批开关」）；旧地址跳过去
  { path: 'rules/inventory', element: <Navigate to="/erp/settings/inventory" replace /> },
  { path: 'rules/:tab?', element: <RulesTab /> },
  // 数据字典与字段（8.0.21）
  { path: 'dictionaries/:tab?', element: <DictionariesSection /> },
  // 会员体系（8.0.19，IA5）：会员规则、会员权益、渠道与标签合成一个分区的三个页签；旧地址带着查询参数跳过来
  { path: 'membership/:tab?', element: <MembershipSection /> },
  { path: 'benefits', element: <MovedWithSearch to="/admin/membership/benefits" /> },
  { path: 'members', element: <Navigate to="/admin/membership/channels" replace /> },
  // 对客导览（8.0.19）：从空间台账的页签里单列出来
  { path: 'guide', element: <GuideSection /> },
  { path: 'spaces/guide', element: <Navigate to="/admin/guide" replace /> },
  // VIP 柜 8.0.4 起归「会员权益」：旧入口（会员规则、手牌与前台）的「去设置」都跳到这里
  { path: 'vip-lockers', element: <Navigate to="/admin/membership/benefits?view=vip" replace /> },
  { path: 'coupons/:tab?', element: <CouponsSection /> },
  { path: 'gifts/:tab?', element: <GiftsSection /> },
  { path: 'products/:tab?', element: <ProductLibraryTab /> },
  { path: 'catalog/:tab?', element: <CatalogTab /> },
  { path: 'tags/:tab?', element: <TagsTab /> },
  { path: 'technicians/:tab?', element: <TechniciansSection /> },
  { path: 'dining/:tab?', element: <DiningSection /> },
  // 菜品理顺第 2 批（店主 2026-12-13）：「菜品图文」页签取消，图片、英文、介绍在「餐饮 → 菜品管理」改；旧地址跳过去
  { path: 'emenu/:tab?', element: <EmenuAdminSection /> },
  { path: 'print-design/:tab?', element: <PrintDesignSection /> },
  { path: 'design', element: <DesignHome /> },
  { path: 'design/library/:tab?', element: <LibrarySection /> },
  { path: 'studio', element: <StudioSection /> },
  { path: 'rooms/:tab?', element: <RoomsSection /> },
  { path: 'bookings', element: <BookingsSection /> },
  { path: 'spaces/:tab?', element: <SpacesSection /> },
  { path: 'screens/:tab?', element: <ScreensSection /> },
  { path: 'devices/:tab?', element: <DevicesSection /> },
  { path: 'mp', element: <MpAdminSection /> },
  {
    path: 'staff',
    element: (
      <AdminPage section="staff">
        <StaffTab />
      </AdminPage>
    ),
  },
  { path: 'org', element: <OrgSection /> },
  { path: 'attendance/:tab?', element: <AttendanceSetupSection /> },
  { path: 'oa-approvals/:tab?', element: <OaApprovalAdminSection /> },
  { path: 'payroll/:tab?', element: <PayrollSection /> },
  { path: 'training', element: <TrainingSection /> },
  { path: 'academy/:tab?', element: <AcademyAdmin /> },
  { path: 'announcements', element: <AnnouncementsSection /> },
  { path: 'staffmp', element: <StaffMpSection /> },
  { path: 'permissions', element: <PermissionsSection /> },
  // 8.0.18（IA1）：员工食堂、安保巡场从 ERP 挪到后台「人员与行政」
  { path: 'apps', element: <AppsWorkbench /> },
  { path: 'canteen', element: <CanteenPage /> },
  { path: 'patrol', element: <PatrolPage /> },
  { path: 'tech-mobile', element: <TechMobileAdminPage /> },
  { path: 'cs-reviews/:tab?', element: <CsReviewsPage /> },
  { path: '*', element: <Navigate to="/admin" replace /> },
];

/**
 * 归 ERP 的四个分区（门店与主体、对外接口、期初与旧账、操作审计，docs/BOARDS.md 第 2 节）：地址照旧是 /admin/…，
 * 但挂在 ERP 外壳里（店主 2026-12-02：跟「ERP 设置」一样，点了只换右边的内容区，左边还是 ERP 的侧栏）。
 * App.tsx 把它们放进 ERP 那一组路由；路径写全（不在 /admin 下面）。
 */
export const erpBoardAdminRoutes: RouteObject[] = [
  { path: 'admin/stores', element: <StoresSection /> },
  // 对外接口（8.0.21）
  { path: 'admin/integrations', element: <IntegrationsSection /> },
  { path: 'admin/opening/:tab?', element: <OpeningTab /> },
  {
    path: 'admin/audit',
    element: (
      <AdminPage section="audit" wide>
        <AuditTab />
      </AdminPage>
    ),
  },
];
