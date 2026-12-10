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
export type BuiltinPositionKey = 'president' | 'gmo' | `${LinedDepartment}.${'lead' | 'staff'}`;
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
  'member.card': 'entry',
  'countcard.sell': 'entry',
  'platform.redeem': 'entry',
  'benefit.use': 'entry',
  'frontdesk.read': 'entry',
  'frontdesk.operate': 'entry',
  'frontdesk.checkout': 'entry',
  'frontdesk.onAccount': 'entry',
  // 查看库存与物资单据：入库、采购、领料要先看得到库存（ERP 的库存、采购页都要它），算业务录入
  'inventory.read': 'entry',
  'inventory.operate': 'entry',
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
  // 看技师电话（技师 12.02）：门店管理者看，随部门负责人
  'technician.phone': 'dept',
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
  // 退菜按出品口（8.1.17）：能挂账、点单的岗位照旧能退本人经手的菜（大额要当场授权），算业务录入
  'dining.voidRestaurant': 'entry',
  'dining.voidWater': 'entry',
  'dining.voidFruit': 'entry',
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
  'frontdesk.complaints': 'dept',
  // 跨部门数据
  'erp.revenue': 'cross',
  'report.executive': 'cross',
  'report.commission': 'cross',
  'inventory.cost': 'cross',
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
  'approval.rules': 'account',
  // 基础数据 / 价格配置
  'settings.manage': 'base',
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
  'technician.manage': 'base',
  'inventory.master': 'base',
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
  'frontdesk.checkout',
  'technician.dispatch',
  'technician.announce',
  'technician.board',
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
];
/** 浴区（男宾、女宾）与娱乐部员工：在店客人的手牌挂账、点单、房态 */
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
  'room.housekeep',
];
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
    'technician.voidLate',
    'technician.phone',
    'frontdesk.checkoutVoid',
    'frontdesk.backfill',
    'frontdesk.refund',
    // 8.3.38：团队预订（管家套餐、预订的录入、导入、取消；GR01 待确认）
    'group.manage',
    'frontdesk.onAccount',
    // 8.2.3：技师预约、补单、客诉台账（前厅员工没有，docs/V8223_FRONTDESK.md）
    'booking.technician',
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
  'male.lead': [...AREA_OP, ...LEAD_COMMON, 'frontdesk.correct', 'auth.vipOverride'],
  'male.staff': AREA_OP,
  'female.lead': [...AREA_OP, ...LEAD_COMMON, 'frontdesk.correct', 'auth.vipOverride'],
  'female.staff': AREA_OP,
  'ent.lead': [...AREA_OP, ...LEAD_COMMON, 'technician.dispatch', 'technician.announce', 'technician.board', 'frontdesk.correct', 'technician.voidLate', 'technician.phone', 'costcard.ent'],
  'ent.staff': [...AREA_OP, 'technician.dispatch', 'technician.announce', 'technician.board', 'costcard.ent'],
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
    'inventory.read',
    'inventory.cost',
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
    'frontdesk.read',
    'frontdesk.operate',
    'dining.order',
    'dining.ledger',
    'dining.orderWater',
    'dining.orderFruit',
    'dining.voidWater',
    'dining.voidFruit',
    'benefit.use',
    'frontdesk.correct',
    'coupon.issue',
    'costcard.kangmei',
  ],
  'kangmei.staff': [
    ...BASE_OWN,
    'member.read',
    'frontdesk.read',
    'frontdesk.operate',
    'dining.order',
    'dining.orderWater',
    'dining.orderFruit',
    'dining.voidWater',
    'dining.voidFruit',
    'benefit.use',
    'costcard.kangmei',
  ],
  'kitchen.lead': [...BASE_OWN, ...LEAD_COMMON, ...DEPT_STOCK, 'dining.kitchen', 'inventory.read', 'inventory.cost', 'request.stock', 'canteen.menu', 'canteen.checkin', 'costcard.dining'],
  'kitchen.staff': [...BASE_OWN, 'dining.kitchen', 'deptStock.operate', 'canteen.menu', 'canteen.checkin', 'costcard.dining'],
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
  ],
  'wellness.staff': [...BASE_OWN, 'member.read', 'frontdesk.read', 'frontdesk.operate', 'technician.dispatch', 'technician.announce', 'technician.board', 'benefit.use'],
  'eng.lead': [...BASE_OWN, ...LEAD_COMMON, ...DEPT_STOCK, 'room.housekeep', 'device.test', 'asset.read', 'asset.manage', 'linen.read', 'location.view', 'inventory.read'],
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
    'deptStock.audit',
    'expense.manage',
    'petty.manage',
    'payable.manage',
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
    'invoice.manage',
    'invoice.issue',
    'ar.manage',
  ],
  'outreach.lead': [
    ...BASE_OWN,
    ...LEAD_COMMON,
    'inventory.read',
    'inventory.export',
    'payable.read',
    'linen.read',
    'asset.read',
    'contract.read',
    'expense.read',
    'inventory.cost',
    'deptStock.audit',
    'inventory.operate',
    'purchase.manage',
    'supplierReturn.create',
    'supplierReturn.answer',
    'request.stock',
    'linen.manage',
    'petty.use',
    'asset.manage',
    'contract.manage',
    'payment.request',
    'inventory.approve',
    'request.review',
    'inventory.void',
    'costcard.price',
  ],
  'outreach.staff': [
    ...BASE_OWN,
    'inventory.read',
    'inventory.operate',
    'purchase.manage',
    'supplierReturn.create',
    'supplierReturn.answer',
    'request.stock',
    'linen.read',
    'linen.manage',
    'petty.use',
    'payment.request',
    'costcard.price',
  ],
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
  ],
  'vip.staff': [...BASE_OWN, 'customer.read', 'customer.operate', 'concierge.read', 'concierge.operate', 'member.read', 'member.write', 'benefit.use', 'coupon.issue', 'gift.issue'],
  // 保安部（8.2.41，店主 2026-11-30「安保部目前的权限就是巡场功能」）：巡场在汤崎 WCP 里扫码，按岗位就能巡（patrol/core.ts 的 patrolAccess），
  // 后台什么都不开；负责人另外看得到巡场记录
  'security.lead': ['patrol.read'],
  'security.staff': [],
  // 技术支持部（8.2.41，店主 2026-11-30「员工在平台的权限等同于超级管理员」）：全部权限，按 ALL_PERMISSION_POSITIONS 算，这里不用
  'tech.lead': [],
  'tech.staff': [],
  // 客服部（店主 2026-12-09 KF1、KF7）：负责人、员工都做差评评查；负责人另有自建部门负责人那几样（审批、本部门员工的账号、排班考勤、带教签核，不含当日流水）
  'cs.lead': [...BASE_OWN, 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach', 'csReview.manage'],
  'cs.staff': [...BASE_OWN, 'csReview.manage'],
};

