// 员工食堂 · 柚子饭堂领域对外的入口（新加的跨领域引用从这里走，check:gov 的 module-internal 只降不升）。
// 员工小程序线（docs/STAFF_MP.md 第 5.4 节）：员工小程序端口用员工账号对上的饭堂身份调这些（规则照饭堂原来的）。
// 8.2.47 柚子饭堂网页与饭堂账号停用：饭堂自己的登录与会话都删了，饭卡只经员工小程序（WCP 账号对上）与门口终端用。

export type { CanteenSessionEmployee } from './types';
export { createEmployee } from './employees';
export { employeeCodeKey } from './code';
export { canteenToday, dailyCounts, mealsThisMonth, recordCheckin, searchPeople, voidCheckin } from './checkins';
export { likeDish, listMenus, saveMenu } from './menus';
export { listFeedback, MAILBOX_PAGE_LIMIT, markFeedbackRead, myFeedback, replyFeedback, submitFeedback, unreadFeedbackCount } from './feedback';
export { loadCanteenSettings } from './settings';
export { registerCanteenTerminalRoutes } from './terminals';
