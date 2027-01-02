// 前台领域给别的领域用的入口（工程治理 module-internal：别的领域只引用 <领域>/index.ts）。
// 8.2.2 起新写的跨领域引用从这里取；原来直接引用内部文件的照旧，改到时再挪过来。
// 不静态导出 bills.ts、checkout.ts（它们引钟房、桌台，钟房又引这里，静态导出会绕成环、模块初始化时报错）；要用的按需加载。

export { assertBillUnlocked, assertOpen, businessDate, findKey, hashRequest, loadFrontdeskRules, lockVisits, nextDocNo, runIdempotent, saveKey, setTxTimeouts } from './common';
// 防并发 BK7：桌台点单也要查刚点过同样的
export { assertNotSettling, leaveDesk } from './desk-presence';
// 防并发每周冲突统计（BK31）：接口被拒绝时记一次，每分钟并进库
export { flushConflicts, noteRejected } from './conflict-stats';
export { assertNoRepeat } from './repeat-order';
export { assertTableNotClosedBy, assertVisitNotClosedBy, recentBillChanges } from './who-did';
export { sweepRiskAlerts } from './guest';
export { derivedKey } from './guest-tx';
export { loadGuestRules } from './guest-read';
export { assertNotAwayLocked, assertVisitWritable, awayLockBriefOf, staffWhoCan, sweepAwayLocks } from './away-lock';
export { holdersOf, registerCashierRequestRoutes, sweepCashierRequests } from './cashier-requests';
export { FREE_FRUIT_REASON, freeLineDue, insertAutoDiscount } from './line-discounts';
// 2026-12-27 收银台优惠权限重构（WCP 四层级 + 每单总额统一池）：授权校验与桌台结账共用统一池核算
export { computeTableDiscountPool, computeVisitDiscountPool, perkCoveredBaseCentsOf } from './discount-pool';
// 店主 2026-12-15 需求 2：过夜标准照按摩礼遇的口径算按摩（room-overnight.ts）
export { massageLinesOf } from './massage-gift';
export { visitTicket } from './tickets';
export { isAutoPick, loadTicketPick, pickVisitTicket } from './ticket-pick';
// 收银台改版 CX61：桌台结账用储值也要核对会员的消费密码
export { verifyPayPinsForOp, walletPinsOf, withoutPins } from './pay-pin';
// 万能卡手牌独立实时操作日志与发卡器写卡会话锁（2026-12-21 / 12-22）：柜锁发卡器写卡同步与唤醒实时日志
export { wakeMasterTagLogWatchers } from './master-tags-live';
export { withMasterCardSyncLock } from './master-tags-lock';

/** 前台挂账（bills.ts）按需加载：钟房的派钟、加钟、换项目要用，静态引用会与钟房绕成环 */
export const loadBills = () => import('./bills');
export type { DeliverTable, PostOptions } from './bills';

/** 前台的查回、确认作废（visits.ts）按需加载：8.2.8 餐厅入口登记进餐的「结果待确认」按餐厅的权限查回 */
export const loadVisitOps = () => import('./visits');

/** 手牌池（tags.ts）按需加载：8.2.8 餐厅入口按芯片号查手牌（平板没有前台权限） */
export const loadTags = () => import('./tags');

/** 团队先离场（team-leave.ts）按需加载：它引结账核对（checkout.ts），静态导出会绕成环；收银台改版 CX24 的超额预警每 5 分钟扫一遍 */
export const loadTeamLeave = () => import('./team-leave');

/** 前台结账（checkout.ts）按需加载：桌台返台要用反结账，静态引用会与桌台、钟房绕成环 */
export const loadCheckout = () => import('./checkout');
