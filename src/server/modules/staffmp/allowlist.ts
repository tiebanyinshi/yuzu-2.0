// 员工小程序端口上原样挂着的 WCP、员工培训、汤崎学堂接口（docs/STAFF_MP.md 第 5.3、8.2 节）。
// 这些模块整个挂上来（管理用的接口也在同一个模块里），只有这张表里的「方法 + 路由」放行，别的一律当没有这个接口（404）。
// 规则、权限照旧由各模块自己的守卫当场核对；这张表只决定员工小程序能碰哪些接口。加一条要在设计稿第 8.2 节写清用途，
// tests/staffmp-port.test.ts 核对每一条都对得上真实的路由、没有管理接口。

import { STAFFMP_PASSTHROUGH, STAFFMP_PREFIX } from '@shared/staffmp';
import { decodedPath } from '../../lib/paths';

export const STAFFMP_ALLOWLIST: readonly string[] = [
  // 打卡与考勤：今天的打卡页、打卡（外勤带照片）、我的排班、「我的排班」下的班次信息（WCP RD-06，只读：门店启用的班次）、我的考勤、我的假期
  'GET /api/oa/attendance/today',
  'POST /api/oa/attendance/punch',
  // 人脸录入（员工小程序 1.6.0，店主 2026-11-30「员工个人功能都放进小程序」）：看自己的录入状态、交 3 张照片等人事审核；
  // 审核、停用、比对服务状态在后台。要人脸的考勤组打卡时自拍一张，照片走上面的附件上传，打卡带 faceImageId
  'GET /api/oa/face/me',
  'POST /api/oa/face/enroll',
  // 人脸 2.0（主线 8.3.85，docs/FACE_V2.md）：同意书（看、同意 / 不同意 / 撤回）、旧版录入的单张核对、拍摄（enroll 动态录入、punch 刷脸打卡）与交画面；
  // 小程序接上以后录入带 captureId、打卡带 faceChallengeId（旧版 3 张照片、faceImageId 照样能用）。规则（试运行或拦）在后台
  'GET /api/oa/face/consent',
  'POST /api/oa/face/consent',
  'POST /api/oa/face/check',
  'POST /api/oa/face/challenge',
  'POST /api/oa/face/challenge/:id/frames',
  // 消息（员工小程序 1.7.0，店主 2026-11-30「员工个人功能都放进小程序」）：与网页一样短轮询（没有长连接）——
  // 同步（未读、最新一条、最近撤回）、会话列表、会话详情、历史、取新消息、发消息（带操作编号）、撤回、已读、退群、发起单聊、部门群；
  // 是不是成员、能不能用即时通讯由门店系统当场核对。
  // 1.7.1 起：建群（带操作编号 oa_im_group，能确认作废）、群管理（拉人、移出、设 / 撤管理员、转让群主、改群名、群公告、解散；
  // 不带操作编号、按结果幂等，谁能做由门店系统照 shared/oa-im 的规则当场核对）
  'GET /api/oa/im/sync',
  'GET /api/oa/im/conversations',
  'GET /api/oa/im/conversations/:id',
  'GET /api/oa/im/conversations/:id/messages',
  'GET /api/oa/im/conversations/:id/poll',
  'POST /api/oa/im/conversations/:id/messages',
  'POST /api/oa/im/messages/:id/revoke',
  'POST /api/oa/im/conversations/:id/read',
  'POST /api/oa/im/conversations/:id/leave',
  'POST /api/oa/im/direct',
  'POST /api/oa/im/dept-groups',
  'POST /api/oa/im/groups',
  'POST /api/oa/im/conversations/:id/members',
  'POST /api/oa/im/conversations/:id/members/:staffId/remove',
  'PUT /api/oa/im/conversations/:id/members/:staffId/role',
  'POST /api/oa/im/conversations/:id/transfer',
  'PUT /api/oa/im/conversations/:id/name',
  'PUT /api/oa/im/conversations/:id/notice',
  'POST /api/oa/im/conversations/:id/dissolve',
  // 1.17.0（店主 2026-12-06 CH1–CH7，主线 #261）：删除聊天、清空聊天记录（都带页面上显示到的 upTo，只对自己）、置顶 / 免打扰、
  // 删除单条消息（只删自己看到的）；引用回复走上面的发消息（replyTo），查找走历史（?q=）；都只动自己的，门店系统当场核对是不是成员
  'POST /api/oa/im/conversations/:id/hide',
  'POST /api/oa/im/conversations/:id/clear',
  'PUT /api/oa/im/conversations/:id/prefs',
  'POST /api/oa/im/messages/:id/hide',
  // 个人资料与头像（1.17.0，CH1、CH6）：本人资料（只读）、换头像（图片先走附件上传）、恢复成姓名头像
  'GET /api/oa/me/profile',
  'PUT /api/oa/me/avatar',
  'POST /api/oa/me/avatar/reset',
  'GET /api/oa/me/schedule',
  'GET /api/oa/me/shifts',
  'GET /api/oa/me/attendance',
  'GET /api/oa/me/leave',
  // 附件：外勤照片上传；审批单、公告上的附件与缩略图（各模块登记了谁能看）
  'POST /api/oa/attachments',
  'GET /api/oa/attachments/:id',
  'GET /api/oa/attachments/:id/thumb',
  // 审批：发起申请（模板、提交，带操作编号）、列表（待我审批、我的申请、抄送我的）、红点数、详情、同意 / 驳回 / 转交、标已读
  'GET /api/oa/approval/templates',
  'POST /api/oa/approvals',
  'GET /api/oa/approvals',
  'GET /api/oa/approvals/summary',
  'GET /api/oa/approvals/:id',
  'POST /api/oa/approvals/:id/act',
  'POST /api/oa/approvals/:id/read',
  // 转交时选的人：在职员工的名字与部门（只读；员工小程序 1.3.0，店主 2026-11-30「员工个人功能都放进小程序」）
  'GET /api/oa/approval/people',
  // 排班管理与授权（员工小程序 1.4.0，店主 2026-11-30）：与网页手机版 /oa/schedule/manage、/oa/schedule/grants 同一套接口，
  // 能看谁、能排谁、能发布谁、能不能授权都由门店系统的 resolveScheduleAccess 当场核对；批量排班留在电脑上
  'GET /api/oa/attendance/schedule-access',
  'GET /api/oa/attendance/schedule',
  'POST /api/oa/attendance/schedule',
  'POST /api/oa/attendance/schedule/publish',
  'GET /api/oa/attendance/schedule-grants',
  'POST /api/oa/attendance/schedule-grants',
  'POST /api/oa/attendance/schedule-grants/:id/revoke',
  // 业财法审批（员工小程序 1.5.0，店主 2026-11-30「员工个人功能都放进小程序」）：员工用的那几样——发起一般事项、报销、出差、商务招待，
  // 列表（待我审批、我发起的、知会我的）、详情、同意 / 退回 / 驳回、发起人撤回 / 重新提交 / 办理；谁能看、能审由门店系统当场核对。
  // 角色映射、流程配置、导出、供应商、合同、付款、人事批量、用印证照、微信特批留在电脑上
  'GET /api/gf/meta',
  'GET /api/gf/docs',
  'POST /api/gf/docs',
  'GET /api/gf/docs/:id',
  'POST /api/gf/docs/:id/act',
  'POST /api/gf/docs/:id/submit',
  'POST /api/gf/docs/:id/withdraw',
  'POST /api/gf/docs/:id/execute',
  'POST /api/gf/expenses',
  'POST /api/gf/travel',
  'GET /api/gf/travel-budgets',
  'POST /api/gf/entertain',
  // 通知与公告
  // 敏感操作日报（员工小程序 1.11.0，店主 2026-12-04「目前只有总经办及以上还有技术支持部能看」）：某一个营业日的汇总、最近几天每天几笔；
  // 只读，谁能看由主线（daily-sensitive-notice.ts，口径 shared/daily-sensitive.ts）当场核对，别人 403
  'GET /api/oa/daily-sensitive',
  'GET /api/oa/daily-sensitive/days',
  'GET /api/oa/notifications',
  'GET /api/oa/notifications/unread-count',
  'POST /api/oa/notifications/read',
  'GET /api/oa/announcements',
  'GET /api/oa/announcements/:id',
  'POST /api/oa/announcements/:id/read',
  // 人事：我的工资条（明细每次记审计）、签收；通讯录
  'GET /api/oa/my/payslips',
  'GET /api/oa/my/payslips/:id',
  'POST /api/oa/my/payslips/:id/sign',
  'GET /api/oa/directory',
  // 员工培训（知识库）：文件夹、搜索、文件列表、文件内容（分段）、记看过
  'GET /api/training/folders',
  'GET /api/training/search',
  'GET /api/training/folders/:id/files',
  'GET /api/training/files/:id/content',
  'POST /api/training/files/:id/viewed',
  // 汤崎学堂（员工端，docs/ACADEMY.md；员工小程序线 F 与第二版）：首页、课程与课时、学习时长、学完了、测验（开卷带操作编号、交卷按卷子认、
  // 交过的结果）、每日一练（带操作编号）、一张学习地图；第二版加「我的」（证书、掌握度）、榜单、课程评分、问柚子（带操作编号）、
  // 带教签核（待签的、签核带操作编号；权限与部门范围由学堂当场核对）。管理端（/api/admin/academy/*）不在这里；地图列表没有页面，不挂
  'GET /api/academy/home',
  'GET /api/academy/courses',
  'GET /api/academy/courses/:id',
  'GET /api/academy/lessons/:id',
  'POST /api/academy/lessons/:id/ping',
  'POST /api/academy/lessons/:id/complete',
  'POST /api/academy/lessons/:id/quiz',
  'POST /api/academy/attempts/:id/submit',
  'GET /api/academy/attempts/:id',
  'GET /api/academy/daily',
  'POST /api/academy/daily/answer',
  'GET /api/academy/paths/:id',
  'GET /api/academy/me',
  'GET /api/academy/rank',
  'POST /api/academy/courses/:id/feedback',
  'GET /api/academy/courses/:id/tutor',
  'POST /api/academy/courses/:id/tutor',
  'GET /api/academy/coach',
  'POST /api/academy/signoffs',
  // 账号：老账号第一次登录选新岗位（8.1.18，GW7）——一线员工不用去找电脑（外面的地址 /api/staffmp/account/…）
  'GET /api/auth/position-options',
  'POST /api/auth/position',
];

