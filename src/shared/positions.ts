// 组织架构与岗位（8.1.18，店主 2026-11-20《组织架构与岗位体系》表格；docs/POSITIONS_V8118.md，GW1–GW9）。
//
// 后台「添加员工」原来按九个内置岗位（店主、店总、值班经理……）加可叠加的职责建账号；8.1.18 起改成
// 「先选部门 → 再选岗位（负责人 / 员工）」，系统按岗位自动套用管理员级别与权限模板：
// - 超级管理员 = 总裁；高级管理员 = 总经办成员与各部门负责人；管理员 = 各部门员工（表 2「三级管理员权限总览」）。
// - 每个岗位的默认权限按表 3「分部门岗位职权配置」的八列（✔ / ✘）定：每项权限归到其中一列（PERMISSION_COLUMN），
//   岗位只拿打了 ✔ 的那几列里、与本部门业务相关的权限（POSITION_DEFAULTS）。tests/positions.test.ts 逐列核对。
// - 超级管理员可以在后台「岗位权限」按岗位逐项开关（settings.position_permissions，存相对默认的增减），
//   也可以在员工档案里给某一个人逐项微调（staff.permission_adjust）。
// - 权限检查照旧用 src/shared/permissions.ts 的权限项；岗位另外带一个「旧岗位」与职责（legacyRole、duties），
//   只给按旧岗位判断的几处用（审批的「店总」「财务」「法务」组、店主专属的操作、客户部的客户经理等），不决定权限。

import type { Duty, Permission, Role } from './permissions';

/**
 * 组织 / 部门：总裁（公司）、总经办，以及各部门（表 1；大客户部 8.1.18 新增，库存、采购归外联部；
 * 保安部、技术支持部 8.2.41 新增，店主 2026-11-30：保安部只有巡场，技术支持部在平台上的权限等同超级管理员）。
 * 后台「组织架构」新建的部门（键是 x + 9 个小写字母）不在这里，岗位见下面的「自建部门」
 */
export const ORG_DEPARTMENTS = [
  { key: 'company', name: '汤崎汤泉生活（公司）' },
  { key: 'gmo', name: '总经办' },
  { key: 'hr', name: '人力行政部' },
  { key: 'front', name: '前厅部' },
  { key: 'male', name: '男宾部' },
  { key: 'female', name: '女宾部' },
  { key: 'ent', name: '娱乐部' },
  { key: 'dining', name: '餐饮部' },
  { key: 'kangmei', name: '康美部' },
  { key: 'kitchen', name: '出品部' },
  { key: 'wellness', name: '保健部' },
  { key: 'eng', name: '工程部' },
  { key: 'finance', name: '财务部' },
  { key: 'outreach', name: '外联部' },
  { key: 'vip', name: '大客户部' },
  { key: 'security', name: '保安部' },
  { key: 'tech', name: '技术支持部' },
  // 客服部（店主 2026-12-09 KF1，docs/CS_REVIEWS.md）：登记各部门差评、公示、评查，抄送部门负责人（CRM「客服」板块）
  { key: 'cs', name: '客服部' },
] as const;
export type OrgDepartment = (typeof ORG_DEPARTMENTS)[number]['key'];
/** 下设负责人与员工的部门（公司、总经办以外的全部） */
export type LinedDepartment = Exclude<OrgDepartment, 'company' | 'gmo'>;
export const LINED_DEPARTMENTS = ORG_DEPARTMENTS.map((d) => d.key).filter((k): k is LinedDepartment => k !== 'company' && k !== 'gmo');
/** 8.1.18 表 3 那十三个部门（逐列核对的用例按它；保安部、技术支持部、客服部是后来按店主的话加的，规则另写） */
export const TABLE3_DEPARTMENTS: readonly LinedDepartment[] = LINED_DEPARTMENTS.filter((k) => k !== 'security' && k !== 'tech' && k !== 'cs');

export const ADMIN_LEVELS = ['super', 'senior', 'admin'] as const;
export type AdminLevel = (typeof ADMIN_LEVELS)[number];
export const ADMIN_LEVEL_LABELS: Record<AdminLevel, string> = { super: '超级管理员', senior: '高级管理员', admin: '管理员' };

/**
 * 自建部门（WCP RD-04 起后台「组织架构」新建的部门；8.2.41 起新建时自动下设「负责人」「员工」两个岗位，店主 2026-11-30：
 * 「新建部门，实际上不会有专门的部门岗位权限出来让我选择」）。键由服务端生成：x + 9 个小写字母，与内置部门的键不会撞
 */
export type CustomDepartment = `x${string}`;
export const CUSTOM_DEPT_PATTERN = /^x[a-z]{9}$/;
export const isCustomDepartment = (key: unknown): key is CustomDepartment => typeof key === 'string' && CUSTOM_DEPT_PATTERN.test(key);
export type CustomPositionKey = `${CustomDepartment}.${'lead' | 'staff'}`;
const CUSTOM_POSITION_PATTERN = /^x[a-z]{9}\.(lead|staff)$/;
export const isCustomPosition = (key: unknown): key is CustomPositionKey => typeof key === 'string' && CUSTOM_POSITION_PATTERN.test(key);

/** 写在代码里的岗位 */
/**
 * 部门里负责人、员工以外另设的岗位（店主 2026-12-16：财务部的「库管」，docs/POSITIONS_V8118.md 第 6 节，迁移 697–699）。
 * 键仍是「部门.岗位」，部门所属照前半段认（组织架构、部门群、审批、考勤与 departmentOfPosition 一样）
 */
export type ExtraPositionKey = 'finance.keeper';
export const EXTRA_POSITIONS: Partial<Record<LinedDepartment, readonly ExtraPositionKey[]>> = { finance: ['finance.keeper'] };
export type BuiltinPositionKey = 'president' | 'gmo' | `${LinedDepartment}.${'lead' | 'staff'}` | ExtraPositionKey;
export type PositionKey = BuiltinPositionKey | CustomPositionKey;
/** 岗位所在的部门（内置的或自建的） */
export type PositionDepartment = OrgDepartment | CustomDepartment;

/** 平台上拥有全部权限的岗位：总裁，与技术支持部（店主 2026-11-30「员工在平台的权限等同于超级管理员」） */
export const ALL_PERMISSION_POSITIONS: readonly PositionKey[] = ['president', 'tech.lead', 'tech.staff'];
export const hasAllPermissions = (position: PositionKey | null | undefined): boolean => !!position && ALL_PERMISSION_POSITIONS.includes(position);
/**
 * 最高权限的账号（8.2.44）：总裁（店主）或全部权限的岗位（总裁、技术支持部）。人事有「管理员工账号」以后，
 * 开、改、重置密码、办离职这几样碰到最高权限的账号，只有最高权限的人自己能做，免得人事把自己或别人升成超级管理员。
 */
export const isTopAccount = (role: string, position: string | null | undefined): boolean => role === 'owner' || (!!position && (ALL_PERMISSION_POSITIONS as readonly string[]).includes(position));

/** 表 3 的八列 */
export const PERMISSION_COLUMNS = [
  { key: 'own', label: '本人经办记录' },
  { key: 'dept', label: '本部门台账 / 报表' },
  { key: 'cross', label: '跨部门数据' },
  { key: 'entry', label: '业务录入 / 下单' },
  { key: 'approve', label: '单据审核 / 审批' },
  { key: 'member', label: '会员与券管理' },
  { key: 'account', label: '账号与权限配置' },
  { key: 'base', label: '基础数据 / 价格配置' },
] as const;
export type PermissionColumn = (typeof PERMISSION_COLUMNS)[number]['key'];

