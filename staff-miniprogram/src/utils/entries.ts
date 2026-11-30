// 「工作台」的入口（docs/STAFF_MP.md 第 2.4 节）：按要办的事分组。服务端在「我是谁」里给出这个人能用的入口（entries），
// 这里只管每个入口叫什么、什么图标、去哪一页、搜什么词能搜到。page 为空的入口还没做到小程序里（不显示）。

import type { StaffMpEntryKey } from '../../../src/shared/staffmp';

export interface EntryDef {
  key: StaffMpEntryKey;
  label: string;
  /** 图标名（src/assets/icons/<名字>.png，scripts/render-icons.mjs 生成） */
  icon: string;
  group: EntryGroup;
  /** 去哪一页；还没做到小程序里的为空 */
  page: string | null;
  /** 搜索时还认哪些词 */
  keywords: string[];
}

export type EntryGroup = 'attendance' | 'approval' | 'meal' | 'patrol' | 'people' | 'learn';

export const GROUP_LABELS: Record<EntryGroup, string> = {
  attendance: '考勤',
  approval: '申请与审批',
  meal: '吃饭',
  patrol: '巡场',
  people: '人事',
  learn: '学习',
};

export const GROUP_ORDER: EntryGroup[] = ['attendance', 'approval', 'meal', 'patrol', 'people', 'learn'];

export const ENTRIES: EntryDef[] = [
  { key: 'punch', label: '打卡', icon: 'punch', group: 'attendance', page: '/pages/punch/index', keywords: ['上班', '下班', '考勤', '外勤'] },
  { key: 'schedule', label: '我的排班', icon: 'schedule', group: 'attendance', page: '/pages/schedule/index', keywords: ['班次', '排班', '上班时间'] },
  { key: 'scheduleManage', label: '排班管理', icon: 'scheduleManage', group: 'attendance', page: '/pages/schedule-manage/index', keywords: ['排班', '排班表', '发布排班', '给员工排班'] },
  { key: 'scheduleGrants', label: '排班授权', icon: 'scheduleGrants', group: 'attendance', page: '/pages/schedule-grants/index', keywords: ['授权', '排班权限', '代排'] },
  { key: 'attendance', label: '考勤记录', icon: 'attendance', group: 'attendance', page: '/pages/attendance/index', keywords: ['迟到', '早退', '缺卡', '补卡'] },
  { key: 'face', label: '人脸录入', icon: 'face', group: 'attendance', page: '/pages/face/index', keywords: ['人脸', '刷脸', '自拍', '打卡'] },
  { key: 'leave', label: '假期余额', icon: 'leave', group: 'attendance', page: '/pages/leave/index', keywords: ['请假', '年假', '调休', '假'] },
  { key: 'approvals', label: '申请与审批', icon: 'approvals', group: 'approval', page: '/pages/approvals/index', keywords: ['请假', '补卡', '审批', '申请', '异议'] },
  { key: 'gov', label: '业财法审批', icon: 'gov', group: 'approval', page: '/pages/gov/index', keywords: ['报销', '出差', '招待', '业财法', '事项', '费用'] },
  { key: 'canteen', label: '饭卡码', icon: 'canteen', group: 'meal', page: '/pages/meal/index', keywords: ['吃饭', '食堂', '菜单', '饭堂'] },
  { key: 'canteenFeedback', label: '跟柚子说', icon: 'feedback', group: 'meal', page: '/pages/feedback/index', keywords: ['柚子', '留言', '心愿', '意见', '建议', '碎碎念'] },
  { key: 'canteenScan', label: '扫码核餐', icon: 'scan', group: 'meal', page: '/pages/canteen-scan/index', keywords: ['食堂', '扫码', '核餐', '登记', '出品'] },
  { key: 'canteenMenuEdit', label: '改菜单', icon: 'menuEdit', group: 'meal', page: '/pages/menu-edit/index', keywords: ['菜单', '发布', '出品', '厨房', '饭堂'] },
  { key: 'canteenMailbox', label: '柚子信箱', icon: 'mailbox', group: 'meal', page: '/pages/mailbox/index', keywords: ['信箱', '留言', '回信', '跟柚子说', '人事'] },
  { key: 'patrol', label: '扫码巡场', icon: 'patrol', group: 'patrol', page: '/pages/patrol/index', keywords: ['巡场', '安保', '巡逻'] },
  { key: 'patrolLocked', label: '扫码巡场', icon: 'patrol', group: 'patrol', page: '/pages/patrol/index', keywords: ['巡场', '安保', '巡逻'] },
  { key: 'patrolLog', label: '巡场记录', icon: 'patrolLog', group: 'patrol', page: '/pages/patrol-log/index', keywords: ['巡场', '记录', '漏巡'] },
  { key: 'payslips', label: '工资条', icon: 'payslips', group: 'people', page: '/pages/payslips/index', keywords: ['工资', '薪资', '签收'] },
  { key: 'directory', label: '通讯录', icon: 'directory', group: 'people', page: '/pages/directory/index', keywords: ['电话', '同事', '联系'] },
  { key: 'announcements', label: '公告', icon: 'announcements', group: 'people', page: '/pages/announcements/index', keywords: ['通知', '公司公告'] },
  { key: 'knowledge', label: '知识库', icon: 'knowledge', group: 'learn', page: '/pages/learn/index', keywords: ['培训', '资料', '应知应会', '学习'] },
  { key: 'academy', label: '汤崎学堂', icon: 'academy', group: 'learn', page: '/pages/academy-courses/index', keywords: ['学习', '课程', '必修', '考试', '每日一练', '学习地图'] },
  { key: 'academyCoach', label: '带教签核', icon: 'academy', group: 'learn', page: '/pages/academy-coach/index', keywords: ['带教', '签核', '实操', '师傅', '考核'] },
];

export interface EntryView {
  key: StaffMpEntryKey;
  label: string;
  icon: string;
  page: string;
}

export interface GroupView {
  group: EntryGroup;
  label: string;
  entries: EntryView[];
}

/** 这个人能用的、已经做到小程序里的入口，按组排好；keyword 不为空时只留叫这个名字、或认这个词的（纯函数，单元测试核对） */
export function entryGroups(allowed: readonly StaffMpEntryKey[], keyword = ''): GroupView[] {
  const k = keyword.trim();
  const has = new Set(allowed);
  const usable = ENTRIES.filter((e) => has.has(e.key) && e.page !== null).filter((e) => !k || e.label.includes(k) || e.keywords.some((w) => w.includes(k) || k.includes(w)));
  return GROUP_ORDER.map((group) => ({
    group,
    label: GROUP_LABELS[group],
    entries: usable.filter((e) => e.group === group).map((e) => ({ key: e.key, label: e.label, icon: e.icon, page: e.page! })),
  })).filter((g) => g.entries.length > 0);
}
