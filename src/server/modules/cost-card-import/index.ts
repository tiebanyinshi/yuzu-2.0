// 成本卡导入（店主 2026-12-12，docs/COST_CARDS.md 第 12 节）对外的入口：读表（parse.ts）、预览与写库（core.ts）、后台页面的两个接口（web.ts）。
// 别的领域、命令行与 app.ts 只从这里引用（docs/CONVENTIONS.md：领域文件夹只通过 index.ts 对外）；要用别的先在这里导出。
export { CostImportParseError, readCostCardBook } from '../../spreadsheets/cost-card-import/parse';
export { applyCostCardImport, costImportReport, costImportSummary, IMPORT_VOID_REASON, importBoardArg, previewCostCardImport } from './core';
export { registerCostCardImportRoutes } from './web';