/**
 * 每项权限归哪一列（后台「岗位权限」按这八列分组显示；tests/positions.test.ts 核对每项都归了列）。
 * 「查看当日流水与日结」归本人经办：收银员交班要看当班的流水（GW4 待确认）。
 */
export const PERMISSION_COLUMN: Record<Permission, PermissionColumn> = {
  // 本人经办记录
  'guide.view': 'own',
  'device.view': 'own',
  'print.network': 'own',
  'ledger.readToday': 'own',
  'member.lookup': 'own',
  // 技师手机端（docs/TECH_MOBILE.md）：技师本人查自己钟单 / 提成 / 接钟确认，算本人经办
  'techMobile.use': 'own',
  'techMobile.commission': 'own',
  // 业务录入 / 下单
  'customer.read': 'entry',
  'customer.operate': 'entry',
  'concierge.read': 'entry',
  'concierge.operate': 'entry',
  'member.read': 'entry',
  'member.write': 'entry',
  'recharge.create': 'entry',
  'consume.create': 'entry',
  'consume.customAmount': 'entry',
  'member.refund': 'entry',
  // 退储值审批（店主 2026-12-24）：财务的账务录入；批准只有总裁
  'memberRefund.review': 'entry',
  'memberRefund.approve': 'approve',
  'member.card': 'entry',
  'countcard.sell': 'entry',
  'platform.redeem': 'entry',
  'benefit.use': 'entry',
  'frontdesk.read': 'entry',
  'frontdesk.operate': 'entry',
  'frontdesk.lockers': 'entry',
  'frontdesk.checkout': 'entry',
  'frontdesk.onAccount': 'entry',
  // 查看库存与物资单据：入库、采购、领料要先看得到库存（ERP 的库存、采购页都要它），算业务录入
  'inventory.read': 'entry',
  'inventory.operate': 'entry',
  'inventory.receiptPrice': 'entry',
  'purchase.manage': 'entry',
  'supplierReturn.create': 'entry',
  'supplierReturn.answer': 'entry',
  'payable.manage': 'entry',
  'deptStock.operate': 'entry',
  'expense.manage': 'entry',
  'petty.manage': 'entry',
  'request.create': 'entry',
  'request.stock': 'entry',
  'contract.manage': 'entry',
  'payment.request': 'entry',
  'invoice.manage': 'entry',
  'invoice.issue': 'entry',
  'ar.manage': 'entry',
  // 布草的页面与列表接口都要「看」这一项，开单离不开它：跟着录入走（Codex 审查 036b336）
  'linen.read': 'entry',
  'costcard.dining': 'entry',
  'costcard.ent': 'entry',
  'costcard.kangmei': 'entry',
  'costcard.daily': 'entry',
  'costcard.price': 'entry',
  'costcard.all': 'cross',
  'linen.manage': 'entry',
  // 备用金申用（8.1.42，原来零采备用金的看与办两项并成一项）
  'petty.use': 'entry',
  'asset.manage': 'entry',
  'technician.dispatch': 'entry',
  'technician.announce': 'entry',
  'technician.board': 'entry',
  'technician.roomTerminal': 'entry',
  // 项目安排、看平面图（店主 2026-12-15，康美部）：开单与看房态，跟着业务录入走
  'room.arrange': 'entry',
  'room.map': 'entry',
  'room.dispatch': 'entry',
  'room.session': 'entry',
  // 泡池（店主 2026-12-16，男宾部、女宾部看泡池、不看钟房）：刷手牌、刷工牌派钟，跟着业务录入走
  'technician.pool': 'entry',
  // 看技师电话（技师 12.02）：门店管理者看，随部门负责人
  'technician.phone': 'dept',
  // 技师提成绩效（12.13 第 3 条）：保健部负责人（高级管理员）与总经办，随部门负责人那一列
  'technician.performance': 'dept',
  // 康美部员工出单统计（店主 2026-12-19）：康美部负责人与总经办，绝不给普通员工
  'kangmeiSales.read': 'dept',
  'dining.order': 'entry',
  'dining.ledger': 'dept',
  'dining.kitchen': 'entry',
  // 柚子饭堂改菜单、核餐（8.2.44，出品部的日常活）
  'canteen.menu': 'entry',
  'canteen.checkin': 'entry',
  // 柚子信箱（8.2.44，人事看、回员工留言）
  'canteen.mailbox': 'entry',
  'dining.orderRestaurant': 'entry',
  'dining.orderWater': 'entry',
  'dining.orderFruit': 'entry',
  // 在餐厅只点、只退酒水（店主 2026-12-31，迁移 1198，给娱乐部）
  'dining.orderRestaurantDrinks': 'entry',
  // 退菜按出品口（8.1.17）：能挂账、点单的岗位照旧能退本人经手的菜（大额要当场授权），算业务录入
  'dining.voidRestaurant': 'entry',
  'dining.voidWater': 'entry',
  'dining.voidFruit': 'entry',
  'dining.voidRestaurantDrinks': 'entry',
  'emenu.view': 'entry',
  'room.operate': 'entry',
  'room.housekeep': 'entry',
  'booking.manage': 'entry',
  'group.manage': 'entry',
  'booking.technician': 'entry',
  'location.report': 'entry',
  'device.test': 'entry',
  'studio.edit': 'entry',
  // 本部门台账 / 报表
  'ledger.readHistory': 'dept',
  'ledger.export': 'dept',
  'report.technicians': 'dept',
  'report.members': 'dept',
  'inventory.export': 'dept',
  'payable.read': 'dept',
  'expense.read': 'dept',
  'expense.export': 'dept',
  'asset.read': 'dept',
  'contract.read': 'dept',
  'ar.read': 'dept',
  'gift.read': 'dept',
  'concierge.export': 'dept',
  'patrol.read': 'dept',
  'canteen.manage': 'dept',
  // 技师手机端管理：保健部负责人与总经办配置应用、关联技师、复核提成申诉
  'techMobile.manage': 'dept',
  'frontdesk.complaints': 'dept',
  // 跨部门数据
  'erp.revenue': 'cross',
  'board.read': 'cross',
  'board.submit': 'entry',
  'board.review': 'approve',
  'report.executive': 'cross',
  'report.commission': 'cross',
  'inventory.cost': 'cross',
  'deptCost.read': 'cross',
  'deptStock.audit': 'cross',
  'audit.read': 'cross',
  'location.view': 'cross',
  'marketing.cost': 'cross',
  'member.retention': 'cross',
  // 单据审核 / 审批（含当场授权、作废与冲销：管理员不可审核、不可删除业务单据）
  'approval.act': 'approve',
  'inventory.approve': 'approve',
  'request.review': 'approve',
  'expense.approve': 'approve',
  'consume.reverse': 'approve',
  'frontdesk.correct': 'approve',
  'technician.voidLate': 'approve',
  'frontdesk.checkoutVoid': 'approve',
  'frontdesk.backfill': 'approve',
  'frontdesk.supplement': 'approve',
  'frontdesk.refund': 'approve',
  'countcard.refund': 'approve',
  'platform.void': 'approve',
  'platform.settle': 'approve',
  'inventory.void': 'approve',
  'finance.void': 'approve',
  'settlement.close': 'approve',
  'auth.overLimit': 'approve',
  'auth.memberRefund': 'approve',
  'auth.memberPhone': 'approve',
  'auth.vipOverride': 'approve',
  'auth.discount': 'approve',
  'auth.checkinRisk': 'approve',
  // 8.2.4：返台补低消、当场授权公司承担
  'dining.returnTable': 'approve',
  'auth.companyCharge': 'approve',
  'gift.authorize': 'approve',
  'customer.manage': 'approve',
  'concierge.manage': 'approve',
  // 技师手机端换机审批：保健部负责人、人力行政部负责人与总经办审批换机与强解设备
  'techMobile.deviceApprove': 'approve',
  // 会员与券管理
  'coupon.issue': 'member',
  'coupon.void': 'member',
  'member.status': 'member',
  'member.merge': 'member',
  'member.phone': 'member',
  'member.adjust': 'member',
  'gift.issue': 'member',
  'recharge.customBonus': 'member',
  'mp.unbind': 'member',
  'frontdesk.blacklist': 'member',
  // 账号与权限配置
  'staff.manage': 'account',
  'positions.manage': 'account',
  'staff.dept': 'account',
  'hr.org': 'account',
  'hr.importCrossDept': 'account',
  'approval.rules': 'account',
  // 基础数据 / 价格配置
  'settings.manage': 'base',
  'kangmeiSales.config': 'base',
  'catalog.manage': 'base',
  'member.rules': 'base',
  'coupon.manage': 'base',
  'benefit.publish': 'base',
  'gift.manage': 'base',
  'emenu.manage': 'base',
  'dining.settings': 'base',
  'dish.restaurant': 'base',
  'dish.water': 'base',
  'dish.fruit': 'base',
  'dish.price': 'base',
  'dish.import': 'base',
  'technician.manage': 'base',
  'inventory.master': 'base',
  'inventory.category': 'base',
  'inventory.department': 'base',
  'purchase.rules': 'base',
  'budget.manage': 'base',
  'device.manage': 'base',
  'frontdesk.tags': 'base',
  'wallet.opening': 'base',
  'mp.content': 'base',
  'mp.recharge': 'base',
  'mp.coupon': 'base',
  'mp.reminder': 'base',
  'mp.invite': 'base',
  'mp.food': 'base',
  'mp.booking': 'base',
  'studio.publish': 'base',
  'patrol.manage': 'base',
  'mp.support': 'entry',
  // 差评评查（KF7）：登记、评查、转发是业务录入；看的是全部门的差评，但公示栏本来全店可看，不另算跨部门
  'csReview.manage': 'entry',
  'hr.attendance': 'entry',
  'hr.attendanceDept': 'dept',
  // OA-12：审批模板（谁审批、谁抄送）算「账号与权限配置」（与组织架构同一列，总经办那一列不开），全部审批单算「跨部门数据」
  'oa.templates': 'account',
  // 8.3.64：新建审批模板（只能编辑自己建的与被指定的），人力行政部员工也要能建，算「业务录入」
  'oa.templateCreate': 'entry',
  'oa.all': 'cross',
  // OA-17：工资条（全员的薪资）算「账号与权限配置」那一列（部门员工、总经办那一列不开）
  'payroll.manage': 'account',
  // 员工培训（2026-11-25）：全公司的培训资料，与组织架构同一列
  'training.manage': 'account',
  // 汤崎学堂（2026-11-27）：全公司的课程、指派与学习数据，与员工培训同一列
  'academy.manage': 'account',
  // 带教签核：本部门员工的实操考核，与「本部门排班与考勤」同一列
  'academy.coach': 'dept',
  // 公司公告（员工办公 v1.1 第 5 批）：全公司与部门公告，与员工培训同一列
  'oa.announce': 'account',
  // 业财法审批的角色映射（2026-11-26）：谁是财总、CFO、董事长，算「账号与权限配置」
  'gf.roles': 'account',
};