/**
 * 成本卡「每日用品」板块给各个部门（店主 2026-12-10，CC17，迁移 885）：表 3 里除外联部以外的 12 个部门的负责人与员工都有。
 * 外联部照店主 2026-12-09「外联部能看到的板块就是 demo 里面的供应链你可以看到的板块」只有填单换价；保安部只管巡场、
 * 技术支持部本来就是全部权限、总经办按 gmoDefaults、客服部（2026-12-09 新建，KF7 只做差评评查）不在表 3 里，都不在这里加；
 * 这几个与自建部门要给，在后台「岗位权限」里按岗位加
 */
export const COSTCARD_DAILY_DEPARTMENTS: readonly LinedDepartment[] = TABLE3_DEPARTMENTS.filter((d) => d !== 'outreach');
export const POSITION_DEFAULTS: Record<Exclude<BuiltinPositionKey, 'president'>, readonly Permission[]> = Object.fromEntries(
  Object.entries(BASE_DEFAULTS).map(([key, perms]) => [key, COSTCARD_DAILY_DEPARTMENTS.some((d) => key.startsWith(`${d}.`)) ? [...perms, 'costcard.daily'] : perms]),
) as Record<Exclude<BuiltinPositionKey, 'president'>, readonly Permission[]>;

/**
 * 自建部门两个岗位的默认（新建部门时写进库里的建议权限，之后在「岗位权限 → 分部门岗位职权配置」按岗位改）：
 * 员工只有人人都有的几项；负责人另有审批、本部门员工的账号、排班考勤与带教签核（不含当日流水）
 */
export const CUSTOM_DEFAULTS: Record<'lead' | 'staff', readonly Permission[]> = {
  lead: [...BASE_OWN, 'approval.act', 'staff.dept', 'hr.attendanceDept', 'academy.coach'],
  staff: BASE_OWN,
};

const LEAD_NOTES: Partial<Record<LinedDepartment, Partial<Record<PermissionColumn, string>>>> = {
  hr: { cross: '人事行政范围', account: '本部门员工' },
  front: { cross: '接待 / 收银范围', account: '本部门员工' },
  dining: { cross: '出品 / 库存范围', account: '本部门员工' },
  kangmei: { member: '项目权益', account: '本部门员工' },
  kitchen: { cross: '库存 / 采购范围', account: '本部门员工' },
  wellness: { member: '保健项目权益', account: '本部门员工' },
  eng: { cross: '维修 / 资产范围', account: '本部门员工' },
  finance: { cross: '全店财务数据', approve: '财务审核' },
  outreach: { cross: '供应商 / 采购 / 库存范围', approve: '采购 / 库存审核', account: '本部门员工' },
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
  outreach: { entry: '采购 / 库存 / 入库操作' },
  vip: { entry: '客户对接 / 登记', member: '权益登记' },
};

