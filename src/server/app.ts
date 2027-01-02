import { guard } from './auth/guard';
import { jobStatuses } from './jobs';
import { baseServerOptions, installCompression, installErrorHandler, installRequestId } from './lib/http-kit';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import cookie from '@fastify/cookie';
import { z } from 'zod';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { AppConfig } from './config';
import type { Sql } from './db';
import { registerGrantRoutes } from './auth/grants';
import { registerAuthRoutes } from './auth/routes';
import { configureScryptBulkhead } from './auth/password';
import { isValidSessionTokenFormat, loginMark, SESSION_COOKIE, resolveSessionOutcome } from './auth/session';
import { AppError } from './lib/errors';
import { parse } from './lib/validate';
import { initBlobStore } from './lib/blob-store';
import { blobHealthOf, blobOffloadMode } from './modules/blobs';
import { createProtection } from './lib/protect';
import { decodedPath, isApiRequest, routePath } from './lib/paths';
import type { Deps } from './lib/context';
import { DEFAULT_STORE_ID, runInStore } from './lib/store-context';
import { registerAdminRoutes } from './modules/admin';
import { registerPositionCatalogRoutes } from './modules/position-catalog';
import { registerRoomOrderRoutes } from './modules/room-orders';
import { registerPriceCatalogRoutes } from './modules/price-catalog';
import { registerProductLibraryRoutes } from './modules/product-library';
import { registerTechBoardRoutes } from './modules/tech-board';
import { readUpgradeNotice } from './lib/upgradeNotice';
import type { PingReply } from '@shared/resilience';
import { DEFAULT_BRIDGE_PORT } from '@shared/devices';
import { MAC_USB_PRINT_DEFAULT_PORT } from '@shared/mac-usb-print';
import { appManifest } from '@shared/app-manifest';
import { registerAuditRoutes } from './modules/audit';
import { registerClientErrorRoutes } from './modules/client-errors';
import { registerAppDownloadRoutes } from './modules/app-downloads';
import { opsMemorySummary, recordResponse } from './ops/probe-metrics';
import { probeReport } from './ops/probe-report';
import { registerCatalogRoutes } from './modules/catalog';
import { registerCatalogOfficialRoutes } from './modules/catalog-official';
import { registerServiceFeeExemptRoutes } from './modules/service-fee-exempt';
import { registerFrontdeskRoutes } from './modules/frontdesk/routes';
import { noteRejected, registerCashierRequestRoutes } from './modules/frontdesk/index';
import { registerDiningV8230Routes } from './modules/dining-v8230';
import { registerPartHoldRoutes } from './modules/part-hold';
import { registerDeptStockRoutes } from './modules/inventory/dept-stock';
import { registerDocRoutes } from './modules/inventory/docs';
import {
  registerCountRoutes,
  registerDepartmentRoutes,
  registerDeptAssetRoutes,
  registerDeptCostRoutes,
  registerDeptInboundRoutes,
  registerDeptPlaceRoutes,
  registerDeptReturnRoutes,
  registerInboundRoutes,
  registerInTransitRoutes,
  registerMaterialCategoryRoutes,
  registerMaterialSaveRoutes,
  registerPickGroupRoutes,
  registerReceiptPriceRoutes,
  registerRequestStopRoutes,
} from './modules/inventory';
import { registerMasterRoutes } from './modules/inventory/master';
import { registerPayableRoutes } from './modules/inventory/payables';
import { registerCycleRoutes } from './modules/inventory/cycles';
import { registerImportRoutes } from './modules/inventory/imports';
import { registerExpenseRoutes } from './modules/expenses';
import { registerBudgetRoutes } from './modules/budgets';
import { registerInvoiceRoutes } from './modules/invoices';
import { registerErpOpsRoutes } from './modules/erp-ops';
import { registerPurchaseLedgerRoutes } from './modules/purchase-ledger';
import { registerLegacyRoutes } from './modules/legacy';
import { registerRequestRoutes } from './modules/requests';
import { registerRequesterPriceRoutes } from './modules/requester-prices';
import { authenticateMall, isMallPath, registerMallRoutes } from './modules/mall';
import { registerShopRoutes } from './modules/shop';
import { registerDesignRoutes } from './modules/design';
import { registerRequestDispatchRoutes } from './modules/request-dispatch';
import { registerRequestHoldRoutes } from './modules/request-holds';
import { registerDeptRequestRoutes } from './modules/dept-request';
import { registerKeeperOrderRoutes } from './modules/keeper-order';
import { registerRequestReissueRoutes } from './modules/request-reissue';
import { registerRequestStockRoutes } from './modules/request-stock';
import { registerRequestImportRoutes } from './modules/request-import';
import { registerRequestDraftRoutes } from './modules/request-drafts';
import { registerRequestSheetRoutes } from './modules/request-sheet';
import { registerPurchasingRoutes } from './modules/inventory/purchasing';
import { registerUrgentContractRoutes } from './modules/inventory/urgent-contract';
import { registerPurchaseRulesRoutes } from './modules/inventory/purchase-rules';
import { registerFileRoutes } from './modules/inventory/files';
import { registerAttachmentRoutes } from './modules/inventory/attachments';
import { registerAdmissionRoutes } from './modules/inventory/admission';
import { registerScoreRoutes } from './modules/inventory/scores';
import { registerSlowRoutes } from './modules/inventory/slow';
import { registerReconLinkRoutes } from './modules/inventory/recon-links';
import { registerSupplierPortalRoutes } from './modules/inventory/supplier-portal';
import { registerPayTerminalRoutes } from './modules/pay-terminal';
import { registerPayPosRoutes } from './modules/pay-pos';
import { registerPayReconcileRoutes } from './modules/pay-reconcile';
import { registerPlatformVerifyRoutes } from './modules/platform-verify';
import { registerOtaRoutes } from './modules/ota';
import { registerIntegrationsAdminRoutes } from './modules/integrations-admin';
import { registerReceivableRoutes } from './modules/receivables';
import { registerAssetRoutes } from './modules/assets';
import { registerVirtualAssetRoutes } from './modules/virtual-assets';
import { registerExpiryRoutes } from './modules/inventory/expiry';
import { registerCompareRoutes } from './modules/inventory/compare';
import { registerGiftRoutes } from './modules/inventory/gifts';
import { registerTransferRoutes } from './modules/inventory/transfers';
import { registerPettyAccountRoutes } from './modules/petty-accounts';
import { registerPettyUseRoutes } from './modules/petty-uses';
import { registerReplenishRoutes } from './modules/inventory/replenish';
import { registerSourcingRoutes } from './modules/inventory/sourcing';
import { registerPurchaseFlowRoutes } from './modules/purchase-flow';
import { registerPurchaseLookupRoutes } from './modules/purchase-lookup';
import { registerApprovalRoutes } from './modules/approvals/routes';
import { registerContractRoutes } from './modules/contracts/routes';
import { registerTemplateRoutes } from './modules/contracts/templates';
import { registerContractDocRoutes } from './modules/contracts/doc-templates';
import { registerPaymentRoutes } from './modules/payments/routes';
import { registerReportRoutes } from './modules/inventory/reports';
import { registerLedgerRoutes } from './modules/ledger';
import { registerOrderRoutes } from './modules/orders';
import { registerMemberRoutes } from './modules/members';
import { registerMemberTagRoutes } from './modules/member-tags';
import { registerCustomFieldRoutes } from './modules/custom-fields';
import { registerSalesInvoiceRoutes } from './modules/sales-invoices';
import { registerPrintDesign } from './modules/print-design';
import { registerDrinkCards } from './modules/drink-cards';
import { registerDrinkCardImport } from './modules/drink-card-import';
import { registerInvoiceQrRoutes } from './modules/invoice-qr';
import { registerBankRoutes } from './modules/bank';
import { registerPaymentBatchRoutes } from './modules/payment-batches';
import { registerMemberRecordRoutes } from './modules/member-records';
import { registerCouponRoutes } from './modules/coupons';
import { registerCouponLedgerRoutes } from './modules/coupon-ledger';
import { registerGiftCardRoutes } from './modules/gift-cards';
import { registerSignGiftRoutes } from './modules/gifts';
import { registerCampaignRoutes } from './modules/coupon-campaigns';
import { registerGiftOutRoutes } from './modules/gift-outs';
import { registerStockUsageRoutes } from './modules/stock-usage';
import { registerLinenRoutes } from './modules/linen';
import { registerCostCardRoutes } from './modules/cost-cards';
import { registerCostCardImportRoutes } from './modules/cost-card-import/index';
import { registerCostRoutes } from './modules/inventory/cost';
import { registerAutoReplenishRoutes } from './modules/inventory/auto-replenish';
import { registerCouponUsageRoutes } from './modules/coupon-usage';
import { registerMarketingCostRoutes } from './modules/marketing-cost';
import { registerMembershipRoutes } from './modules/membership';
import { registerBenefitRoutes } from './modules/benefits';
import { registerVipLockerRoutes } from './modules/vip-lockers';
import { authenticateLockerBridge, isLockerBridgePath, registerLockerRoutes } from './modules/lockers';
import { registerBenefitTierRoutes } from './modules/benefit-tiers';
import { registerTrialRoutes } from './modules/member-trials';
import { registerDeviceRoutes } from './modules/devices';
import { registerDeviceSheetRoutes } from './modules/device-sheet-import';
import { registerPrinterConfigRoutes } from './modules/printer-config-import';
import { registerOpeningRoutes } from './modules/opening';
import { registerMemberHistoryRoutes } from './modules/member-history';
import { registerPrintRoutes } from './modules/print';
import { registerRoomPrintRoutes } from './modules/room-print';
import { registerShiftRoutes } from './modules/shifts';
import { registerDashboardRoutes } from './modules/dashboard';
import { registerDashboardReportRoutes } from './modules/reports';
import { registerSettingsRoutes } from './modules/settings';
import { registerStoreRoutes } from './modules/stores';
import { registerWecomRoutes } from './modules/wecom';
import { registerAiRoutes } from './modules/ai';
import { registerSettlementRoutes } from './modules/settlement';
import { registerDailySensitiveRoutes } from './modules/daily-sensitive-notice';
import { registerStaffRoutes } from './modules/staff';
import { refreshDepartmentNames } from './lib/org-names';
import { registerOaOrgRoutes } from './modules/oa/org';
import { registerTrainingRoutes } from './modules/training';
import { registerAcademyRoutes } from './modules/academy';
import { registerGovflowRoutes } from './modules/govflow/routes';
import { registerSupplyRoutes } from './modules/govflow/supply';
import { registerAdvanceRoutes } from './modules/govflow';
import { registerPettyRoutes } from './modules/govflow/petty';
import { registerContractRoutes as registerGfContractRoutes } from './modules/govflow/contracts';
import { registerPaymentRoutes as registerGfPaymentRoutes } from './modules/govflow/payments';
import { registerExpenseRoutes as registerGfExpenseRoutes } from './modules/govflow/expense';
import { registerHrRoutes as registerGfHrRoutes } from './modules/govflow/hr';
import { registerOaStaffImportRoutes } from './modules/oa/staff-import';
import { registerOaAttendanceSetupRoutes } from './modules/oa/attendance-setup';
import { registerOaAttendanceDailyRoutes } from './modules/oa/attendance-daily';
import { registerOaAttendanceMonthlyRoutes } from './modules/oa/attendance-monthly';
import { registerOaHolidayRoutes } from './modules/oa/holidays';
import { registerOaImRoutes } from './modules/oa/im';
import { registerOaImGroupRoutes } from './modules/oa/im-groups';
import { registerOaDirectoryRoutes } from './modules/oa/directory';
import { registerOaLeaveRoutes } from './modules/oa/leave';
import { registerOaApprovalRoutes } from './modules/oa/approvals';
import { registerOaApprovalAdminRoutes } from './modules/oa/approval-admin';
import {
  registerOaApprovalDesignerRoutes,
  registerOaJobTitleRoutes,
  registerOaPayrollTechCommissionRoutes,
  registerOaProfileRoutes,
  registerOaStaffOverwriteRoutes,
  registerStaffOrgBriefRoutes,
} from './modules/oa';
import { registerOaPayrollRoutes } from './modules/oa/payroll';
import { registerOaFaceRoutes } from './modules/oa/faces';
import { registerOaPunchRoutes } from './modules/oa/punches';
import { registerOaScheduleRoutes } from './modules/oa/schedules';
import { registerOaScheduleGrantRoutes } from './modules/oa/schedule-grants';
import { registerOaGeoRoutes } from './modules/oa/geo';
import { registerOaNotificationRoutes } from './modules/oa/notifications';
import { registerOaAnnouncementRoutes } from './modules/oa/announcements';
import { registerOaAttachmentRoutes } from './modules/oa/attachments';
import { registerTechnicianRoutes } from './modules/technicians';
import { registerTechnicianAdminRoutes } from './modules/technician-admin';
import { registerTechnicianPerformanceRoutes } from './modules/technician-performance';
import { registerTechnicianDurationAdjustRoutes } from './modules/technician-duration-adjust';
import { registerKangmeiSalesRoutes } from './modules/kangmei-sales';
import { registerShiftEndRoutes } from './modules/technician-shift-end';
import { registerTechnicianRankingRoutes } from './modules/technician-ranking';
import { registerClockroomRoutes } from './modules/clockroom-routes';
import { registerClockroomAlertRoutes } from './modules/clockroom-alerts';
import { registerDiningRoutes } from './modules/dining';
import { registerTableRoutes } from './modules/tables';
import { registerTableImportRoutes } from './modules/tables-import';
import { registerTableChargeRoutes } from './modules/table-charges';
import { registerTablesV8224Routes } from './modules/tables-v8224';
import { registerMealEntryRoutes } from './modules/dining-meals';
import { registerPickupRoutes } from './modules/dining-pickup';
import { registerKitchenOverviewRoutes } from './modules/kitchen-overview';
import { registerKitchenWasteRoutes } from './modules/kitchen-waste';
import { registerCsReviewRoutes } from './modules/cs-reviews';
import { registerKitchenPrintRoutes } from './modules/kitchen-print';
import { registerCupLabelPrintRoutes } from './modules/cup-label-print';
import { registerDining808Routes } from './modules/dining-808';
import { registerDiningReceiptRoutes } from './modules/dining-receipt';
import { registerEmenuRoutes } from './modules/emenu/routes';
import { registerStudioRoutes } from './modules/studio';
import { registerRoomRoutes } from './modules/rooms';
import { setStoreTimeZone } from './lib/dates';
import { registerSpaceRoutes } from './modules/spaces';
import { registerRoomTypeRoutes } from './modules/room-types';
import { registerSpaceImportRoutes } from './modules/space-import';
import { registerFloorplanRoutes } from './modules/floorplans';
import { registerFloorMapRoutes } from './modules/floormap';
import { registerUsageRoutes } from './modules/usages';
import { registerNetcafeRoutes } from './modules/netcafe';
import { registerLeisureRoutes } from './modules/leisure';
import { registerPlayPassRoutes } from './modules/play-pass';
import { registerPoolRoutes } from './modules/pool';
import { registerRoomTerminalRoutes } from './modules/room-terminal';
import { registerGuestMassageRoutes } from './modules/guest-massage';
import { authenticateGuestMassageDevice, authenticateRoomPanelDevice, isGuestMassageDevicePath, isRoomPanelDevicePath, registerRoomPanelDeviceRoutes } from './modules/guest-massage-device';
import { registerBookingRoutes } from './modules/bookings';
import { registerTechBookingRoutes } from './modules/tech-bookings';
import { registerTechMobileAdminRoutes, registerTechMobileRoutes } from './modules/tech-mobile';
import { registerCountCardRoutes } from './modules/count-cards';
import { registerMemberCardRoutes } from './modules/member-cards';
import { registerPlatformRoutes } from './modules/platform-redemptions';
import { registerGuideRoutes } from './modules/guide';
import { registerLocationRoutes } from './modules/locations';
import { registerCommissionRoutes } from './modules/commission';
import { registerCommissionCallRoutes } from './modules/commission-calls';
import { registerTechnicianStatsRoutes } from './modules/technician-stats';
import { registerTechnicianTimeoutRoutes } from './modules/technician-timeouts';
import { registerTechnicianStaffRoutes } from './modules/technician-staff-leave';
import { registerTechnicianWebImportRoutes } from './modules/technician-import-web';
import { registerWalletRoutes } from './modules/wallet';
import { registerMemberRefundRoutes } from './modules/member-refunds';
import { registerLotRefundRoutes } from './modules/lot-refunds';
import { registerRefundApprovalRoutes } from './modules/lot-refund-approval';
import { registerMemberAdminRoutes } from './modules/member-admin';
import { registerErpModuleGate, registerErpRoutes } from './modules/erp';
import { registerMpStaffRoutes } from './modules/mp/staff';
import { registerCanteenAdminRoutes } from './modules/canteen/admin-routes';
import { registerCanteenTerminalRoutes } from './modules/canteen';
import { registerStaffMpAdminRoutes } from './modules/staffmp';
import { registerConciergeRoutes } from './modules/concierge/routes';
import { registerCustomerRoutes } from './modules/customer/routes';
import { registerPatrolAdminRoutes } from './modules/patrol/routes';
import { registerTablesV8115Routes } from './modules/tables-v8115';
import { registerBuffetTableRoutes } from './modules/buffet-tables';
import { registerDiningZoneRoutes } from './modules/dining-zones';
import { registerItemRoomGroupRoutes } from './modules/item-room-groups';
import { registerRoomCloseRoutes } from './modules/room-close';
import { registerDishRoutes } from './modules/dishes';
import { registerDishSheetRoutes } from './modules/dish-sheet';
import { registerDishCleanupRoutes } from './modules/dish-cleanup';
import { registerDishMediaRoutes } from './modules/dish-media';
import { registerDishMediaSheetRoutes } from './modules/dish-media-sheet';
import { registerDishCostRoutes } from './modules/dish-cost';
import { registerRoomCenterRoutes } from './modules/room-center';
import { registerRoomRecordRoutes } from './modules/room-records';
import { registerRoomTreeRoutes } from './modules/room-tree';
import { registerRoomPriceTableRoutes } from './modules/room-price-table';
import { registerRoomPriceRoomRoutes } from './modules/room-price-rooms';
import { registerRoomPriceImportRoutes } from './modules/room-price-import';
import { registerHotelLinkRoutes } from './modules/room-hotel-link';
import { registerRoomPriceSheetRoutes } from './modules/room-price-sheet';
import { registerTablePriceRoutes } from './modules/table-price-sheet';
import { registerSpaceDeleteRoutes } from './modules/space-delete';

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null; // 例如 "null"，按跨站处理
  }
}