export interface PositionDef {
  key: PositionKey;
  department: PositionDepartment;
  /** 岗位名称（表 1） */
  title: string;
  level: AdminLevel;
  /** 按旧岗位判断的几处用（见文件头）；不决定权限 */
  legacyRole: Role;
  duties: readonly Duty[];
  /** 表 3 这一行打了 ✔ 的列（总裁全部；总经办没有单独一行，按「高级管理员」跨部门：除账号与基础数据外都开） */
  columns: readonly PermissionColumn[];
  /** 表 3 那一格括号里的说明（只用来显示） */
  notes?: Partial<Record<PermissionColumn, string>>;
}

const BASE_OWN: Permission[] = ['guide.view', 'device.view', 'print.network'];
const FRONT_OP: Permission[] = [
  ...BASE_OWN,
  'ledger.readToday',
  'member.read',
  'member.write',
  'recharge.create',
  'consume.create',
  'consume.customAmount',
  'member.refund',
  'member.card',
  'countcard.sell',
  'platform.redeem',
  'benefit.use',
  'frontdesk.read',
  'frontdesk.operate',
  'frontdesk.lockers',
  'frontdesk.checkout',
  'dining.order',
  'dining.orderRestaurant',
  'dining.orderWater',
  'dining.orderFruit',
  'dining.voidRestaurant',
  'dining.voidWater',
  'dining.voidFruit',
  'dining.kitchen',
  'emenu.view',
  'room.operate',
  'room.housekeep',
  'booking.manage',
  // 店主 2026-12-30（迁移 1188）：前厅部技师板块仅保留并向员工开放「技师预约」，移除钟房、上钟播报、候钟大屏
  'booking.technician',
];
/**
 * 浴区（男宾、女宾）与娱乐部员工：在店客人的手牌挂账、点单。
 * 店主 2026-12-16：男宾部、女宾部看发卡台（挂账、点单）、泡池，不看房态——「客房打扫、维修」只给娱乐部（休闲娱乐的房间），
 * 男宾、女宾另有「泡池」（BATH_AREA）
 */
const AREA_OP: Permission[] = [
  ...BASE_OWN,
  'frontdesk.read',
  'frontdesk.operate',
  'dining.order',
  'dining.orderRestaurant',
  'dining.orderWater',
  'dining.orderFruit',
  'dining.voidRestaurant',
  'dining.voidWater',
  'dining.voidFruit',
  'emenu.view',
];
/**
 * 娱乐部：和男宾部、女宾部一样挂账、点单，但在餐厅只能点、只能退酒水，餐品不能点不能退（店主 2026-12-31，issue #1230，迁移 1198）。
 * 单独算一份，不改 AREA_OP（男宾部、女宾部照旧点整个餐厅）
 */