/** 表 3 每一行的 ✔ 列 */
const LEAD_COLUMNS: Record<LinedDepartment, PermissionColumn[]> = {
  hr: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  front: ['own', 'dept', 'cross', 'entry', 'approve', 'member', 'account'],
  male: ['own', 'dept', 'entry', 'approve', 'account'],
  female: ['own', 'dept', 'entry', 'approve', 'account'],
  ent: ['own', 'dept', 'entry', 'approve', 'account'],
  dining: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  kangmei: ['own', 'dept', 'entry', 'approve', 'member', 'account'],
  kitchen: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  wellness: ['own', 'dept', 'entry', 'approve', 'member', 'account'],
  eng: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  finance: ['own', 'dept', 'cross', 'entry', 'approve', 'member'],
  outreach: ['own', 'dept', 'cross', 'entry', 'approve', 'account'],
  vip: ['own', 'dept', 'cross', 'entry', 'approve', 'member', 'account'],
  // 保安部负责人：只看巡场记录（算「本部门台账」）
  security: ['dept'],
  tech: PERMISSION_COLUMNS.map((c) => c.key),
  // 客服部负责人：差评评查（业务录入）、审批、本部门员工账号与排班考勤
  cs: ['own', 'dept', 'entry', 'approve', 'account'],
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
  // 外联部员工同时做采购、库存、入库（表 4 后台配置说明第 4 条）：这是店主定的，不受「分岗不兼任」限制（GW5）
  outreach: { lead: ['backoffice', ['approve']], staff: ['backoffice', ['stock', 'purchase']] },
  vip: { lead: ['account_manager', ['concierge_manager']], staff: ['account_manager', ['concierge']] },
  // 保安部、技术支持部（8.2.41）：旧岗位只给按旧岗位判断的几处用，取后勤人员，不进前台的通知、店总 / 店主的审批组；
  // 技术支持部的权限按 ALL_PERMISSION_POSITIONS 全开，不靠旧岗位
  security: { lead: ['backoffice', []], staff: ['backoffice', []] },
  tech: { lead: ['backoffice', []], staff: ['backoffice', []] }, // 客服部（KF1）：旧岗位取后勤人员（不进前台的通知、店总 / 店主的审批组），权限按岗位模板
  cs: { lead: ['backoffice', []], staff: ['backoffice', []] },
};

const deptName = (k: OrgDepartment) => ORG_DEPARTMENTS.find((d) => d.key === k)!.name;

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
    ? { key, department: dept, title, level: 'senior', legacyRole: 'backoffice', duties: [], columns: ['own', 'dept', 'approve', 'account'] }
    : { key, department: dept, title, level: 'admin', legacyRole: 'backoffice', duties: [], columns: ['own'] };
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
/** 这个部门的两个岗位（公司是总裁、总经办是总经办成员，只有一个） */
export function positionsOfDepartment(dept: PositionDepartment): PositionKey[] {
  if (dept === 'company') return ['president'];
  if (dept === 'gmo') return ['gmo'];
  return [`${dept}.lead`, `${dept}.staff`] as PositionKey[];
}

/** 总经办成员的默认：除账号与基础数据外各列的全部权限，去掉只属于专用账号的几项 */
const GMO_EXCLUDE: readonly Permission[] = ['member.lookup', 'studio.edit', 'location.report', 'technician.roomTerminal'];
function gmoDefaults(all: readonly Permission[]): Permission[] {
  const cols = positionOf('gmo').columns;
  return all.filter((p) => cols.includes(PERMISSION_COLUMN[p]) && !GMO_EXCLUDE.includes(p));
}

/** 岗位的默认权限（总裁、技术支持部返回全部；自建部门按 CUSTOM_DEFAULTS） */
export function positionDefaults(key: PositionKey, all: readonly Permission[]): Permission[] {
  if (hasAllPermissions(key)) return [...all];
  if (key === 'gmo') return gmoDefaults(all);
  const set = new Set(isCustomPosition(key) ? CUSTOM_DEFAULTS[key.endsWith('.lead') ? 'lead' : 'staff'] : POSITION_DEFAULTS[key as Exclude<BuiltinPositionKey, 'president'>]);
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
 * - 外联部（库存采购）：物资经办、采购经办选员工，库存采购负责人选负责人或员工；
 * - 财务部：对账付款、成本核算选员工（负责人只由总裁在后台定）；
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
  stock: ['outreach.staff'],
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
