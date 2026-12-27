// 库存领域对外（8.2.6 起，后端评估第 2 节「别的领域只引用 index.ts」）：别的领域要用的库存函数从这里导出
export { docDateSchema, logApproval, moveCostCents, requestLineIssuedSql, requestLineStoppedSql } from './common';
export { listWarehouses } from './reports';
export { createRequestIssue } from './docs';
export { preparePdfForTx, readFile, savePreparedPdfTx } from './files';
export { loadPurchaseRules } from './purchase-rules';
export { canSeePrices, priceGuard } from './price-guard';
export { sweepStockAlerts } from './stock-alerts';
export { effectiveCost } from './cost';
export { registerDeptCostRoutes } from './dept-cost';
export { registerInboundRoutes } from './inbound';
export { registerInTransitRoutes } from './in-transit';
export { attachReceiptPhotos } from './attachments';
export { actorDepartmentId, applyMove, departmentWarehouse, loadInventorySettings, lockDeptWarehouse, lockMaterials } from './common';
export { nextReceiptNo } from './docs';
export { registerDeptReturnRoutes } from './dept-returns';
export { registerCountRoutes } from './counts';
export { sweepCountReminders } from './count-reminders';
export { manageModeSql } from './categories';
export { registerDeptAssetRoutes, actOnAssetScrap } from './dept-assets';
export { registerDeptPlaceRoutes } from './places';
export { registerRequestStopRoutes } from './request-stops';
export { registerMaterialCategoryRoutes } from './category-admin';
export { registerPickGroupRoutes } from './pick-groups';
export { mergedMaterial } from './master';
export { registerDepartmentRoutes } from './departments';
export { registerMaterialSaveRoutes } from './material-save';
export { registerOldStockRoutes } from './old-stock';
export { registerOldStockOutRoutes } from './old-stock-out';
export { registerMaterialMergeRoutes } from './material-merge';
export { byMaterialCode } from './import-match';
export { registerDeptInboundRoutes } from './dept-inbounds';
export { registerReceiptPriceRoutes } from './receipt-price-routes';
// 申购留货（docs/DEPT_ASSETS.md 第 7 节）
export {
  dropHolds,
  heldByOthersSql,
  heldTotalSql,
  holdRequestLines,
  holdsToSettle,
  lockStock,
  notifyHoldCut,
  parkBoughtHolds,
  requestLineHeldSql,
  requestLineReleasedSql,
  settleHolds,
  settleRequestHolds,
  writeHoldEvent,
} from './holds';
export { priceBaseline, usageByMaterial, usageSince } from './common';
export { createPo } from './purchasing';
export { packsFor } from './replenish';