const ENT_FULL_RESTAURANT: readonly Permission[] = ['dining.orderRestaurant', 'dining.voidRestaurant'];
const ENT_OP: Permission[] = [...AREA_OP.filter((p) => !ENT_FULL_RESTAURANT.includes(p)), 'dining.orderRestaurantDrinks', 'dining.voidRestaurantDrinks'];
/** 男宾部、女宾部（店主 2026-12-16）：泡池派钟、下钟，不带钟房的其他页面 */
const BATH_AREA: Permission[] = [...AREA_OP, 'technician.pool'];
/** 各部门负责人共有：本部门台账（当日流水）、审批中心、作废本部门员工登记错的明细、本部门员工账号 */
// OA-05：各部门负责人看本部门员工的排班与考勤（hr.attendanceDept，算「本部门台账 / 报表」）
const LEAD_COMMON: Permission[] = ['ledger.readToday', 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach'];
const DEPT_STOCK: Permission[] = ['deptStock.operate', 'request.create'];

/** 每个岗位的默认权限（总裁、技术支持部不在这里用：全部权限；自建部门的见 CUSTOM_DEFAULTS）；每日用品板块在下面 POSITION_DEFAULTS 里统一加 */
const BASE_DEFAULTS: Record<Exclude<BuiltinPositionKey, 'president'>, readonly Permission[]> = {
  // 总经办成员：高级管理员、跨部门；除「账号与权限配置」「基础数据 / 价格配置」以外各列都开（见 gmoDefaults）
  gmo: [],
  // OA 办公（docs/OA.md 第 2 节）：人力行政部负责人管组织架构与员工档案（hr.org 算「账号与权限配置」，部门员工那一列不开）
  'hr.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    'patrol.read',
    'canteen.manage',
    'canteen.mailbox',
    'audit.read',
    'request.create',
    'hr.org',
    // 跨部门批量开通员工账号（店主 2026-12-25）：默认只给人力行政部负责人，可批量导入其他部门「员工」账号与档案（不含部门负责人、总经办、总裁与技术支持部）
    'hr.importCrossDept',
    // 8.2.44（店主「人事要给员工账号管理和岗位权限」）：负责人管全部员工账号与岗位权限（开、改总裁与技术支持部的账号不行）
    'staff.manage',
    'positions.manage',
    'hr.attendance',
    'oa.templates',
    'oa.templateCreate',
    'oa.all',
    'payroll.manage',
    'training.manage',
    'academy.manage',
    'oa.announce',
    'techMobile.deviceApprove',
  ],
  // OA-04：人力行政部员工做考勤设置、排班（hr.attendance 算「业务录入」：只有总裁能有「基础数据 / 价格配置」那一列）
  'hr.staff': [...BASE_OWN, 'request.create', 'hr.attendance', 'canteen.mailbox', 'oa.templateCreate'],
  'front.lead': [
    ...FRONT_OP,
    ...LEAD_COMMON,
    'ledger.readHistory',
    'ledger.export',
    'location.view',
    'member.retention',
    'consume.reverse',
    'settlement.close',
    'frontdesk.correct',
    'frontdesk.checkoutVoid',
    'frontdesk.backfill',
    'frontdesk.refund',
    // 8.3.38：团队预订（管家套餐、预订的录入、导入、取消；GR01 待确认）
    'group.manage',
    'frontdesk.onAccount',
    // 8.2.3：补单、客诉台账（技师预约 2026-12-30 起已移入 FRONT_OP 对前厅全员开放；docs/V8223_FRONTDESK.md、docs/POSITIONS_V8118.md 第 8 节）
    'frontdesk.supplement',
    'frontdesk.complaints',
    'countcard.refund',
    'platform.void',
    'auth.memberPhone',
    'auth.vipOverride',
    'auth.discount',
    'auth.checkinRisk',
    'auth.companyCharge',
    'dining.returnTable',
    'gift.authorize',
    'device.test',
    'coupon.issue',
    'coupon.void',
    'member.phone',
    'member.status',
    'gift.issue',
    'mp.unbind',
    'frontdesk.blacklist',
    'dining.ledger',
  ],
  'front.staff': FRONT_OP,
  'male.lead': [...BATH_AREA, ...LEAD_COMMON, 'frontdesk.correct', 'auth.vipOverride'],
  'male.staff': BATH_AREA,
  'female.lead': [...BATH_AREA, ...LEAD_COMMON, 'frontdesk.correct', 'auth.vipOverride'],
  'female.staff': BATH_AREA,
  'ent.lead': [
    ...ENT_OP,
    ...LEAD_COMMON,
    // 店主 2026-12-30：水吧、果吧归娱乐部运营，放开吧台出品与今日沽清（dining.kitchen，迁移 1187）
    'dining.kitchen',
    'room.housekeep',
    'technician.dispatch',
    'technician.announce',
    'technician.board',
    'frontdesk.correct',
    'technician.voidLate',
    'technician.phone',
    'costcard.ent',
    // 店主 2026-12-18（RF135「只给娱乐部」，docs/CRM_ROOM_FLOW.md 第 71 节）：娱乐部自己开轰趴房、棋牌房这些开单即占用的房（迁移 1024）
    'room.operate',
  ],
  'ent.staff': [...ENT_OP, 'dining.kitchen', 'room.housekeep', 'room.operate', 'technician.dispatch', 'technician.announce', 'technician.board', 'costcard.ent'],
  'dining.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    ...DEPT_STOCK,
    'frontdesk.read',
    'frontdesk.operate',
    'dining.order',
    'dining.ledger',
    'dining.orderRestaurant',
    'dining.orderWater',
    'dining.orderFruit',
    'dining.voidRestaurant',
    'dining.voidWater',
    'dining.voidFruit',
    'dining.kitchen',
    'emenu.view',
    'frontdesk.correct',
    'dining.returnTable',
    // 店主 2026-12-16：库管以下只看本部门的小仓——「查看库存」「看成本」（总仓与各部门的结存、金额）收回
    'costcard.dining',
  ],
  'dining.staff': [
    ...BASE_OWN,
    'frontdesk.read',
    // 平板点单确认要「餐饮点单」+「前台挂账」（emenu/pins.ts），菜挂在手牌上（Codex 审查 4e118c1）
    'frontdesk.operate',
    'dining.order',
    'dining.orderRestaurant',
    'dining.orderWater',
    'dining.orderFruit',
    'dining.voidRestaurant',
    'dining.voidWater',
    'dining.voidFruit',
    'dining.kitchen',
    'emenu.view',
    'costcard.dining',
  ],
  'kangmei.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    'member.read',
    // 店主 2026-12-19：康美部（含负责人与员工）不再拥有前台查看、挂账与前台纠错权限；放开餐厅点单/退菜（默认仅足浴房、客房、轰趴房可点）
    'dining.order',
    'dining.ledger',
    'dining.orderRestaurant',
    'dining.orderWater',
    'dining.orderFruit',
    'dining.voidRestaurant',
    'dining.voidWater',
    'dining.voidFruit',
    'benefit.use',
    'coupon.issue',
    'costcard.kangmei',
    // 店主 2026-12-15：康美部用「项目安排」一次出单、看平面图（迁移 979）；房内操作与退项目/补单/切换过夜用 room.session（迁移 1019、1033）
    'room.arrange',
    'room.map',
    // 店主 2026-12-16：康美部在康美养生退房、换房（迁移 762）；免房费由前厅在收银台办
    'room.dispatch',
    'room.session',
    // 店主 2026-12-19：康美部员工出单统计与导出（仅部门负责人及以上，迁移 1026）
    'kangmeiSales.read',
  ],
  'kangmei.staff': [
    ...BASE_OWN,
    'member.read',
    'dining.order',
    'dining.orderRestaurant',
    'dining.orderWater',
    'dining.orderFruit',
    'dining.voidRestaurant',
    'dining.voidWater',
    'dining.voidFruit',
    'benefit.use',
    'costcard.kangmei',
    'room.arrange',
    'room.map',
    'room.dispatch',
    'room.session',
  ],
  // 店主 2026-12-16：「查看库存」「看成本」「核库」（都看得到总仓）收回，只看本部门的小仓；核库照 12-12（ES39）由采购做
  // 店主 2026-12-20：改菜单、导入一周菜单与调整开饭时间（canteen.menu）仅给出品部负责人，普通员工收回
  'kitchen.lead': [...BASE_OWN, ...LEAD_COMMON, ...DEPT_STOCK, 'dining.kitchen', 'canteen.menu', 'canteen.checkin', 'costcard.dining'],
  'kitchen.staff': [...BASE_OWN, 'dining.kitchen', 'deptStock.operate', 'canteen.checkin', 'costcard.dining'],
  'wellness.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    'member.read',
    'frontdesk.read',
    'frontdesk.operate',
    'technician.dispatch',
    'technician.announce',
    'technician.board',
    'benefit.use',
    'report.technicians',
    'frontdesk.correct',
    'technician.voidLate',
    'technician.phone',
    'coupon.issue',
    'technician.performance',
    // 技师预约（店主 2026-12-14《技师预约功能需求》TB2）：入口挪到技师组，由保健部钟房录入；店主定只给负责人，员工要用在后台「岗位权限」里加
    'booking.technician',
    // 技师手机端（docs/TECH_MOBILE.md）：门店技师挂在保健部，负责人可配置应用、关联账号并审批换机
    'techMobile.use',
    'techMobile.commission',
    'techMobile.manage',
    'techMobile.deviceApprove',
  ],
  'wellness.staff': [
    ...BASE_OWN,
    'member.read',
    'frontdesk.read',
    'frontdesk.operate',
    'technician.dispatch',
    'technician.announce',
    'technician.board',
    'benefit.use',
    'techMobile.use',
    'techMobile.commission',
  ],
  // 店主 2026-12-16：「查看库存」收回，只看本部门的小仓
  'eng.lead': [...BASE_OWN, ...LEAD_COMMON, ...DEPT_STOCK, 'room.housekeep', 'device.test', 'asset.read', 'asset.manage', 'linen.read', 'location.view'],
  'eng.staff': [...BASE_OWN, 'room.housekeep', 'device.test', 'deptStock.operate'],
  'finance.lead': [
    ...BASE_OWN,
    // 财务部负责人：账号与权限配置 ✘（表 3），所以不带 staff.dept
    'ledger.readToday',
    'approval.act',
    // OA-05：本部门员工的排班与考勤（与各部门负责人一样）
    'hr.attendanceDept',
    // 汤崎学堂：本部门员工的实操签核（与各部门负责人一样）
    'academy.coach',
    'ledger.readHistory',
    'ledger.export',
    'expense.read',
    'expense.export',
    'payable.read',
    'inventory.read',
    'inventory.export',
    'linen.read',
    'asset.read',
    'contract.read',
    'ar.read',
    'report.members',
    'erp.revenue',
    'report.executive',
    'report.commission',
    'report.technicians',
    'inventory.cost',
    'deptCost.read',
    'deptStock.audit',
    'expense.manage',
    'petty.manage',
    'payable.manage',
    'memberRefund.review',
    'invoice.manage',
    'invoice.issue',
    'ar.manage',
    'payment.request',
    'expense.approve',
    'finance.void',
    'platform.settle',
    'settlement.close',
    'member.read',
    'coupon.void',
    'member.status',
  ],
  'finance.staff': [
    ...BASE_OWN,
    'ledger.readToday',
    'ledger.readHistory',
    'expense.read',
    'payable.read',
    'ar.read',
    'expense.manage',
    'petty.manage',
    'payable.manage',
    'memberRefund.review',
    'invoice.manage',
    'invoice.issue',
    'ar.manage',
  ],
  // 库管（店主 2026-12-16「库管这个角色仍然属于财务部……只需要上面我说的这些权限，额外普通财务员工的权限不必配有」）：
  // 总仓的库存（看、收货、领料、退回、盘点录入）、发起退供应商、需求单核库、布草、资产、所有部门的小仓（查看、盘点、登记耗用）；
  // 看、核对入库价格（店主 2026-12-25「库管要管入库价格呀」，改掉 2026-12-13 不看价格里收货这一半），看不到成本与应付；不冲销、不导出、不采购、不付款，没有财务部员工的账务
  'finance.keeper': [
    ...BASE_OWN,
    'inventory.read',
    'inventory.operate',
    'inventory.receiptPrice',
    'supplierReturn.create',
    'request.stock',
    'linen.read',
    'linen.manage',
    'asset.read',
    'asset.manage',
    'deptStock.audit',
  ],
  // 库管分出去以后外联部只做采购（店主 2026-12-16，docs/POSITIONS_V8118.md 第 6 节，迁移 699）：
  // 总仓的收货、领料、盘点录入，发起退供应商，布草，资产，所有部门的小仓，冲销库存单据都归库管；
  // 「查看库存与物资单据」留着（ERP 的采购页要它）；「需求单核库」照店主 2026-12-12 ES39「核库是采购做的」留着，库管也有
  'outreach.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    'inventory.read',
    'inventory.export',
    'payable.read',
    'contract.read',
    'expense.read',
    // 「看成本」2026-12-25 收回（DA24）：采购价由「编制与提交采购单」看得到
    'purchase.manage',
    'supplierReturn.answer',
    'request.stock',
    'petty.use',
    'contract.manage',
    'payment.request',
    'inventory.approve',
    'request.review',
    'costcard.price',
  ],
  'outreach.staff': [...BASE_OWN, 'inventory.read', 'purchase.manage', 'supplierReturn.answer', 'request.stock', 'petty.use', 'payment.request', 'costcard.price'],
  'vip.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    'customer.read',
    'customer.operate',
    'concierge.read',
    'concierge.operate',
    'member.read',
    'member.write',
    'recharge.create',
    'member.card',
    'countcard.sell',
    'benefit.use',
    'report.members',
    'gift.read',
    'concierge.export',
    'member.retention',
    'customer.manage',
    'concierge.manage',
    'gift.authorize',
    'coupon.issue',
    'coupon.void',
    'gift.issue',
    'member.phone',
    // 差评公示管理（迁移 968，WCP 应用工作台权限收敛：默认店主、店总、总经办、大客户部负责人与员工）
    'csReview.manage',
  ],
  'vip.staff': [...BASE_OWN, 'customer.read', 'customer.operate', 'concierge.read', 'concierge.operate', 'member.read', 'member.write', 'benefit.use', 'coupon.issue', 'gift.issue', 'csReview.manage'],
  // 保安部（8.2.41，店主 2026-11-30「安保部目前的权限就是巡场功能」）：巡场在汤崎 WCP 里扫码，按岗位就能巡（patrol/core.ts 的 patrolAccess），
  // 后台什么都不开；负责人另外看得到巡场记录
  'security.lead': ['patrol.read'],
  'security.staff': [],
  // 技术支持部（8.2.41，店主 2026-11-30「员工在平台的权限等同于超级管理员」）：全部权限，按 ALL_PERMISSION_POSITIONS 算，这里不用
  'tech.lead': [],
  'tech.staff': [],
  // 客服部（KF1；迁移 968 起差评公示管理权限默认收敛至大客户部与总经办，客服部如需管理可在后台岗位权限中按需开启）
  'cs.lead': [...BASE_OWN, 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach'],
  'cs.staff': [...BASE_OWN],
};

