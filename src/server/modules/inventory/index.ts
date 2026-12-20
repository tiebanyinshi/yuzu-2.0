// 库存领域对外（8.2.6 起，后端评估第 2 节「别的领域只引用 index.ts」）：别的领域要用的库存函数从这里导出
export { docDateSchema, logApproval, moveCostCents, requestLineIssuedSql } from './common';
export { listWarehouses } from './reports';
export { createRequestIssue } from './docs';
export { preparePdfForTx, readFile, savePreparedPdfTx } from './files';
export { loadPurchaseRules } from './purchase-rules';
export { canSeePrices, priceGuard } from './price-guard';
export { sweepStockAlerts } from './stock-alerts';
export { effectiveCost } from './cost';
export { registerInboundRoutes } from './inbound';
export { registerInTransitRoutes } from './in-transit';