/**
 * 页面的内容安全策略（先 Report-Only）：页面、脚本、样式、图片都从本机来；本机 OCR 的识别库要 wasm 与 blob 工人。
 * 门店电脑上的本机设备服务（桥，默认 ws://127.0.0.1:17890，DEFAULT_BRIDGE_PORT）也放行（8.3.43）：改成生效以后读卡、扫码、称重照常报得上来；
 * 哪台电脑在设备页把桥地址改成别的端口，改成生效之前把那个地址加到这里
 */
const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self' ws://127.0.0.1:${DEFAULT_BRIDGE_PORT} ws://localhost:${DEFAULT_BRIDGE_PORT} http://127.0.0.1:${MAC_USB_PRINT_DEFAULT_PORT} http://localhost:${MAC_USB_PRINT_DEFAULT_PORT}`,
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'self'",
  "form-action 'self'",
  'report-uri /api/csp-report',
].join('; ');
/** 探针汇总看最近几小时（1–336，默认 24） */
const ProbeQuery = z.object({ hours: z.coerce.number().int().min(1).max(336).default(24) });
const CspReports = z.union([z.object({ 'csp-report': z.record(z.string(), z.unknown()) }), z.array(z.object({ body: z.record(z.string(), z.unknown()) })).max(5)]);