/**
 * 成本卡「每日用品」板块给各个部门（店主 2026-12-10，CC17，迁移 885）：表 3 里除外联部以外的 12 个部门的负责人与员工都有。
 * 外联部照店主 2026-12-09「外联部能看到的板块就是 demo 里面的供应链你可以看到的板块」只有填单换价；保安部只管巡场、
 * 技术支持部本来就是全部权限、总经办按 gmoDefaults、客服部（2026-12-09 新建，KF7 只做差评评查）不在表 3 里，都不在这里加；
 * 这几个与自建部门要给，在后台「岗位权限」里按岗位加
 */
export const COSTCARD_DAILY_DEPARTMENTS: readonly LinedDepartment[] = TABLE3_DEPARTMENTS.filter((d) => d !== 'outreach');
/**
 * 本部门小仓（店主 2026-12-16「每个部门都可以看到自己部门的本部门小仓，但不能看到其他的，库管及以上可以看到所有部门的，包括总仓」，
 * docs/POSITIONS_V8118.md 第 6 节，迁移 699）：表 3 的 13 个部门的负责人与员工都有「本部门小仓」（只看、只登记员工账号里设的那个领料小仓）。
 * 保安部（只管巡场）、客服部（只做差评评查）照成本卡每日用品的先例不加，技术支持部本来全有、总经办按 gmoDefaults；自建部门在 CUSTOM_DEFAULTS
 */
