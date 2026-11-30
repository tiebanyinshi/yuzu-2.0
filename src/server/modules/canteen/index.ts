// 员工食堂 · 柚子饭堂领域对外的入口（新加的跨领域引用从这里走，check:gov 的 module-internal 只降不升）。
// 员工小程序线（docs/STAFF_MP.md 第 5.4 节）：员工小程序端口用员工账号对上的饭堂身份调这些（规则照饭堂原来的）。
// 8.2.47 柚子饭堂网页停用：登录核对与会话（portal-auth）只剩员工小程序还在调，员工小程序线停用饭堂账号登录以后一起删。

export type { CanteenSessionEmployee } from './types';
export { canteenTokenHash, createCanteenSession, destroyCanteenSession, findLoginRow, loginCanteen, resolveCanteenSession, verifyLoginRow } from './portal-auth';
export { createEmployee } from './employees';
export { employeeCodeKey } from './code';
export { canteenToday, mealsThisMonth, recordCheckin, searchPeople, voidCheckin } from './checkins';
export { likeDish, listMenus, saveMenu } from './menus';
export { listFeedback, MAILBOX_PAGE_LIMIT, markFeedbackRead, myFeedback, replyFeedback, submitFeedback, unreadFeedbackCount } from './feedback';
export { loadCanteenSettings } from './settings';
export { registerCanteenTerminalRoutes } from './terminals';
