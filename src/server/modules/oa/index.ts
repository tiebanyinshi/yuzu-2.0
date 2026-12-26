// 员工办公（OA）领域对外的入口（8.2.3 起新加的引用从这里走；以前的引用照旧，check:gov 的 module-internal 只降不升）。

export { notify, registerNotificationVisibility } from './notifications';
// 在职员工的判断（学堂与员工培训一样只给在职员工用，docs/ACADEMY.md 第 8 节）
export { onDuty, onDutyIds } from './im';

// 员工小程序线（docs/STAFF_MP.md 第 5.3 节）：员工小程序端口把这些员工端接口原样挂上（只放行白名单里的），在职员工的判定与网页同一条
export { managesOrg, NOT_EMPLOYEE_ROLES, orgScope, storeCond } from './org';
// CRM 客服差评评查的「部门负责人」与汤崎 WCP 通讯录同一个算法（docs/CS_REVIEWS.md，KF19）
export { loadOrg } from './org';
export type { OrgScope } from './org';
export { registerOaPunchRoutes } from './punches';
export { registerOaScheduleRoutes } from './schedules';
export { registerOaScheduleGrantRoutes, resolveScheduleAccess } from './schedule-grants';
export { registerOaFaceRoutes } from './faces';
export { registerOaImRoutes } from './im';
export { registerOaImGroupRoutes } from './im-groups';
export { registerOaAttendanceDailyRoutes, resettleStaffDays } from './attendance-daily';
export { lockSetup } from './attendance-setup';
export { lockStaffAttendance } from './schedule-overlap';
export { registerOaLeaveRoutes } from './leave';
export { attachmentsOf, bindAttachments, registerAttachmentRef, registerOaAttachmentRoutes } from './attachments';
export { registerOaApprovalRoutes } from './approvals';
export { registerOaNotificationRoutes } from './notifications';
export { registerOaAnnouncementRoutes } from './announcements';
export { registerOaPayrollRoutes } from './payroll';
export { registerOaPayrollTechCommissionRoutes } from './payroll-tech-commission';
export { registerOaDirectoryRoutes } from './directory';
export { registerOaProfileRoutes } from './profile';
// 8.3.64 审批流程管理 2.0（docs/OA_APPROVAL_V2.md）
export { registerOaApprovalDesignerRoutes } from './approval-designer';
export { registerOaJobTitleRoutes } from './job-titles';
export { registerOaStaffOverwriteRoutes } from './staff-overwrite';
export { runApprovalTimeoutReminders } from './approvals';
export { FACE_MODEL, faceEngineOf, faceKeyOf, loadFaceRules, lockFaceStaff, runFaceRetention } from './face-v2';