export const DEPT_STOCK_DEPARTMENTS: readonly LinedDepartment[] = TABLE3_DEPARTMENTS;
// 只算部门的负责人与员工：另设的岗位（库管）照店主点名的那几项，不跟着部门多拿
const inDepartments = (key: string, ds: readonly LinedDepartment[]) => ds.some((d) => key === `${d}.lead` || key === `${d}.staff`);
export const POSITION_DEFAULTS: Record<Exclude<BuiltinPositionKey, 'president'>, readonly Permission[]> = Object.fromEntries(
  Object.entries(BASE_DEFAULTS).map(([key, perms]) => [
    key,
    [
      ...new Set<Permission>([
        ...perms,
        ...(inDepartments(key, COSTCARD_DAILY_DEPARTMENTS) ? (['costcard.daily'] as const) : []),
        ...(inDepartments(key, DEPT_STOCK_DEPARTMENTS) ? (['deptStock.operate'] as const) : []),
        // 提申购（店主 2026-12-25 DA18，迁移 1119）：有小仓的部门负责人与员工都有，只能给自己部门提；库管、保安部、客服部不加
        ...(inDepartments(key, DEPT_STOCK_DEPARTMENTS) ? (['request.create'] as const) : []),
      ]),
    ],
  ]),
) as unknown as Record<Exclude<BuiltinPositionKey, 'president'>, readonly Permission[]>;

/**
 * 自建部门两个岗位的默认（新建部门时写进库里的建议权限，之后在「岗位权限 → 分部门岗位职权配置」按岗位改）：
 * 员工只有人人都有的几项与本部门小仓（店主 2026-12-16，迁移 699）；负责人另有审批、本部门员工的账号、排班考勤与带教签核（不含当日流水）
 */