export async function buildApp(sql: Sql, config: AppConfig): Promise<FastifyInstance> {
  const app = Fastify({
    // 日志脱敏、请求编号（8.1.48，lib/http-kit.ts）
    ...baseServerOptions(config.logLevel),
    bodyLimit: 64 * 1024,
    // 正式服在反向代理（Caddy）后面时设 TRUST_PROXY：来源 IP、https 按代理转来的算（8.0.0，docs/RELEASE_V800.md）
    trustProxy: config.trustProxy.length ? config.trustProxy : false,
  });
  const deps: Deps = { sql, config };
  // 门店时区（docs/CONVENTIONS.md 第 7 节）：深处拿不到 deps 的校验、提示按它算日子与钟点（lib/dates）
  setStoreTimeZone(config.timezone);
  // 附件存到库外（QM14 S1）：设了 YUZU_BLOB_DIR 就打开专用卷——目录不在、没有读写权限启动报错；卷的标记、空间不对只拒绝写、健康检查报出来
  await initBlobStore(config);
  // 自建部门的名字（岗位名用，8.2.41）：启动时读一次，组织架构改了以后再读（lib/org-names.ts）。只用来显示，读不到不耽误启动
  app.addHook('onReady', async () => {
    await refreshDepartmentNames(sql).catch((error: unknown) => app.log.warn({ err: error }, '读自建部门的名字失败'));
  });

  await app.register(cookie);
  app.decorateRequest('actor', null as never);
  app.decorateRequest('hasSession', false);
  app.decorateRequest('login', undefined);
  app.decorateRequest('gmDevice', null);
  app.decorateRequest('panelDevice', null);

  // 防护（8.1.3，docs/RESILIENCE_V813.md 第 3.5 节）：访问网段与过载保护在读会话之前（忙的时候不再多查一次库），
  // 频率限制在读完会话之后（登录了的按会话算）。拒绝都发生在处理之前，页面据此原样自动重发
  // 防护在进入业务前直接回复，不经过 onError。和后面的错误共用一个按请求查的错误码。
  const probeCode = new WeakMap<FastifyRequest, string>();
  configureScryptBulkhead(config.protection.scryptMaxConcurrent);
  const protection = createProtection(config.protection, probeCode);
  app.addHook('onRequest', protection.gate);
  app.addHook('onResponse', protection.done);
  app.addHook('onRequestAbort', protection.done);
  app.addHook('onClose', async () => protection.close());

  // 操作探针（进化线 E18，ops/probe-metrics.ts）：每个接口请求按路由记次数、耗时、错误码，只在内存里（不进库、不记内容）。
  // 出错时先记下错误码（AppError 的 code），回完以后一起记；记数出错不影响请求
  app.addHook('onError', async (req, _reply, error) => {
    const code = error instanceof AppError ? error.code : (error as { code?: unknown }).code;
    if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)) probeCode.set(req, code);
    // 防并发每周冲突统计（BK31）：两处同时做才常见的几种拒绝，按店记一次（只记次数）
    if (error instanceof AppError) noteRejected(error.code);
  });
  app.addHook('onResponse', async (req, reply) => {
    try {
      if (!req.url.startsWith('/api/')) return;
      recordResponse({ method: req.method, route: req.routeOptions.url ?? null, status: reply.statusCode, ms: reply.elapsedTime, code: probeCode.get(req) ?? null, body: req.body });
    } catch (error) {
      req.log.warn({ err: error }, '操作探针记数失败（不影响业务）');
    }
  });

  app.addHook('onRequest', async (req) => {
    // 按解码后的路径认接口：/%61pi/… 与 /api/… 进的是同一个接口，来源检查、读会话都要一样
    if (!isApiRequest(req)) return;
    // 页面问「连不连得上」：不读会话、不查库
    if (decodedPath(req.url) === '/api/ping') return;
    // 没对上任何接口（GET 落到静态文件兜底 /*，别的落到 404）：接下来照常回 404「接口不存在」，不做商城、柜锁桥鉴权，也不读会话。
    // 原来没配密钥的实例上，商城、柜锁桥前缀下写错的地址在这里就回 503「没配置」，探针记成「GET /*」的 5xx（进化线 F12，#441 12-22 感知记录）
    if (!(req.routeOptions.url ?? '').startsWith('/api/')) return;
    // 采购商城的服务端调用（8.1.31，docs/MALL_V8131.md 第 2 节）：只认服务密钥 + 员工编号，不读浏览器 Cookie、不做浏览器的来源检查
    if (isMallPath(decodedPath(req.url))) return authenticateMall(req, sql, config);
    // 柜锁桥实时回调与白名单同步（2026-12-21，docs/LOCKERS_V8149.md 第 8 节）：只认 LOCKER_BRIDGE_TOKEN，不读浏览器 Cookie
    if (isLockerBridgePath(decodedPath(req.url))) return authenticateLockerBridge(req, config);
    // 修改类请求必须来自本站页面（防止跨站请求伪造）
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin && originHost(origin) !== req.headers.host) {
        throw new AppError(403, 'BAD_ORIGIN', '请求来源不正确');
      }
    }
    req.allowSessionCookie = protection.allowSessionCookie;
    const token = req.cookies[SESSION_COOKIE];
    const matchedRoute = req.routeOptions.url ?? '';
    if (token) {
      if (!isValidSessionTokenFormat(token)) {
        protection.noteInvalidCookieSkipped();
      } else {
        const verdict = protection.checkSessionCookie(req.ip, token);
        if (verdict === 'invalid') {
          protection.noteInvalidCookieSkipped();
        } else if (verdict === 'cooldown') {
          // 绝大多数冷却期请求已在 protection.gate 提前拦截（不占并发名额）；此处兜底并发瞬态，绝不回 401 误踢有效会话
          if (matchedRoute !== '/api/auth/login' && matchedRoute !== '/api/auth/logout') {
            protection.noteInvalidCookieSkipped();
            throw new AppError(429, 'RATE_LIMITED', '请求太频繁，这次没有处理，请稍等几秒');
          }
          protection.noteInvalidCookieSkipped();
        } else {
          const { actor, rowFound } = await resolveSessionOutcome(sql, token, config.sessionTtlHours);
          const mark = loginMark(token);
          if (actor) {
            req.actor = actor;
            req.hasSession = true;
            req.login = mark;
            protection.noteSessionLookup(req.ip, mark, true);
          } else if (!rowFound) {
            // 仅真正查无此行或已过期的令牌才记入负缓存与 IP 冷却；员工或门店临时停用时保留实时查库，恢复后立即生效
            protection.noteSessionLookup(req.ip, mark, false);
          }
        }
      }
    }
    // 对客按摩双 APK（店主 2026-12-23）与包房钟控面板 APK（店主 2026-12-28）：凭各自隔离的设备钥匙认，不用登录；频率限制按设备算
    const reqPath = decodedPath(req.url);
    if (isGuestMassageDevicePath(reqPath)) await authenticateGuestMassageDevice(req, sql);
    else if (isRoomPanelDevicePath(reqPath)) await authenticateRoomPanelDevice(req, sql);
  });

  app.addHook('onRequest', protection.limit);

  // 当前门店（8.0.22，docs/MULTISTORE_V8022.md 第 3 节）：处理请求时在这家店的上下文里——事务开头记上门店、
  // 业务表 store_id 的默认值取它；放在请求体解析以后（preHandler），处理函数整个在里面
  app.addHook('preHandler', (req, _reply, done) => {
    runInStore(req.actor?.storeId ?? DEFAULT_STORE_ID, done, req.id);
  });

  // 浏览器按声明的类型解析响应，不猜测内容类型（测试服 E2E 报告）；不让别的网站把页面嵌进去（防点击劫持），
  // 跳到别的网站时不带地址里的内容（8.0.0：正式服放公网之前补上，docs/RELEASE_V800.md）
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'SAMEORIGIN');
    reply.header('referrer-policy', 'same-origin');
    // 页面的内容安全策略（8.1.56，后端评估第 6 节）：先只报告不拦（Report-Only），浏览器把会被拦的写进日志；
    // 看一周日志里没有正常功能被拦，再改成 Content-Security-Policy 生效
    if (String(reply.getHeader('content-type') ?? '').startsWith('text/html') && !reply.hasHeader('content-security-policy')) {
      reply.header('content-security-policy-report-only', PAGE_CSP);
    }
    return payload;
  });
  // 浏览器报上来的「会被拦的」：只记日志（每条截短），不进库；不要登录
  app.addContentTypeParser(['application/csp-report', 'application/reports+json'], { parseAs: 'string', bodyLimit: 16_384 }, (_req, body, done) => {
    try {
      done(null, JSON.parse(String(body)));
    } catch {
      done(null, {});
    }
  });
  app.post('/api/csp-report', async (req, reply) => {
    // 老写法 { "csp-report": {…} }，新写法（Reporting API）[{ type, body: {…} }]；认不出的什么都不记
    const parsed = CspReports.safeParse(req.body);
    const reports = !parsed.success ? [] : Array.isArray(parsed.data) ? parsed.data.map((r) => r.body) : [parsed.data['csp-report']];
    for (const r of reports.filter(Boolean)) req.log.warn({ csp: JSON.stringify(r).slice(0, 600) }, '页面内容安全策略：这一项上线后会被拦');
    return reply.code(204).send();
  });

  installRequestId(app);
  installCompression(app);
  // 统一的错误出口（lib/http-kit.ts；映射规则与小程序、员工端口同一份）
  installErrorHandler(app, {
    busy: (req) => {
      // 等锁或执行超时、死锁、串行化冲突（8.1.3）：事务已回滚，操作没有生效；页面带原操作编号自动重发
      const path = routePath(req);
      const what =
        path.startsWith('/api/inventory') || path.startsWith('/api/purchase') || path.startsWith('/api/payables')
          ? '相关物料或单据'
          : path.startsWith('/api/frontdesk') || path.startsWith('/api/emenu')
            ? '这张手牌或账单'
            : path.startsWith('/api/admin/spaces')
              ? '空间台账'
              : '该会员';
      return `${what}正在被其他终端操作，本次未生效，请稍后重试`;
    },
    internal: '服务器出了点问题，操作可能未完成，请通过单号或流水核对结果',
    details: true,
    dbGuards: true,
    logLabel: '未处理的错误',
  });

  // 运行状态（8.1.53 后端评估第 5 节，照 Trigger.dev 的任务面板、不引入 Prometheus）：店主看每分钟的任务哪项在出错、
  // 过载保护此刻的情况、内存。只读、只给店主（经营规则设置权限）；按进程记，重启清零
  app.get('/api/admin/runtime', { preHandler: guard('settings.manage') }, async () => {
    const mem = process.memoryUsage();
    return {
      version: config.version,
      commit: config.commit,
      startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
      memoryMb: { rss: Math.round(mem.rss / 1048576), heapUsed: Math.round(mem.heapUsed / 1048576) },
      protection: protection.stats(),
      jobs: jobStatuses(),
      blobStore: { mode: await blobOffloadMode(sql), health: await blobHealthOf(config) },
    };
  });

  app.get('/api/health', async () => {
    await sql`SELECT 1`;
    // 附件存储（QM14 S1）：没配为 null；配了报卷能不能写（只报代号）。卷不对不算应用不健康（库里的附件照旧能读，重启也修不好卷）
    const blobStore = await blobHealthOf(config);
    return { ok: true, version: config.version, commit: config.commit, instance: config.instance, blobStore, time: new Date().toISOString(), timezone: config.timezone };
  });

  // 页面问「连不连得上」（8.1.3 WL3）：不查数据库、不读会话、不受过载保护与频率限制；顺带告诉页面服务器上这一版页面的入口文件，
  // 和页面自己的不一样就是系统更新过了（提示条告诉员工；页面空闲时自己刷新，lib/autoRefresh.ts）
  const clientEntry = readClientEntry(resolve(process.env.STATIC_DIR ?? 'dist/client'));
  const upgradeNotice = readUpgradeNotice(process.env.YUZU_UPGRADE_FILE);
  app.get('/api/ping', async (_req, reply): Promise<PingReply> => {
    reply.header('cache-control', 'no-store');
    return {
      ok: true,
      ...(await upgradeNotice()),
      version: config.version,
      commit: config.commit,
      instance: config.instance,
      client: clientEntry,
      time: new Date().toISOString(),
      timezone: config.timezone,
    };
  });
  registerClientErrorRoutes(app);
  // 装成应用的清单（店主 2026-12-20，docs/STORE_APPS.md 第 2 节）：Mac、iPhone、iPad 装成 PWA 用；名字按实例取（正式服「柚子」，
  // 演示、测试服写明不作数），不用登录、不查库
  app.get('/manifest.webmanifest', async (_req, reply) => {
    reply.header('cache-control', 'no-cache').type('application/manifest+json; charset=utf-8');
    return appManifest(config.instance);
  });
  // 操作与配置探针的汇总（进化线 E18，ops/probe-report.ts）：只读快照。汇总是整个实例的（几家店合在一起，内存那一段也分不出店），
  // 所以只给店主：店长等有「看审计」的岗位只能看自己的店，这里不给（PR #491 审查 P1）
  app.get('/api/admin/probe-report', { preHandler: guard('audit.read') }, async (req) => {
    if (req.actor.role !== 'owner') throw new AppError(403, 'FORBIDDEN', '探针汇总是全实例的，只有店主能看');
    const { hours } = parse(ProbeQuery, req.query);
    return probeReport(sql, config, { hours, memory: opsMemorySummary(Math.min(hours, 48)) });
  });

  // ERP 关闭的模块：按接口前缀统一拦截（先于各接口注册，所有接口都经过它）
  registerErpModuleGate(app, deps);
  registerConciergeRoutes(app, deps);
  registerCustomerRoutes(app, deps);
  registerAuthRoutes(app, deps);
  registerGrantRoutes(app, deps);
  registerMemberRoutes(app, deps);
  registerMemberTagRoutes(app, deps);
  // 自定义字段（8.0.21，docs/FINANCE_V8021.md 第 1 节）
  registerCustomFieldRoutes(app, deps);
  registerMemberRecordRoutes(app, deps);
  registerCouponRoutes(app, deps);
  registerCouponLedgerRoutes(app, deps);
  registerGiftCardRoutes(app, deps);
  // 8.1.9 签赠（docs/GIFTS_V819.md）
  registerSignGiftRoutes(app, deps);
  registerCampaignRoutes(app, deps);
  registerGiftOutRoutes(app, deps);
  registerStockUsageRoutes(app, deps);
  registerCostRoutes(app, deps);
  registerAutoReplenishRoutes(app, deps);
  registerLinenRoutes(app, deps);
  registerCostCardRoutes(app, deps);
  registerCostCardImportRoutes(app, deps);
  registerCouponUsageRoutes(app, deps);
  registerMarketingCostRoutes(app, deps);
  registerMembershipRoutes(app, deps);
  registerBenefitRoutes(app, deps);
  registerVipLockerRoutes(app, deps);
  registerBenefitTierRoutes(app, deps);
  registerTrialRoutes(app, deps);
  registerDeviceRoutes(app, deps);
  registerDeviceSheetRoutes(app, deps);
  registerPrinterConfigRoutes(app, deps);
  registerWalletRoutes(app, deps);
  // 储值退回（v0.7.26）
  registerMemberRefundRoutes(app, deps);
  registerLotRefundRoutes(app, deps);
  // 退储值审批、每日核对（迁移 1131）
  registerRefundApprovalRoutes(app, deps);
  registerMemberAdminRoutes(app, deps);
  registerOpeningRoutes(app, deps);
  registerMemberHistoryRoutes(app, deps);
  registerShiftRoutes(app, deps);
  registerPrintRoutes(app, deps);
  registerRoomPrintRoutes(app, deps);
  registerDashboardRoutes(app, deps);
  registerDashboardReportRoutes(app, deps);
  registerLedgerRoutes(app, deps);
  registerOrderRoutes(app, deps);
  registerSettlementRoutes(app, deps);
  registerDailySensitiveRoutes(app, deps);
  registerStaffRoutes(app, deps);
  // OA 办公（docs/OA.md）：OA-01 组织架构与员工档案
  registerOaOrgRoutes(app, deps);
  registerTrainingRoutes(app, deps);
  registerAcademyRoutes(app, deps);
  registerGovflowRoutes(app, deps);
  registerSupplyRoutes(app, deps);
  registerPettyRoutes(app, deps);
  registerAdvanceRoutes(app, deps);
  registerGfContractRoutes(app, deps);
  registerGfPaymentRoutes(app, deps);
  registerGfExpenseRoutes(app, deps);
  registerGfHrRoutes(app, deps);
  registerOaStaffImportRoutes(app, deps);
  registerOaNotificationRoutes(app, deps);
  registerOaAnnouncementRoutes(app, deps);
  registerOaAttendanceSetupRoutes(app, deps);
  registerOaScheduleRoutes(app, deps);
  registerOaScheduleGrantRoutes(app, deps);
  registerOaGeoRoutes(app, deps);
  registerOaPunchRoutes(app, deps);
  registerOaFaceRoutes(app, deps);
  registerOaAttendanceDailyRoutes(app, deps);
  registerOaAttendanceMonthlyRoutes(app, deps);
  registerOaHolidayRoutes(app, deps);
  registerOaImRoutes(app, deps);
  registerOaImGroupRoutes(app, deps);
  registerOaDirectoryRoutes(app, deps);
  registerStaffOrgBriefRoutes(app, deps);
  registerOaProfileRoutes(app, deps);
  registerOaLeaveRoutes(app, deps);
  registerOaApprovalRoutes(app, deps);
  registerOaApprovalAdminRoutes(app, deps);
  registerOaApprovalDesignerRoutes(app, deps);
  registerOaJobTitleRoutes(app, deps);
  registerOaStaffOverwriteRoutes(app, deps);
  registerOaPayrollRoutes(app, deps);
  registerOaPayrollTechCommissionRoutes(app, deps);
  registerOaAttachmentRoutes(app, deps);
  registerCatalogRoutes(app, deps);
  registerCatalogOfficialRoutes(app, deps);
  registerServiceFeeExemptRoutes(app, deps);
  registerSettingsRoutes(app, deps);
  registerStoreRoutes(app, deps);
  registerWecomRoutes(app, deps);
  registerAiRoutes(app, deps);
  registerAuditRoutes(app, deps);
  registerAdminRoutes(app, deps);
  // 分部门岗位职权配置（回测整改 P05）
  registerPositionCatalogRoutes(app, deps);
  registerRoomOrderRoutes(app, deps);
  registerPriceCatalogRoutes(app, deps);
  registerProductLibraryRoutes(app, deps);
  registerTechBoardRoutes(app, deps);
  registerMasterRoutes(app, deps);
  registerDepartmentRoutes(app, deps);
  registerMaterialSaveRoutes(app, deps);
  registerPickGroupRoutes(app, deps);
  registerMaterialCategoryRoutes(app, deps);
  registerDeptCostRoutes(app, deps);
  registerDocRoutes(app, deps);
  registerInboundRoutes(app, deps);
  registerInTransitRoutes(app, deps);
  registerReportRoutes(app, deps);
  registerDeptStockRoutes(app, deps);
  // 部门自己的东西（docs/DEPT_ITEMS.md）：退库、虚拟资产
  registerDeptReturnRoutes(app, deps);
  registerCountRoutes(app, deps);
  // 部门的设备、小仓里的位置（docs/DEPT_ASSETS.md 第 4 节）
  registerDeptAssetRoutes(app, deps);
  registerDeptPlaceRoutes(app, deps);
  registerReceiptPriceRoutes(app, deps);
  registerDeptInboundRoutes(app, deps);
  registerVirtualAssetRoutes(app, deps);
  registerPurchasingRoutes(app, deps);
  registerUrgentContractRoutes(app, deps);
  registerPurchaseRulesRoutes(app, deps);
  registerFileRoutes(app, deps);
  registerAttachmentRoutes(app, deps);
  registerAdmissionRoutes(app, deps);
  registerScoreRoutes(app, deps);
  registerSlowRoutes(app, deps);
  registerReconLinkRoutes(app, deps);
  registerSupplierPortalRoutes(app, deps);
  registerPayTerminalRoutes(app, deps);
  registerPayPosRoutes(app, deps);
  registerPayReconcileRoutes(app, deps);
  registerPlatformVerifyRoutes(app, deps);
  registerOtaRoutes(app, deps);
  registerIntegrationsAdminRoutes(app, deps);
  registerReceivableRoutes(app, deps);
  registerAssetRoutes(app, deps);
  registerExpiryRoutes(app, deps);
  registerCompareRoutes(app, deps);
  registerGiftRoutes(app, deps);
  registerTransferRoutes(app, deps);
  registerPettyAccountRoutes(app, deps);
  registerReplenishRoutes(app, deps);
  registerSourcingRoutes(app, deps);
  // 采购流程图（8.0.17，只读）
  registerPurchaseFlowRoutes(app, deps);
  registerPurchaseLookupRoutes(app, deps);
  // 审批中心（v0.7.30）
  registerApprovalRoutes(app, deps);
  // 合同与法务审查（v0.7.31）
  registerTemplateRoutes(app, deps);
  // 合同模板与导出（8.0.21）：要在 /api/erp/contracts/:id 之前注册
  registerContractDocRoutes(app, deps);
  registerContractRoutes(app, deps);
  registerPaymentRoutes(app, deps);
  registerPayableRoutes(app, deps);
  registerCycleRoutes(app, deps);
  registerImportRoutes(app, deps);
  registerExpenseRoutes(app, deps);
  // 备用金的申用（8.1.42 起并进备用金，docs/V8142_PETTY.md；原来 8.1.9 的零采备用金）
  registerPettyUseRoutes(app, deps);
  // 费用预算与进项发票台账（8.0.3）
  registerBudgetRoutes(app, deps);
  registerInvoiceRoutes(app, deps);
  // 开票申请（8.0.21）
  registerSalesInvoiceRoutes(app, deps);
  registerInvoiceQrRoutes(app, deps);
  registerDrinkCards(app, deps);
  registerDrinkCardImport(app, deps);
  registerPrintDesign(app, deps);
  // 银行账户与网银流水（8.0.21）
  registerBankRoutes(app, deps);
  // 批量付款（8.0.21）
  registerPaymentBatchRoutes(app, deps);
  registerRequestRoutes(app, deps);
  // 下单人看不看得到价格（店主 2026-12-13）：规则的读写，以及商城、需求单接口回复里的藏价
  registerRequesterPriceRoutes(app, deps);
  // 采购商城对接（8.1.31）
  registerMallRoutes(app, deps);
  // 采购商城页面（8.1.32）
  registerShopRoutes(app, deps);
  // Design 素材库（8.1.33）
  registerDesignRoutes(app, deps);
  // 8.1.10 核库转领用：库管核库、部门答复替代
  registerRequestStockRoutes(app, deps);
  // 物料发配记录（8.2.6，docs/MALL_V826.md）：分批发配、补发物料
  registerRequestDispatchRoutes(app, deps);
  registerRequestHoldRoutes(app, deps);
  registerDeptRequestRoutes(app, deps);
  registerKeeperOrderRoutes(app, deps);
  registerRequestReissueRoutes(app, deps);
  // 申请后终止（docs/DEPT_ITEMS.md 第 4 节）
  registerRequestStopRoutes(app, deps);
  registerRequestImportRoutes(app, deps);
  registerRequestDraftRoutes(app, deps);
  registerRequestSheetRoutes(app, deps);
  registerErpOpsRoutes(app, deps);
  registerPurchaseLedgerRoutes(app, deps);
  registerLegacyRoutes(app, deps);
  registerFrontdeskRoutes(app, deps);
  // 8.2.30 收银申请：没权限的收银员申请退款、反结账，有权限的人批准时再执行（docs/V8230_CASHIER.md 第 2 节）
  registerCashierRequestRoutes(app, deps);
  // 8.2.30 出品单的等叫 / 加急 / 打包、沽清一键恢复（docs/V8230_CASHIER.md 第 4 节）
  registerDiningV8230Routes(app, deps);
  // 包房套餐拆分等叫（店主 2026-12-12，docs/DINING_ROOM_SETS.md 第 5 节）
  registerPartHoldRoutes(app, deps);
  // 柜况与智能柜锁（8.1.49，docs/LOCKERS_V8149.md）
  registerLockerRoutes(app, deps);
  registerTechnicianRoutes(app, deps);
  registerClockroomRoutes(app, deps);
  registerClockroomAlertRoutes(app, deps);
  registerDiningRoutes(app, deps);
  registerTableRoutes(app, deps);
  registerTableImportRoutes(app, deps);
  registerTableChargeRoutes(app, deps);
  // 8.2.4 餐饮：包房房型、返台（docs/V8224_DINING.md）
  registerTablesV8224Routes(app, deps);
  // 8.2.8：餐厅入口刷手牌登记进餐（含餐抵扣、裸票时段价）
  registerMealEntryRoutes(app, deps);
  // 8.2.19：水吧取餐叫号（叫号屏、客人扫码看进度）
  registerPickupRoutes(app, deps);
  // 后厨总览的人数（店主 2026-12-05，docs/KITCHEN_OVERVIEW.md）：自助餐每个餐段、员工食堂每一餐
  registerKitchenOverviewRoutes(app, deps);
  registerKitchenWasteRoutes(app, deps);
  // CRM「客服」板块 · 差评评查（店主 2026-12-09，docs/CS_REVIEWS.md）
  registerCsReviewRoutes(app, deps);
  // 餐厅第 1 批：厨房单的补打、不用打了，档口打一张试试（docs/DINING_BUFFET_ROOM.md 第 4 节）
  registerKitchenPrintRoutes(app, deps);
  // 水吧下单自动出杯贴（店主 2026-12-12，docs/HARDWARE.md 第 11.4 节）：吧台页右栏的杯贴状态、补打、不用打了
  registerCupLabelPrintRoutes(app, deps);
  registerDining808Routes(app, deps);
  // 8.1.7 点菜单（小票可视化）
  registerDiningReceiptRoutes(app, deps);
  // 点餐系统 · 平板电子菜单（8.0.10）
  registerEmenuRoutes(app, deps);
  registerStudioRoutes(app, deps);
  registerRoomRoutes(app, deps);
  registerSpaceRoutes(app, deps);
  registerRoomTypeRoutes(app, deps);
  registerSpaceImportRoutes(app, deps);
  registerFloorplanRoutes(app, deps);
  registerFloorMapRoutes(app, deps);
  // 派对房等「开单即占用」的使用单（v0.7.19）
  registerUsageRoutes(app, deps);
  registerLeisureRoutes(app, deps);
  registerNetcafeRoutes(app, deps);
  registerPlayPassRoutes(app, deps);
  registerPoolRoutes(app, deps);
  registerRoomTerminalRoutes(app, deps);
  registerRoomPanelDeviceRoutes(app, deps);
  registerGuestMassageRoutes(app, deps);
  registerBookingRoutes(app, deps);
  // 12.13 预约技师（docs/TECH_1213.md 第 6 节）：「预约技师」「技师预约查询」两个页签
  registerTechBookingRoutes(app, deps);
  // 技师手机端（docs/TECH_MOBILE.md）：WCP 应用工作台管理接口与个人接钟/钟单/提成/换机接口
  registerTechMobileRoutes(app, deps);
  registerTechMobileAdminRoutes(app, deps);
  registerCountCardRoutes(app, deps);
  registerMemberCardRoutes(app, deps);
  registerPlatformRoutes(app, deps);
  // 对客导览（v0.7.19）
  registerGuideRoutes(app, deps);
  registerLocationRoutes(app, deps);
  registerCommissionRoutes(app, deps);
  registerCommissionCallRoutes(app, deps);
  // 8.2.2 技师：扩钟与十天业绩统计、每月任务；网页导入技师
  registerTechnicianStatsRoutes(app, deps);
  registerTechnicianTimeoutRoutes(app, deps);
  registerTechnicianStaffRoutes(app, deps);
  registerTechnicianWebImportRoutes(app, deps);
  registerErpRoutes(app, deps);
  // 微信小程序（小程序线）：前台用会员码查会员、解绑会员的微信、后台「小程序」
  registerMpStaffRoutes(app, deps);
  // 员工食堂 · 柚子饭堂（docs/CANTEEN.md）：管理后台的 /api/erp/canteen；员工用的 /api/canteen/* 只在员工端口上
  registerCanteenAdminRoutes(app, deps);
  // 8.2.43：饭堂门口的扫码终端（后台登记 /api/erp/canteen/terminals；终端页用设备钥匙 /api/canteen-terminal/*）
  registerCanteenTerminalRoutes(app, deps);
  // 员工小程序（员工小程序线，docs/STAFF_MP.md）：后台「WCP 设置 → 员工小程序」
  registerStaffMpAdminRoutes(app, deps);
  // 安保巡场（8.0.9，docs/PATROL_V809.md）：管理后台的 /api/erp/patrol；员工用的 /api/canteen/patrol/* 在员工端口上
  registerPatrolAdminRoutes(app, deps);
  // 8.1.15 块 B（docs/DINING_V8115.md）：桌台动作——清台、维修、恢复、并台、拆台、桌台历史
  registerTablesV8115Routes(app, deps);
  registerBuffetTableRoutes(app, deps);
  // 菜单配置第 2 批：分区列表与自助开关
  registerDiningZoneRoutes(app, deps);
  registerItemRoomGroupRoutes(app, deps);
  registerRoomCloseRoutes(app, deps);
  // 菜品管理（8.1.15，docs/DISHES_V8115.md）：菜品表、新增 / 编辑、上下架、改价与改价记录、Excel 导出与导入
  registerDishCleanupRoutes(app, deps);
  registerDishMediaRoutes(app, deps);
  registerDishMediaSheetRoutes(app, deps);
  registerDishRoutes(app, deps);
  registerDishSheetRoutes(app, deps);
  registerDishCostRoutes(app, deps);
  // 房态中心（8.1.15，docs/ROOM_CENTER_V8115.md）：按房型看全店房间的五种状态，服务房间的登记、换房、续钟、并房、退房
  registerRoomCenterRoutes(app, deps);
  registerRoomRecordRoutes(app, deps);
  registerRoomTreeRoutes(app, deps);
  registerRoomPriceTableRoutes(app, deps);
  registerRoomPriceRoomRoutes(app, deps);
  registerRoomPriceImportRoutes(app, deps);
  registerHotelLinkRoutes(app, deps);
  registerRoomPriceSheetRoutes(app, deps);
  registerTablePriceRoutes(app, deps);
  registerSpaceDeleteRoutes(app, deps);
  // 技师管理（8.1.15，docs/TECHNICIANS_V8115.md）：组别、班次与排班、休假；名册与钟房的接口在各自原来的模块里
  registerTechnicianAdminRoutes(app, deps);
  // 技师提成绩效（12.13 第 3 条，docs/TECH_1213.md 第 4 节）：按岗位、按提成板块看提成与上钟数，导出
  registerTechnicianPerformanceRoutes(app, deps);
  registerTechnicianDurationAdjustRoutes(app, deps);
  registerKangmeiSalesRoutes(app, deps);
  // 班次结束自动下牌（12.13 第 6 条）：技师管理里的开关
  registerShiftEndRoutes(app, deps);
  // 技师榜单（docs/TECH_RANKING.md）：名册 + 钟房状态的只读榜单、技师照片
  registerTechnicianRankingRoutes(app, deps);

  // 前端静态资源（构建产物），全部从本机提供，外网中断不影响使用。
  const staticDir = resolve(process.env.STATIC_DIR ?? 'dist/client');
  const hasClient = existsSync(resolve(staticDir, 'index.html'));
  if (hasClient) {
    await app.register(fastifyStatic, {
      root: staticDir,
      // 构建时已压缩好（scripts/compress-assets.mjs）：浏览器支持时直接发 .br / .gz，首次打开下载量约为原来的四分之一
      preCompressed: true,
      setHeaders(reply, path) {
        reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
    // 包房钟控热页的样式、脚本写的是相对路径（面板外壳也按目录打开）：地址少了结尾的斜杠，浏览器去要 /panel.css、/panel.js，
    // 拿回来的是门店页面，面板一直停在「连接中断」（试营业前排查，2026-12-31）。带着原来的查询参数转过去；别的静态目录没有自己的页面，不转
    app.get('/room-panel', (req, reply) => reply.header('cache-control', 'no-cache').redirect(`/room-panel/${req.url.slice('/room-panel'.length)}`));
  }

  // 门店应用的安装包与更新清单（店主 2026-12-20，docs/STORE_APPS.md 第 6 节）：Windows 外壳、安卓「柚子门店」从各自连的这套实例下载、查更新，
  // 演示的外壳只从演示服更新、正式的只从正式服更新。文件由本机角色放进这个目录（compose 只读挂载，默认 app-downloads），不进 Git、不进镜像；
  // 目录不在时不开。更新清单（.json / .yml）不缓存，安装包文件名带版本号
  const appsDir = resolve(process.env.APPS_DIR ?? 'app-downloads');
  // 公共下载页（第 6 节，AP14）：读同一个目录的清单，不用登录、不查库；目录不在时照样打得开，写「暂未提供」
  registerAppDownloadRoutes(app, { appsDir, instance: config.instance, version: config.version });
  if (existsSync(appsDir)) {
    await app.register(fastifyStatic, {
      root: appsDir,
      prefix: '/apps/',
      decorateReply: false,
      index: false,
      list: false,
      dotfiles: 'deny',
      setHeaders(reply, path) {
        reply.header('cache-control', /\.(json|ya?ml)$/i.test(path) ? 'no-store' : 'no-cache');
      },
    });
  }

  app.setNotFoundHandler((req, reply) => {
    if (isApiRequest(req) || !hasClient || req.method !== 'GET') {
      reply.status(404).send({ error: { code: 'NOT_FOUND', message: '接口不存在' } });
      return;
    }
    // 构建产物里的脚本、模型这类文件缺了就是缺了：回 404，不拿页面顶替。
    // （管家部本机 OCR 的识别库把收到的内容直接当模型用、还会存在浏览器里；回页面的话坏的那份会一直留着，8.0.12 整改）
    const path = req.url.split('?')[0]!;
    // 外壳查更新、下载安装包（/apps/）与包房钟控轻量化云端热页（/room-panel/）同样：缺了回 404，拿 SPA 页面顶替会被当成坏的更新清单或破坏旧 WebView 兜底检测
    if (path.startsWith('/assets/') || path.startsWith('/concierge/ocr/') || path.startsWith('/apps/') || path.startsWith('/room-panel/')) {
      reply.status(404).header('cache-control', 'no-store').type('text/plain; charset=utf-8').send('Not Found');
      return;
    }
    reply.header('cache-control', 'no-cache').sendFile('index.html');
  });

  return app;
}

/** 构建好的 index.html 里页面入口的脚本（/assets/index-xxxx.js）；没有构建产物（开发、测试）时为空 */
export function readClientEntry(staticDir: string): string | null {
  try {
    const html = readFileSync(resolve(staticDir, 'index.html'), 'utf8');
    return /<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/.exec(html)?.[1] ?? null;
  } catch {
    return null;
  }
}
