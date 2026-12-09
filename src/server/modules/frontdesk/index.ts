// 前台领域给别的领域用的入口（工程治理 module-internal：别的领域只引用 <领域>/index.ts）。
// 8.2.2 起新写的跨领域引用从这里取；原来直接引用内部文件的照旧，改到时再挪过来。
// 不静态导出 bills.ts、checkout.ts（它们引钟房、桌台，钟房又引这里，静态导出会绕成环、模块初始化时报错）；要用的按需加载。

export { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadFrontdeskRules, lockVisits, nextDocNo, runIdempotent, saveKey, setTxTimeouts } from './common';
export { sweepRiskAlerts } from './guest';
export { derivedKey } from './guest-tx';
export { loadGuestRules } from './guest-read';
export { assertVisitWritable, awayLockBriefOf, sweepAwayLocks } from './away-lock';
export { registerCashierRequestRoutes, sweepCashierRequests } from './cashier-requests';
export { insertAutoDiscount } from './line-discounts';
export { visitTicket } from './tickets';
export { isAutoPick, loadTicketPick, pickVisitTicket } from './ticket-pick';
// 收银台改版 CX61：桌台结账用储值也要核对会员的消费密码
export { verifyPayPinsForOp, walletPinsOf, withoutPins } from './pay-pin';

/** 前台挂账（bills.ts）按需加载：钟房的派钟、加钟、换项目要用，静态引用会与钟房绕成环 */
export const loadBills = () => import('./bills');

/** 前台的查回、确认作废（visits.ts）按需加载：8.2.8 餐厅入口登记进餐的「结果待确认」按餐厅的权限查回 */
export const loadVisitOps = () => import('./visits');

/** 手牌池（tags.ts）按需加载：8.2.8 餐厅入口按芯片号查手牌（平板没有前台权限） */
export const loadTags = () => import('./tags');

/** 团队先离场（team-leave.ts）按需加载：它引结账核对（checkout.ts），静态导出会绕成环；收银台改版 CX24 的超额预警每 5 分钟扫一遍 */
export const loadTeamLeave = () => import('./team-leave');

/** 前台结账（checkout.ts）按需加载：桌台返台要用反结账，静态引用会与桌台、钟房绕成环 */
export const loadCheckout = () => import('./checkout');