export const CUSTOM_DEFAULTS: Record<'lead' | 'staff', readonly Permission[]> = {
  lead: [...BASE_OWN, 'deptStock.operate', 'request.create', 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach'],
  staff: [...BASE_OWN, 'deptStock.operate', 'request.create'],
};

const LEAD_NOTES: Partial<Record<LinedDepartment, Partial<Record<PermissionColumn, string>>>> = {
  hr: { cross: '人事行政范围', account: '本部门员工' },
  front: { cross: '接待 / 收银范围', account: '本部门员工' },
  dining: { account: '本部门员工' },
  kangmei: { member: '项目权益', account: '本部门员工' },
  kitchen: { account: '本部门员工' },
  wellness: { member: '保健项目权益', account: '本部门员工' },
  eng: { cross: '维修 / 资产范围', account: '本部门员工' },
  finance: { cross: '全店财务数据', approve: '财务审核' },
  outreach: { approve: '采购审核', account: '本部门员工' },
  vip: { cross: '大客户 / 会员范围', member: '大客户权益', account: '本部门员工' },
};
const STAFF_NOTES: Partial<Record<LinedDepartment, Partial<Record<PermissionColumn, string>>>> = {
  front: { entry: '发卡台 / 收银操作' },
  dining: { entry: '点单 / 出品' },
  kangmei: { entry: '项目服务登记' },
  kitchen: { entry: '出品录入' },
  wellness: { entry: '服务登记' },
  eng: { entry: '维修工单' },
  finance: { dept: '本岗账务', entry: '账务录入' },
  outreach: { entry: '采购' },
  vip: { entry: '客户对接 / 登记', member: '权益登记' },
};

/** 表 3 每一行的 ✔ 列 */
const LEAD_COLUMNS: Record<LinedDepartment, PermissionColumn[]> = {
  hr: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  front: ['own', 'dept', 'cross', 'entry', 'approve', 'member', 'account'],
  male: ['own', 'dept', 'entry', 'approve', 'account'],
  female: ['own', 'dept', 'entry', 'approve', 'account'],
  ent: ['own', 'dept', 'entry', 'approve', 'account'],
  // 餐饮部、出品部负责人的「跨部门数据」（表 3 写的是库存范围）店主 2026-12-16 收回：只看本部门的小仓
  dining: ['own', 'dept', 'entry', 'approve', 'account'],
  kangmei: ['own', 'dept', 'entry', 'approve', 'member', 'account'],
  kitchen: ['own', 'dept', 'entry', 'approve', 'account'],
  wellness: ['own', 'dept', 'entry', 'approve', 'member', 'account'],
  eng: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  finance: ['own', 'dept', 'cross', 'entry', 'approve', 'member'],
  // 外联部负责人的「跨部门数据」只有「看成本」一项，店主 2026-12-25 收回（DA24）：采购价照旧看得到
  outreach: ['own', 'dept', 'entry', 'approve', 'account'],
  vip: ['own', 'dept', 'cross', 'entry', 'approve', 'member', 'account'],
  // 保安部负责人：只看巡场记录（算「本部门台账」）
  security: ['dept'],
  tech: PERMISSION_COLUMNS.map((c) => c.key),
  // 客服部负责人：审批、本部门员工账号、排班考勤与带教签核（不含当日流水）
  cs: ['own', 'dept', 'approve', 'account'],
};
const STAFF_COLUMNS: Partial<Record<LinedDepartment, PermissionColumn[]>> = {
  finance: ['own', 'dept', 'entry'],
  vip: ['own', 'entry', 'member'],
  // 保安部员工：后台不开，巡场在 WCP 里按岗位
  security: [],
  tech: PERMISSION_COLUMNS.map((c) => c.key),
};

/** 旧岗位（只给按旧岗位判断的几处用）与职责 */
const LEGACY: Record<LinedDepartment, { lead: [Role, Duty[]]; staff: [Role, Duty[]] }> = {
  hr: { lead: ['duty_manager', []], staff: ['backoffice', []] },
  front: { lead: ['duty_manager', []], staff: ['clerk', []] },
  male: { lead: ['duty_manager', []], staff: ['clerk', []] },
  female: { lead: ['duty_manager', []], staff: ['clerk', []] },
  ent: { lead: ['duty_manager', []], staff: ['clerk', []] },
  dining: { lead: ['duty_manager', []], staff: ['clerk', []] },
  kangmei: { lead: ['duty_manager', ['kangmei']], staff: ['clerk', ['kangmei']] },
  kitchen: { lead: ['backoffice', []], staff: ['backoffice', []] },
  wellness: { lead: ['duty_manager', []], staff: ['clerk', []] },
  eng: { lead: ['backoffice', []], staff: ['backoffice', []] },
  // 审批的「财务」组按对账付款、成本核算职责认人：只给负责人（员工不可审核）
  finance: { lead: ['backoffice', ['payable', 'cost']], staff: ['backoffice', []] },
  // 外联部员工原来同时做采购、库存、入库（表 4 后台配置说明第 4 条，GW5）；店主 2026-12-16 库存、入库归财务部的库管，外联部只做采购
  outreach: { lead: ['backoffice', ['approve']], staff: ['backoffice', ['purchase']] },
  vip: { lead: ['account_manager', ['concierge_manager']], staff: ['account_manager', ['concierge']] },
  // 保安部、技术支持部（8.2.41）：旧岗位只给按旧岗位判断的几处用，取后勤人员，不进前台的通知、店总 / 店主的审批组；
  // 技术支持部的权限按 ALL_PERMISSION_POSITIONS 全开，不靠旧岗位
  security: { lead: ['backoffice', []], staff: ['backoffice', []] },
  tech: { lead: ['backoffice', []], staff: ['backoffice', []] }, // 客服部（KF1）：旧岗位取后勤人员（不进前台的通知、店总 / 店主的审批组），权限按岗位模板
  cs: { lead: ['backoffice', []], staff: ['backoffice', []] },
};

const deptName = (k: OrgDepartment) => ORG_DEPARTMENTS.find((d) => d.key === k)!.name;

/** 另设的岗位（EXTRA_POSITIONS）：库管是管理员一级，旧岗位按后勤人员、职责物资经办（收货验收名单认它是仓库那一头） */
const EXTRA_DEFS: Record<ExtraPositionKey, PositionDef> = {
  'finance.keeper': {
    key: 'finance.keeper',
    department: 'finance',
    title: '库管',
    level: 'admin',
    legacyRole: 'backoffice',
    duties: ['stock'],
    columns: ['own', 'dept', 'cross', 'entry'],
    notes: { dept: '资产卡片、布草', cross: '总仓与各部门小仓', entry: '收货 / 领料 / 盘点 / 退供应商 / 资产' },
  },
};

export const POSITIONS: readonly PositionDef[] = [
  {
    key: 'president',
    department: 'company',
    title: '总裁',
    level: 'super',
    legacyRole: 'owner',
    duties: [],
    columns: PERMISSION_COLUMNS.map((c) => c.key),
  },
  {
    key: 'gmo',
    department: 'gmo',
    title: '总经办成员',
    level: 'senior',
    legacyRole: 'store_manager',
    duties: [],
    columns: ['own', 'dept', 'cross', 'entry', 'approve', 'member'],
    notes: { cross: '跨部门' },
  },
  ...LINED_DEPARTMENTS.flatMap((d): PositionDef[] => [
    {
      key: `${d}.lead`,
      department: d,
      title: `${deptName(d)}负责人`,
      level: d === 'tech' ? 'super' : 'senior',
      legacyRole: LEGACY[d].lead[0],
      duties: LEGACY[d].lead[1],
      columns: LEAD_COLUMNS[d],
      notes: LEAD_NOTES[d],
    },
    {
      key: `${d}.staff`,
      department: d,
      title: `${deptName(d)}员工`,
      level: d === 'tech' ? 'super' : 'admin',
      legacyRole: LEGACY[d].staff[0],
      duties: LEGACY[d].staff[1],
      columns: STAFF_COLUMNS[d] ?? ['own', 'entry'],
      notes: STAFF_NOTES[d],
    },
    ...(EXTRA_POSITIONS[d] ?? []).map((key): PositionDef => EXTRA_DEFS[key]),
  ]),
];

/** 写在代码里的岗位（自建部门的岗位不在这里：在库里 position_catalog，键按 isCustomPosition 认） */
export const POSITION_KEYS = POSITIONS.map((p) => p.key) as BuiltinPositionKey[];
const BY_KEY = new Map<string, PositionDef>(POSITIONS.map((p) => [p.key, p]));

/**
 * 自建部门的名字（只用来显示岗位名、部门名）：服务端启动时与组织架构改动以后从库里读（server/lib/org-names.ts），
 * 页面从登录信息、组织架构与员工账号的部门列表里读。没读到的显示「自建部门」
 */
const customNames = new Map<string, string>();
export function setCustomDepartmentNames(list: readonly { key: string; name: string }[]): void {
  customNames.clear();
  for (const d of list) if (isCustomDepartment(d.key)) customNames.set(d.key, d.name);
}
/** 部门名：内置的按代码里的名字，自建的按 setCustomDepartmentNames 记下的 */
export function departmentName(key: string | null | undefined): string {
  if (!key) return '';
  return ORG_DEPARTMENTS.find((d) => d.key === key)?.name ?? customNames.get(key) ?? (isCustomDepartment(key) ? '自建部门' : key);
}

/** 自建部门岗位的名字：部门名 + 负责人 / 员工；库里的岗位名最多 40 个字，部门名太长时截短 */
export function customPositionTitle(deptName: string, level: 'lead' | 'staff'): string {
  const suffix = level === 'lead' ? '负责人' : '员工';
  return `${[...deptName].slice(0, 40 - suffix.length).join('')}${suffix}`;
}

function customDef(key: CustomPositionKey): PositionDef {
  const [dept, level] = key.split('.') as [CustomDepartment, 'lead' | 'staff'];
  const title = customPositionTitle(departmentName(dept), level);
  return level === 'lead'
    ? { key, department: dept, title, level: 'senior', legacyRole: 'backoffice', duties: [], columns: ['own', 'dept', 'entry', 'approve', 'account'] }
    : { key, department: dept, title, level: 'admin', legacyRole: 'backoffice', duties: [], columns: ['own', 'entry'] };
}

export function isPositionKey(value: unknown): value is PositionKey {
  return typeof value === 'string' && (BY_KEY.has(value) || isCustomPosition(value));
}
export function positionOf(key: PositionKey): PositionDef {
  return BY_KEY.get(key) ?? customDef(key as CustomPositionKey);
}
export function positionLabel(key: PositionKey | null | undefined): string {
  if (!key) return '';
  const p = BY_KEY.get(key);
  return p ? p.title : isCustomPosition(key) ? customDef(key).title : key;
}
/** 这个部门的岗位：负责人、员工，另设的（财务部的库管）排在后面；公司是总裁、总经办是总经办成员，只有一个 */
export function positionsOfDepartment(dept: PositionDepartment): PositionKey[] {
  if (dept === 'company') return ['president'];
  if (dept === 'gmo') return ['gmo'];
  return [`${dept}.lead`, `${dept}.staff`, ...(EXTRA_POSITIONS[dept as LinedDepartment] ?? [])] as PositionKey[];
}

/**
 * 总经办按列取默认权限时，排除专用账号权限、需单独授予的董事会看板和小程序客服权限，以及只给财务与店主的退储值审批（CZT7）；
 * 「仅酒水」两项也不带：总经办本来就能点、能退整个餐厅
 */
const GMO_EXCLUDE: readonly Permission[] = [
  'mp.support',
  'member.lookup',
  'studio.edit',
  'location.report',
  'technician.roomTerminal',
  'board.read',
  'board.submit',
  'board.review',
  'memberRefund.review',
  'memberRefund.approve',
  'dining.orderRestaurantDrinks',
  'dining.voidRestaurantDrinks',
];
function gmoDefaults(all: readonly Permission[]): Permission[] {
  const cols = positionOf('gmo').columns;
  return all.filter((p) => cols.includes(PERMISSION_COLUMN[p]) && !GMO_EXCLUDE.includes(p));
}

/**
 * 表 3 以外、店主另定的岗位默认权限：表 3 里「基础数据 / 价格配置」那一列没有岗位默认有，下面这几项是店主点名给的例外
 * （tests/positions.test.ts 只放过这里列的）。
 *   · 导入菜品表（dish.import）：店主 2026-12-13 LS2「出品部负责人及以上岗位有权限更改」（总裁本来全有）；
 *   · 维护 SKU 与供应商（inventory.master）给外联部，维护物品分类（inventory.category）给财务部负责人：店主 2026-12-25 DA3
 *     「财务维护分类表，采购建 SKU，库管只补条码和库位」（迁移 1099）；部门档案仍只有总裁、技术支持部；
 *   · 维护技师名册（technician.manage）：店主 2026-12-22 技师板块 0→1 断点 1 方案 A，默认纳入保健部负责人与总经办（迁移 1072）。
 */
export const OWNER_GRANTS: Partial<Record<BuiltinPositionKey, readonly Permission[]>> = {
  'kitchen.lead': ['dish.import'],
  'wellness.lead': ['technician.manage'],
  'finance.lead': ['inventory.category'],
  'outreach.lead': ['inventory.master'],
  'outreach.staff': ['inventory.master'],
  // 店主 2026-12-30：水吧、果吧商品管理（新增定价、编辑、上下架、做法、改价）下放给娱乐部负责人与员工（服务端按出品口隔离，不含餐厅，迁移 1187）
  'ent.lead': ['dish.water', 'dish.fruit', 'dish.price'],
  'ent.staff': ['dish.water', 'dish.fruit', 'dish.price'],
  gmo: ['dish.import', 'technician.manage'],
};

/** 岗位的默认权限（总裁、技术支持部返回全部；自建部门按 CUSTOM_DEFAULTS） */
export function positionDefaults(key: PositionKey, all: readonly Permission[]): Permission[] {
  if (hasAllPermissions(key)) return [...all];
  if (isCustomPosition(key)) {
    const set = new Set(CUSTOM_DEFAULTS[key.endsWith('.lead') ? 'lead' : 'staff']);
    return all.filter((p) => set.has(p));
  }
  const builtin = key as Exclude<BuiltinPositionKey, 'president'>;
  const set = new Set([...(builtin === 'gmo' ? gmoDefaults(all) : POSITION_DEFAULTS[builtin]), ...(OWNER_GRANTS[builtin] ?? [])]);
  return all.filter((p) => set.has(p));
}

/** 岗位权限的后台调整（settings.position_permissions）与个人微调（staff.permission_adjust）：相对默认的增减 */
export interface PermissionAdjust {
  add: Permission[];
  remove: Permission[];
}
export type PositionOverrides = Partial<Record<Exclude<PositionKey, 'president'>, PermissionAdjust>>;

export function applyAdjust(base: Iterable<Permission>, adjust: PermissionAdjust | null | undefined, locked: readonly Permission[]): Set<Permission> {
  const out = new Set(base);
  if (adjust) {
    for (const p of adjust.remove) out.delete(p);
    for (const p of adjust.add) if (!locked.includes(p)) out.add(p);
  }
  return out;
}

/**
 * 老账号第一次登录自己选新岗位（GW7；店主 2026-11-20 定方案 B）时能选的范围：按原来的岗位与职责限定部门，选完立即生效。
 * 不按部门限定的话，前台店员能给自己选「财务部员工」，马上就有付款、回款登记（Codex 安全审查 02d66df）。
 * - 一线部门（前厅、男宾、女宾、娱乐、餐饮、康美、保健）：前台店员选员工，值班经理选负责人或员工；
 * - 后勤部门（人力行政、出品、工程）与浴区（男宾、女宾）的员工：后勤人员；
 * - 外联部（采购）：采购经办选员工，库存采购负责人选负责人或员工；
 * - 财务部：对账付款、成本核算选员工，物资经办选库管（店主 2026-12-16）；负责人只由总裁在后台定；
 * - 大客户部：客户经理、管家员工选员工，管家经理选负责人或员工；
 * - 店总：总经办与一线、后勤、大客户部的负责人或员工（财务部、外联部要有对应职责）；
 * - 康美部职责选康美部员工，部门申购选一线与后勤部门的员工，法务选人力行政部员工。
 * 总裁只由店主账号承接（迁移时店主账号直接定成总裁，不用选）；选不到自己岗位的找总裁在后台改。
 */
const FRONT_LINE: readonly LinedDepartment[] = ['front', 'male', 'female', 'ent', 'dining', 'kangmei', 'wellness'];
const BACK_OFFICE: readonly LinedDepartment[] = ['hr', 'kitchen', 'eng'];
const staffOf = (ds: readonly LinedDepartment[]): PositionKey[] => ds.map((d) => `${d}.staff` as PositionKey);
const leadOf = (ds: readonly LinedDepartment[]): PositionKey[] => ds.map((d) => `${d}.lead` as PositionKey);

const BY_ROLE: Partial<Record<Role, readonly PositionKey[]>> = {
  clerk: staffOf(FRONT_LINE),
  duty_manager: [...leadOf(FRONT_LINE), ...staffOf(FRONT_LINE)],
  account_manager: ['vip.staff'],
  backoffice: staffOf([...BACK_OFFICE, 'male', 'female']),
  store_manager: ['gmo', ...leadOf([...FRONT_LINE, ...BACK_OFFICE, 'vip']), ...staffOf([...FRONT_LINE, ...BACK_OFFICE, 'vip'])],
};
const BY_DUTY: Partial<Record<Duty, readonly PositionKey[]>> = {
  // 物资经办（老账号）：店主 2026-12-16 起库存、入库归财务部的库管
  stock: ['finance.keeper'],
  purchase: ['outreach.staff'],
  approve: ['outreach.lead', 'outreach.staff'],
  payable: ['finance.staff'],
  cost: ['finance.staff'],
  request: staffOf([...FRONT_LINE, ...BACK_OFFICE]),
  kangmei: ['kangmei.staff'],
  concierge: ['vip.staff'],
  concierge_manager: ['vip.lead', 'vip.staff'],
  legal: ['hr.staff'],
};

export function selfSelectablePositions(role: Role, duties: readonly Duty[]): PositionDef[] {
  if (role === 'owner') return [];
  const allowed = new Set<PositionKey>([...(BY_ROLE[role] ?? []), ...duties.flatMap((d) => BY_DUTY[d] ?? [])]);
  return POSITIONS.filter((p) => allowed.has(p.key));
}