const ALLOWED = new Set(STAFFMP_ALLOWLIST);

/** 这次请求能不能进：员工小程序自己的接口都能进；挂上来的只认白名单（HEAD 按 GET 算） */
export function passthroughAllowed(method: string, route: string): boolean {
  if (route.startsWith(`${STAFFMP_PREFIX}/`)) return true;
  const m = method === 'HEAD' ? 'GET' : method;
  return ALLOWED.has(`${m} ${route}`);
}

/** 直接用里面的地址（不带 /api/staffmp 前缀）进来的：当作没有这个接口 */
const BLOCKED = `${STAFFMP_PREFIX}/_not_found`;

/**
 * 改写地址（Fastify 的 rewriteUrl，在找路由之前）：/api/staffmp/oa/… → /api/oa/…，/api/staffmp/training/… → /api/training/…，
 * /api/staffmp/account/… → /api/auth/…；不带前缀直接打里面的地址的，改到一个不存在的地址（放 Caddy 的服务器只转 /api/staffmp/*，
 * 端口上也不认里面的地址）。按解码后的路径判断（/api/staffmp/%6fa/… 与 /api/staffmp/oa/… 是同一个，lib/paths）
 */
export function rewriteStaffMpUrl(url: string): string {
  const path = decodedPath(url);
  const q = url.indexOf('?');
  const query = q >= 0 ? url.slice(q) : '';
  for (const { outside, inside } of STAFFMP_PASSTHROUGH) {
    const prefix = `${STAFFMP_PREFIX}/${outside}/`;
    // 余下的部分按段重新编码（解码后的「?」「#」不会被当成查询串）
    if (path.startsWith(prefix)) return `/api/${inside}/${path.slice(prefix.length).split('/').map(encodeURIComponent).join('/')}${query}`;
  }
  for (const { inside } of STAFFMP_PASSTHROUGH) {
    if (path === `/api/${inside}` || path.startsWith(`/api/${inside}/`)) return BLOCKED;
  }
  return url;
}
