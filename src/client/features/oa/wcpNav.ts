// WCP（员工工作台，原「办公」）的入口清单：WCP 外壳的侧栏与手机顶栏的页面名用这一份（店主 2026-11-24，docs/BOARDS.md；首页的方块 8.2.47 随网页个人首页删了）。

import {
  Bell,
  BookOpen,
  BookUser,
  CalendarCheck,
  CalendarDays,
  Fingerprint,
  Landmark,
  GraduationCap,
  Megaphone,
  MessagesSquare,
  Palmtree,
  ReceiptText,
  ScanFace,
  SlidersHorizontal,
  Stamp,
  UserRound,
  LayoutGrid,
  type LucideIcon,
} from 'lucide-react';
import { ADMIN_SECTIONS, visibleBoardSections } from '@shared/admin';
import { useCan, useSession } from '../../lib/session';

export interface WcpNavItem {
  to: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  testId: string;
}

export const WCP_TILES: readonly WcpNavItem[] = [
  { to: '/oa/im', label: '消息', hint: '同事单聊、群聊，发图片与文件', icon: MessagesSquare, testId: 'oa-tile-im' },
  { to: '/oa/directory', label: '通讯录', hint: '按部门找同事、看资料、发消息', icon: BookUser, testId: 'oa-tile-directory' },
  { to: '/oa/approvals', label: '审批', hint: '请假、加班、出差、报销、补卡、用章', icon: Stamp, testId: 'oa-tile-approvals' },
  // 业财法审批（店主 2026-11-26，docs/APPROVAL_V4.md）：审批链、会签、知会、微信特批补登；角色映射在里面（店主）
  { to: '/oa/gov', label: '业财法审批', hint: '合同、付款、采购等事项的审批链与知会', icon: Landmark, testId: 'oa-tile-gov' },
  { to: '/oa/punch', label: '打卡', hint: '按排班打上下班卡、外勤打卡', icon: Fingerprint, testId: 'oa-tile-punch' },
  { to: '/oa/schedule', label: '我的排班', hint: '这个月每天上什么班', icon: CalendarDays, testId: 'oa-tile-schedule' },
  { to: '/oa/attendance', label: '我的考勤', hint: '每天的考勤结果、迟到缺卡', icon: CalendarCheck, testId: 'oa-tile-attendance' },
  { to: '/oa/leave', label: '假期余额', hint: '年假等还剩几天、发放与扣减明细', icon: Palmtree, testId: 'oa-tile-leave' },
  { to: '/oa/payslips', label: '工资条', hint: '按月看本人的工资条、确认签收', icon: ReceiptText, testId: 'oa-tile-payslips' },
  { to: '/oa/face', label: '人脸录入', hint: '打卡要人脸的先录入、等审核', icon: ScanFace, testId: 'oa-tile-face' },
  // 汤崎学堂（店主 2026-11-27，docs/ACADEMY.md，XT01）：原来的「员工培训」宫格改成「学堂」；培训资料在学堂首页的「知识库」入口
  { to: '/oa/academy', label: '学堂', hint: '学习地图、必修课、每日一练、证书，培训资料也在这里', icon: GraduationCap, testId: 'oa-tile-academy' },
  { to: '/oa/announcements', label: '公告', hint: '公司与部门通知公告、已读确认', icon: Megaphone, testId: 'oa-tile-announcements' },
  { to: '/oa/notifications', label: '通知', hint: '排班变更、审批、工资条、公告等提醒', icon: Bell, testId: 'oa-tile-notifications' },
];

/** 这位账号的 WCP 入口：人人都有的十三项，加上有人员与行政任一分区权限时的「WCP 设置」（进第一个能进的分区） */
export function useWcpNav(): WcpNavItem[] {
  const can = useCan();
  const session = useSession();
  const wcp = visibleBoardSections('wcp', can, session.erpModules);
  return wcp.length
    ? [
        ...WCP_TILES,
        {
          to: ADMIN_SECTIONS[wcp[0]!].path,
          label: 'WCP 设置',
          hint: '员工账号、组织架构、考勤、审批模板、工资条、员工培训、学堂、公司公告、食堂与巡场',
          icon: SlidersHorizontal,
          testId: 'oa-tile-settings',
        },
      ]
    : [...WCP_TILES];
}

/**
 * 手机端底部 4 个 Tab（店主 2026-11-25《员工办公系统建设需求文档 v1.1》第二节，参考钉钉排版；docs/OA_MOBILE.md）：
 * 工作台、消息、学堂（原来的知识库：员工培训，店主确认就是 WCP 知识模块；2026-11-27 起学堂首页里进知识库）、我的。宽屏照旧是左边一列，不出这一排。
 * 没列在别的 Tab 里的页面（打卡、审批、工资条……）都算工作台下面的。
 */
export interface WcpTab {
  key: 'work' | 'messages' | 'knowledge' | 'me';
  to: string;
  label: string;
  icon: LucideIcon;
  /** 这些地址开头的页面亮这个 Tab */
  prefixes: readonly string[];
}
/**
 * 「工作台」指向的地方：网页 /oa（WcpEntry：有后台权限的进 WCP 后台，没有的提示「请在员工小程序里使用 WCP」）。
 * 员工个人的 WCP 在员工小程序里（8.2.42）；网页上的个人首页（8.2.42 挪到 /oa/home）8.2.47 删了
 */
export const WCP_HOME = '/oa';

export const WCP_TABS: readonly WcpTab[] = [
  { key: 'work', to: WCP_HOME, label: '工作台', icon: LayoutGrid, prefixes: [] },
  { key: 'messages', to: '/oa/im', label: '消息', icon: MessagesSquare, prefixes: ['/oa/im', '/oa/notifications'] },
  // 「知识库」改叫「学堂」（XT01）：学堂首页里有知识库（员工培训的文件夹）入口，两边都亮这个 Tab
  { key: 'knowledge', to: '/oa/academy', label: '学堂', icon: BookOpen, prefixes: ['/oa/academy', '/oa/training'] },
  { key: 'me', to: '/oa/me', label: '我的', icon: UserRound, prefixes: ['/oa/me', '/oa/leave', '/oa/face'] },
];

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** 地址属于哪个 Tab */
export function wcpTabOf(pathname: string): WcpTab {
  const path = pathname.replace(/\/+$/, '') || WCP_HOME;
  return WCP_TABS.find((t) => t.prefixes.some((p) => under(path, p))) ?? WCP_TABS[0]!;
}

/** 是不是某个 Tab 的首页（手机顶栏上不出「返回」） */
export function isWcpTabRoot(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '') || WCP_HOME;
  return WCP_TABS.some((t) => t.to === path);
}
