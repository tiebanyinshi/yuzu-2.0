// 岗位与职责权限（默认规则，待店主确认）。
// 所有接口与页面都从这里判断权限。
//
// 岗位决定会员业务权限；库存与采购权限来自可叠加的「职责」，一人可兼任多项。
// 增加库存职责不会带来会员钱包、充值撤销或全店财务查看权限。
// 「值班经理」「店总」为 2026-10-27 店主答复新增的内置岗位（#29）；「客户经理」为 v0.6.0 新增（储值会员的开发与维护），默认权限待确认。
// v0.6.0 起店主可以在管理后台按岗位增减权限（存为相对默认的增减，settings.role_permissions）：
// 店主一栏固定拥有全部权限；LOCKED_PERMISSIONS 只属于店主，不能授给其他岗位；库存职责的权限不在后台调整。
// v0.7.0 新增「维护技师名册」「看技师业绩」，默认值待确认。
// v0.7.3 ERP 独立工作区：库存、采购、货款的权限归入「ERP」一组；新增「ERP：看营业数据（只读）」，
// 默认店主与店总（职责不带：增加库存职责仍不会带来全店财务查看权限）。
// v0.7.17 新增「看实时位置」「上报位置」（第一级实时位置），默认值待确认。
// v0.7.19 新增「看对客导览」（区域导览图与大屏轮播，没有经营数据），默认所有岗位，待确认。
// v0.7.20 新增「开退款单」（离店后部分退款）与券的三项权限（维护券模板与规则、发券给会员、作废券），默认值待确认。
// v0.7.21 新增设备的三项权限（看设备状态、测试打印、维护设备；飞书需求 RQ-001），默认值待确认。
// v0.7.28 新增「打印单据到小票机」（业务单据网口打印与断网打印队列，N7），默认前台岗位，待确认。
// v0.7.23 会员体系 v2 第一期：新增「修改会员规则」「手动调整会员档阶」「看会员体系看板与到期提醒」「他店查询」，
// 以及岗位「他店查询」（另一家店的同事只读查会员档阶，docs/MEMBERSHIP.md 第 8、11 节），默认值待确认。
// v0.7.24 会员体系 v2 第二期：新增「维护会员权益」（导入本店权益清单、修改、发布、暂缓）与「登记权益使用」（docs/BENEFITS.md），默认值待确认。
// 2026-11-03 微信小程序（小程序线）新增「维护小程序内容」「解绑会员的微信」（MP7，docs/MINIPROGRAM.md 第 5 节）；
// 店主 11-03 已定：维护小程序内容只给店主、店总（客户经理不给）。
// v0.7.30 审批中心：新增「审批中心：审批」「审批中心：维护审批规则」（docs/APPROVALS.md，默认值待确认）。
// v0.7.31 合同与法务审查：新职责「法务」（单独一组），新增「查看合同」「维护合同」（docs/CONTRACTS.md C4、C12，待确认）。
// 8.0.4 会员体系整改：新增「营销成本测算」（docs/MEMBERSHIP_V804.md 第 10 节，HY14）：默认店主、店总；
// 与财务隔离——有财务职责（对账付款、成本核算）的账号一律没有，后台岗位权限加了也不生效（店主除外，FINANCE_EXCLUDED）。
// 8.0.10 点餐系统 · 平板电子菜单（docs/EMENU.md，DC1、DC16 待确认）：新岗位「点餐平板」（放在餐桌上的平板登录用，只能打开点餐页），
// 新增「打开平板点餐」「维护电子菜单」。平板上确认下单的服务员照旧要「餐饮点单」+「前台挂账」（凭点单密码认人）。
// 8.1.1 UI 工作台（docs/WORKBENCH_V811.md 第 6 节）：新岗位「设计师」（只进工作台），新增「工作台：编辑」「工作台：发布」；
// 店主 2026-11-15 定设计师可以发布（GZ3）：两项默认给店主与设计师，别的岗位要的在后台「岗位权限」里加。
// 8.1.15《浴族系统需求汇总》块 A（docs/FRONTDESK_RISK_V8115.md，FK1 待确认）：新增「维护黑名单」与「前台风控的当场授权」，默认值班经理及以上。
// 8.1.15《浴族系统需求汇总》块 B（docs/DINING_V8115.md，ZT 待确认）：新增「在餐厅 / 水吧 / 果吧下单」三项（原来有「餐饮点单」的岗位三项都有）、
// 新职责「康美部」（默认有「餐饮点单」与水吧、果吧两项，没有餐厅；不和别的职责分组互斥）。
// 8.1.15 菜品管理（docs/DISHES_V8115.md，CP6、CP7 待确认）：新增「菜品管理：维护餐厅 / 水吧 / 果吧的菜品」三项与「定价与改价」一项，
// 默认店主、店总；厨房主管、水吧主管要维护自己那一处的，在后台「岗位权限」里加。
// 8.1.17 退菜按出品口（docs/FRONTDESK_V8117.md 第 2 节，BW4 待确认）：新增「退菜：餐厅 / 水吧 / 果吧」三项——原来能退菜（有「前台挂账」）的岗位三项都有，
// 康美部默认有水吧、果吧两项（康美部自己退菜）；餐饮的菜按这道菜所在的出品口核对，别的明细照旧要「前台挂账」。
// 8.1.18 组织架构与岗位（docs/POSITIONS_V8118.md，GW1–GW9）：新建账号改成「部门 → 岗位（负责人 / 员工）」，
// 权限按岗位模板（src/shared/positions.ts）算；员工档案里有岗位（position）的按岗位，没有的（还没重新选岗的老账号、
// 点餐平板 / 他店查询 / 设计师这几种专用账号）照旧按下面的旧岗位规则。新增「管理本部门员工账号」（staff.dept）。
// 店主 2026-12-15（docs/CRM_ROOM_FLOW.md 第 55 节）：新增「项目安排」（room.arrange）与「看平面图」（room.map），给没有钟房派钟、客房权限的康美部用。
// 店主 2026-12-16（docs/POSITIONS_V8118.md 第 6 节）：新增「泡池」（technician.pool），给看泡池、不看钟房的男宾部、女宾部用。
// 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 60 节）：新增「房间调度：退房、换房」（room.dispatch），给没有钟房派钟的康美部在康美养生退房、换房。

import { applyAdjust, hasAllPermissions, positionDefaults, type PermissionAdjust, type PositionKey, type PositionOverrides } from './positions';

export const ROLES = ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk', 'backoffice', 'other_store', 'tablet', 'designer', 'room_terminal'] as const;
export type Role = (typeof ROLES)[number];

export const DUTIES = ['stock', 'purchase', 'payable', 'approve', 'cost', 'request', 'legal', 'concierge', 'concierge_manager', 'kangmei'] as const;
export type Duty = (typeof DUTIES)[number];

/**
 * 分岗不兼任（#17 后半句，v0.7.12）：职责分五组，一名员工的职责只能在一组里；财务组内对账付款、成本核算可以同时有。
 * 店主不受限制。后台保存员工时校验；已有跨组的员工不自动改，后台员工页提示（不进自检）。
 */
export const DUTY_GROUPS: { key: 'stock' | 'purchase' | 'department' | 'finance' | 'approve' | 'legal' | 'concierge'; label: string; duties: readonly Duty[] }[] = [
  { key: 'stock', label: '仓库', duties: ['stock'] },
  { key: 'purchase', label: '采购', duties: ['purchase'] },
  { key: 'department', label: '部门', duties: ['request'] },
  { key: 'finance', label: '财务（含成本）', duties: ['payable', 'cost'] },
  { key: 'approve', label: '负责人', duties: ['approve'] },
  // 法务（v0.7.31，C4）：合同审查的法务那一级，不和别的职责兼任
  { key: 'legal', label: '法务', duties: ['legal'] },
  { key: 'concierge', label: '管家部', duties: ['concierge', 'concierge_manager'] },
];

/** 职责跨组时返回涉及的组名（如「仓库、采购」），不跨组返回 null；店主不受限制 */
export function dutyConflict(role: Role, duties: readonly Duty[]): string | null {
  if (role === 'owner') return null;
  const groups = DUTY_GROUPS.filter((g) => g.duties.some((d) => duties.includes(d)));
  return groups.length > 1 ? groups.map((g) => g.label).join('、') : null;
}

export interface PermissionSubject {
  role: Role;
  duties?: readonly Duty[];
  /** 已按后台的岗位权限算好的权限（登录会话、授权人都带）；没有时按默认规则判断 */
  permissions?: readonly Permission[];
}

interface Rule {
  roles: readonly Role[];
  duties?: readonly Duty[];
}

export const PERMISSIONS = {
  'customer.read': { roles: ['owner', 'store_manager', 'account_manager'] },
  'customer.operate': { roles: ['owner', 'store_manager', 'account_manager'] },
  'customer.manage': { roles: ['owner', 'store_manager'] },
  'concierge.read': { roles: ['owner', 'store_manager'], duties: ['concierge', 'concierge_manager'] },
  'concierge.operate': { roles: ['owner', 'store_manager'], duties: ['concierge', 'concierge_manager'] },
  'concierge.manage': { roles: ['owner', 'store_manager'], duties: ['concierge_manager'] },
  'concierge.export': { roles: ['owner', 'store_manager'], duties: ['concierge_manager'] },
  // ── 会员与储值 ──
  'member.read': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  'member.write': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  'recharge.create': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  /** 不按档级比例、手动填写赠金（会员体系 v2 起赠金按充值后所在档的比例自动算） */
  'recharge.customBonus': { roles: ['owner', 'store_manager'] },
  'consume.create': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 不在项目列表里的手动金额 */
  'consume.customAmount': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  'consume.reverse': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 当前营业日的流水与日结汇总 */
  'ledger.readToday': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  /** 历史营业日的流水与日结 */
  'ledger.readHistory': { roles: ['owner', 'store_manager', 'duty_manager'] },
  'ledger.export': { roles: ['owner', 'store_manager', 'duty_manager'] },
  'settlement.close': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 导入旧系统（EBC）的会员余额作为期初，作废导入错误的期初 */
  'wallet.opening': { roles: ['owner'] },
  // ── 会员体系（v0.7.23，docs/MEMBERSHIP.md 第 11 节，默认值待确认）──
  /** 修改会员规则：档名、充值门槛、赠送比例、享 / 尊阶比例、会籍周期与补充期、首充 / 续充最低、到期提醒、VIP 柜对应 */
  'member.rules': { roles: ['owner', 'store_manager'] },
  /** 手动调整会员档阶（写原因，留记录） */
  'member.adjust': { roles: ['owner'] },
  // 会员体系收尾（v0.7.26）：退储值（店员及以上发起，店主或店总当场授权）、停用 / 启用、改手机号、合并
  'member.refund': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  /** 退储值审批（店主 2026-12-24，docs/WALLET_LOTS.md 第 6 节）：财务核对申请、打款、每日核对；店主批准 */
  'memberRefund.review': { roles: ['owner'], duties: ['payable'] },
  'memberRefund.approve': { roles: ['owner'] },
  'member.status': { roles: ['owner', 'store_manager'] },
  'member.phone': { roles: ['owner', 'store_manager', 'duty_manager'] },
  'member.merge': { roles: ['owner', 'store_manager'] },
  /** 次卡（v0.7.28，N5 待确认）：售卡是收款，前台岗位都能做（与充值一样）；退卡退钱，店主、店总、值班经理 */
  'countcard.sell': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  'countcard.refund': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 会员实体卡（v0.7.28，N8 待确认：前台岗位与客户经理）：发卡、挂失、补卡 */
  'member.card': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  /** 平台核销补录（v0.7.28，N6 待确认）：前台岗位都能补登记；作废要值班经理以上；平台打款与对账店主、店总 */
  'platform.redeem': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  'platform.void': { roles: ['owner', 'store_manager', 'duty_manager'] },
  'platform.settle': { roles: ['owner', 'store_manager'] },
  /** 看会员体系看板、到期提醒名单与补充期名单（客户经理按名单联系客人） */
  'member.retention': { roles: ['owner', 'store_manager', 'account_manager'] },
  /** 他店查询：按手机号或会员号查一位会员的档阶与会籍（只读，不含余额与流水） */
  'member.lookup': { roles: ['other_store'] },
  // ── 会员权益（v0.7.24，docs/BENEFITS.md，默认值待确认）──
  /** 维护会员权益：导入本店权益清单，改起点、数量、券模板，发布、暂缓；作废别人登记的使用 */
  'benefit.publish': { roles: ['owner', 'store_manager'] },
  /** 登记服务类权益的使用（会员详情「本月可享」），作废自己当天登记错的 */
  'benefit.use': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk'] },
  // ── 前台手牌与共同账单 ──
  /** 查看在店手牌状态板与手牌账单 */
  'frontdesk.read': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 接待发牌、同行绑牌、挂账、换牌、锁定异常手牌；本人刚登记的明细可在规定时间内自行作废 */
  'frontdesk.operate': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 作废他人或超时的明细、撤销他人或超时开的牌 */
  'frontdesk.correct': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 维护手牌池：批量建牌、改分区、解锁、停用 */
  'frontdesk.tags': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 柜况与衣柜锁管理（店主 2026-12-27）：看柜况页、衣柜远程开柜、泰格 V4.0 衣柜锁同步与对账；默认仅授前厅部、总经办、技术支持部与总裁 */
  'frontdesk.lockers': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 结账收款（单牌或同行合并）、登记团购券；用会员储值支付还需要「登记消费扣款」 */
  'frontdesk.checkout': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 反结账：撤销一张结账单，账单恢复为在店未结（待确认：默认值班经理及以上） */
  'frontdesk.checkoutVoid': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 按纸质应急单上的实际时间补录接待、挂账与结账（R1.9，待确认：默认值班经理及以上；收银员不能，避免把时间往前填少收门票） */
  'frontdesk.backfill': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 开退款单：结账后按项部分退款、作废当班登记错的退款单（v0.7.20，飞书 RQ-006，待确认：默认值班经理及以上；超过撤销时限只有店主） */
  'frontdesk.refund': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 结账时挂账到协议单位（8.0.7 A3，V12 待确认：店主、店总、值班经理） */
  'frontdesk.onAccount': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 补单（8.2.3，docs/V8223_FRONTDESK.md 第 9 条）：按实际时间、出单员给在店客人补录餐饮与项目（不打厨房单），默认值班经理及以上 */
  'frontdesk.supplement': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 客诉台账（8.2.3，第 3 条）：看「客诉」「特殊关照」备注的台账、标已处理、打印，默认值班经理及以上 */
  'frontdesk.complaints': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 团队预订（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节，GR01 待确认）：管家套餐与团队预订的新建、修改、导入、取消；默认值班经理及以上与管家部 */
  'group.manage': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['concierge', 'concierge_manager'] },
  // ── 券与会员权益（v0.7.20，飞书 RQ-006；docs/COUPONS.md，默认值待确认）──
  /** 维护券模板、发券规则（开卡礼、升级礼、生日礼、充值赠券），生成与导出无记名纸质券、按批次作废没用的 */
  'coupon.manage': { roles: ['owner', 'store_manager'] },
  /** 手动发券给会员 */
  'coupon.issue': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager'] },
  /** 作废会员没用过的券（含已过期的） */
  'coupon.void': { roles: ['owner', 'store_manager'] },
  // ── 库存与采购 ──
  /** 查看库存数量、物料档案与库存单据 */
  'inventory.read': { roles: ['owner'], duties: ['stock', 'purchase', 'payable', 'approve', 'cost'] },
  /** 初始库存录入、收货、领用、退回、直接耗用、报损申请、盘点录入 */
  // 8.0.20 成本核算（docs/ERP_V8020.md 第 1 节）：库存金额、耗用成本、项目毛利、用料的理论成本
  'inventory.cost': { roles: ['owner', 'store_manager'], duties: ['cost', 'payable', 'approve'] },
  /** 每月使用成本：看全部部门（2026-12-25，docs/DEPT_ASSETS.md 第 3.2 节）；部门主管看自己部门不用这一项 */
  'deptCost.read': { roles: ['owner', 'store_manager'], duties: ['cost'] },
  'inventory.operate': { roles: ['owner'], duties: ['stock'] },
  /**
   * 看、核对入库价格（店主 2026-12-25「库管要管入库价格呀」，docs/DEPT_ASSETS.md 第 6 节，迁移 1112）：只管收货单据上的单价与金额；
   * 成本报表、各部门成本、应付照旧看不到。和采购单不一样的价由采购确认后才入账
   */
  'inventory.receiptPrice': { roles: ['owner'], duties: ['stock'] },
  /** SKU 与供应商档案（2026-12-25 拆开，docs/DEPT_ASSETS.md 第 3.1 节：物品分类、部门档案另成两项，原来有这一项的都补上了） */
  'inventory.master': { roles: ['owner'], duties: ['purchase'] },
  /** 物品分类与编码：小类、管法、导入分类表、把 SKU 归到小类 */
  'inventory.category': { roles: ['owner'], duties: ['purchase'] },
  /** 部门档案：新建、停用部门，设部门主管 */
  'inventory.department': { roles: ['owner'], duties: ['purchase'] },
  /** 采购单 */
  'purchase.manage': { roles: ['owner'], duties: ['purchase'] },
  /** 采购规则（途径、询价门槛、截单、急采分级审批……）：8.0.1 采购组整改 01（CG01），默认只有店主，可在岗位权限里下放给采购 */
  'purchase.rules': { roles: ['owner'] },
  /** 退供应商申请（仓库或采购均可发起） */
  'supplierReturn.create': { roles: ['owner'], duties: ['stock', 'purchase'] },
  /** 登记供应商对退货的答复（同意 → 退货生效；不同意 → 撤回），采购与供应商沟通（#20，v0.7.12） */
  'supplierReturn.answer': { roles: ['owner'], duties: ['purchase'] },
  /** 查看供应商货款、付款与对账 */
  // 成本核算要冲销付款、期初未付（#21，v0.7.11），能看货款
  'payable.read': { roles: ['owner'], duties: ['purchase', 'payable', 'approve', 'cost'] },
  /** 期初未付、付款登记 */
  'payable.manage': { roles: ['owner'], duties: ['payable'] },
  /** 负责人确认：采购、报损、盘点调整、退货、付款、期初（v0.7.11 起冲销按 #21 分工，见下面两项） */
  'inventory.approve': { roles: ['owner'], duties: ['approve'] },
  /** 冲销库存单据（#21：仓库或财务成本岗；只限当月，v0.7.11） */
  'inventory.void': { roles: ['owner'], duties: ['stock', 'cost'] },
  /** 冲销付款、期初未付、费用报销、备用金单据（#21：账务冲销由财务负责；只限当月，v0.7.11） */
  'finance.void': { roles: ['owner'], duties: ['payable', 'cost'] },
  /** 本部门小仓：签收领料、登记急采与补单、耗用、报损、盘点（v0.7.11，只限员工档案里的所属部门） */
  'deptStock.operate': { roles: ['owner'], duties: ['request'] },
  /** 部门小仓（所有部门）：查看结存、盘点、登记耗用（#17：每月 1 号财务到部门盘点，v0.7.11） */
  'deptStock.audit': { roles: ['owner'], duties: ['cost'] },
  'inventory.export': { roles: ['owner'], duties: ['payable', 'approve'] },
  /** ERP 营业数据（只读）：每天的营业收入、收款与部门构成、日结情况（v0.7.3，待确认：默认店主与店总） */
  'board.read': { roles: ['owner'] },
  'board.submit': { roles: ['owner'] },
  'board.review': { roles: ['owner'] },
  'erp.revenue': { roles: ['owner', 'store_manager'] },
  /** 员工食堂 · 柚子饭堂（docs/CANTEEN.md，K1，待确认：默认店主与店总）：员工名单、开通卡片、用餐记录、设置 */
  'canteen.manage': { roles: ['owner', 'store_manager'] },
  /** 安保巡场（8.0.9，docs/PATROL_V809.md，XC3 待确认：默认店主与店总）：看每天的巡场清单、巡场记录与导出 */
  'patrol.read': { roles: ['owner', 'store_manager'] },
  /** 安保巡场：场所与二维码（新增、换码、停用、打印）、设置（巡场部门、手机上能看记录的人）、作废记录 */
  'patrol.manage': { roles: ['owner', 'store_manager'] },
  /** 差评公示管理（WCP 应用工作台，迁移 968 权限收敛，docs/CS_REVIEWS.md）：登记差评、实时评查、转发抄送、批量闭环、导出、看抄送记录、开关设置；默认收敛为店主、店总、总经办、大客户部负责人与员工。看公示栏与部门负责人回复整改不要此权限（全店员工可看） */
  'csReview.manage': { roles: ['owner', 'store_manager'] },
  /** 柚子饭堂改菜单（8.2.44，店主 2026-11-30「出品部的人可以改菜单」）：员工小程序的饭堂里编辑、发布菜单；岗位默认给出品部 */
  'canteen.menu': { roles: ['owner', 'store_manager'] },
  /** 柚子饭堂核餐（8.2.44，原来食堂负责人的事，店主「职责由出品部的成员获得」）：扫员工的饭卡码、手动登记、撤销登记错的；岗位默认给出品部 */
  'canteen.checkin': { roles: ['owner', 'store_manager'] },
  /** 柚子信箱（8.2.44，店主「信箱人事来回」）：看、回员工在「跟柚子说」里的留言，小程序里收新留言提醒；岗位默认给人力行政部 */
  'canteen.mailbox': { roles: ['owner', 'store_manager'] },
  /** 技师手机端（docs/TECH_MOBILE.md）：查看本人钟单、收派钟提醒、预约接钟确认与婉拒、发起换机审批；岗位默认给保健部与总经办 */
  'techMobile.use': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 技师手机端：查看本人提成明细与当前生效提成规则、提交提成申诉；岗位默认给保健部与总经办 */
  'techMobile.commission': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 技师手机端后台管理：WCP 应用工作台配置应用设置、技师与员工账号关联、查看全店接钟回执、复核提成申诉；岗位默认给保健部负责人与总经办 */
  'techMobile.manage': { roles: ['owner', 'store_manager'] },
  /** 技师手机端换机审批：审批员工在汤崎 OA 小程序提交的换机申请、强制解绑设备；岗位默认给保健部负责人、人力行政部负责人与总经办 */
  'techMobile.deviceApprove': { roles: ['owner', 'store_manager'] },
  // ── 费用报销与备用金（v0.7.7，飞书需求 RQ-005；D10：按现有的岗位 + 职责，见 docs/EXPENSES.md）──
  /** 查看费用报销、备用金与每日平账（物资经办、采购经办、负责人只读） */
  'expense.read': { roles: ['owner'], duties: ['stock', 'purchase', 'payable', 'cost', 'approve'] },
  /** 登记费用报销（发票、税点、科目） */
  'expense.manage': { roles: ['owner'], duties: ['cost'] },
  /** 登记备用金打款、退回、补付 */
  'petty.manage': { roles: ['owner'], duties: ['payable', 'cost'] },
  /**
   * 备用金申用：在部门的备用金上申用（登记即占用）、提交 / 撤回报销、更新补单、作废申用（8.1.42，docs/V8142_PETTY.md）。
   * 原来 8.1.9 零采备用金的「看」「办」两项（pool.read / pool.manage，BJ1：店主与采购）并成这一项，迁移 340 把岗位与个人的设置一起改过来
   */
  'petty.use': { roles: ['owner'], duties: ['purchase'] },
  /** 确认超门槛的报销（v0.7.11 起冲销归「finance.void」） */
  'expense.approve': { roles: ['owner'], duties: ['approve'] },
  /** 导出报销明细与每日平账 */
  'expense.export': { roles: ['owner'], duties: ['payable', 'cost', 'approve'] },
  // ── 部门采购需求单（v0.7.8，飞书需求 RQ-005 第二步；见 docs/REQUISITIONS.md）──
  /** 提部门需求单、改与撤回自己的单（只限员工档案里的所属部门） */
  'request.create': { roles: ['owner'], duties: ['request'] },
  /** 审核需求单、转采购单（看全部部门的需求单） */
  'request.review': { roles: ['owner'], duties: ['purchase', 'approve'] },
  /** 核库（8.1.10，CK8–CK14）：看待核库的需求单与所需物品的总仓结存，有货的转领用、提议替代品、转采购。
   *  店主 2026-12-12（ES39）：核库是采购收到部门在商城下的单以后做的，部门只管下单——默认也给「采购经办」；库管照旧能核 */
  'request.stock': { roles: ['owner'], duties: ['stock', 'purchase'] },
  // ── 审批中心（v0.7.30，docs/APPROVALS.md，默认值待确认）──
  /**
   * 用审批中心审批：待我审批、批量同意、设自己的代理人。能不能审某一张单还要看审批规则（岗位组或指定的人）；
   * 默认店主、店总，负责人（负责人确认）与财务（对账付款、成本核算）职责
   */
  'approval.act': { roles: ['owner', 'store_manager'], duties: ['approve', 'payable', 'cost', 'legal'] },
  /** 维护审批规则（单据类型 × 金额 × 部门 → 审批链），给别人设代理人（默认店主） */
  'approval.rules': { roles: ['owner'] },
  // ── 合同与法务审查（v0.7.31，docs/CONTRACTS.md C12，默认值待确认）──
  /** 查看合同台账、详情、提交记录与审查意见、扫描件 */
  'contract.read': { roles: ['owner', 'store_manager'], duties: ['purchase', 'payable', 'cost', 'approve', 'legal'] },
  /** 起草、修改、提交、撤回、作废、终止合同，登记签署、用印申请、归档、变更单、上传扫描件 */
  'contract.manage': { roles: ['owner', 'store_manager'], duties: ['purchase', 'legal'] },
  // ── 付款流（v0.7.32，docs/PAYMENTS.md P10，默认值待确认）──
  /** 发起付款申请（从合同的付款节点或没挂合同的应付）、修改与撤回自己的申请；看付款申请（审批走审批中心，登记付款要「登记期初未付、付款……」） */
  'payment.request': { roles: ['owner', 'store_manager'], duties: ['purchase', 'payable'] },
  // ── 费用预算与进项发票台账（8.0.3，docs/BUDGET_INVOICES.md BI05、BI12，默认值待确认）──
  /** 设定部门 × 费用科目的月度额度（看预算与占用：能看费用报销的人都能看） */
  'budget.manage': { roles: ['owner'] },
  /** 进项发票台账：直接登记发票、标认证与所属期、上传照片、作废（三单里分到采购单的发票照旧在付款页登记） */
  'invoice.manage': { roles: ['owner'], duties: ['payable', 'cost'] },
  /** 开票（8.0.21，CW14）：处理客人的开票申请——登记已开、交给服务商开、驳回、作废（店主；对账付款） */
  'invoice.issue': { roles: ['owner'], duties: ['payable'] },
  // ── 8.0.7 ERP P2（docs/ERP_V807.md，默认值待确认）──
  /** 应收与挂账：看协议单位、挂账、回款、平台回款与账龄（店主、店总；对账付款、成本核算） */
  'ar.read': { roles: ['owner', 'store_manager'], duties: ['payable', 'cost'] },
  /** 维护协议单位、登记与冲销回款（店主；对账付款） */
  'ar.manage': { roles: ['owner'], duties: ['payable'] },
  /** 资产与易耗：看资产卡片与盘点（店主、店总；仓库、成本核算、负责人） */
  'asset.read': { roles: ['owner', 'store_manager'], duties: ['stock', 'cost', 'approve'] },
  // 8.0.20 布草洗涤（docs/ERP_V8020.md 第 4 节）
  'linen.read': { roles: ['owner', 'store_manager'], duties: ['stock', 'cost', 'payable', 'approve'] },
  'linen.manage': { roles: ['owner', 'store_manager'], duties: ['stock'] },
  // 成本卡系统（店主 2026-12-09 按样稿重做，docs/COST_CARDS.md 第 10 节，CC15）：四个板块各一项，各部门只管自己板块的成本卡（建单、当日汇总一键出单、历史记录）；
  // 餐饮部、出品部的岗位默认有餐饮，娱乐部有娱乐，康美部有康美；每日用品给除外联部、保安部以外的各个部门（店主 2026-12-10，COSTCARD_DAILY_DEPARTMENTS）
  'costcard.dining': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['cost'] },
  'costcard.ent': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['cost'] },
  'costcard.kangmei': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['cost'] },
  'costcard.daily': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['cost'] },
  /** 填单换价（新增、删除原料，改采购价）与价格浮动：样稿里「供应链」的两页，外联部默认就有 */
  'costcard.price': { roles: ['owner', 'store_manager'], duties: ['cost', 'purchase'] },
  /** 样稿里的「管理者」：四个板块的建单、汇总、历史都能看，删别人建的卡，也能填单换价；管理者看板也用它 */
  'costcard.all': { roles: ['owner', 'store_manager'], duties: ['cost'] },
  // 8.1.9 签赠（docs/GIFTS_V819.md 第 2.5 节，SZ2–SZ4）：台账、发放、能被选作授权人、维护知识库与配置
  'gift.read': { roles: ['owner', 'store_manager', 'account_manager'], duties: ['concierge', 'concierge_manager'] },
  'gift.issue': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager'], duties: ['concierge', 'concierge_manager'] },
  'gift.authorize': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['concierge_manager'] },
  'gift.manage': { roles: ['owner', 'store_manager'] },
  /** 资产建卡、调拨、改状态、报废、扫码盘点（店主；仓库、成本核算） */
  'asset.manage': { roles: ['owner'], duties: ['stock', 'cost'] },
  // ── 管理 ──
  // ── 当场授权（主管在弹窗里输入自己的账号密码确认）──
  /** 授权超过单笔上限的充值 / 消费 */
  'auth.overLimit': { roles: ['owner', 'store_manager'] },
  // 退储值、改会员手机号的当场授权（v0.7.26，M69、M77）
  'auth.memberRefund': { roles: ['owner', 'store_manager'] },
  'auth.memberPhone': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 授权散客或等级不够的会员使用 VIP 柜（经营规则开启后才可用） */
  'auth.vipOverride': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 授权结账的「优惠 / 免单」、降低票种与免票（R1.2，店主 2026-10-29 签认） */
  'auth.discount': { roles: ['owner', 'store_manager', 'duty_manager'] },
  'staff.manage': { roles: ['owner'] },
  /** 管理本部门员工账号（8.1.18，GW6）：负责人新建、编辑、停用本部门的「员工」岗位账号，重置密码；不能改岗位权限 */
  'staff.dept': { roles: ['owner'] },
  // OA 办公（docs/OA.md 第 2 节）：组织架构与员工档案、办理离职；默认给总裁与人力行政部（岗位模板里）
  'hr.org': { roles: ['owner'] },
  /** 跨部门批量开通员工账号（店主 2026-12-25）：在「组织架构 → 批量开通」里直接建其他部门的「员工」账号与档案（不含部门负责人、总经办、总裁与技术支持部）；默认只给人力行政部负责人，须后台核实过的岗位才生效 */
  'hr.importCrossDept': { roles: ['owner'] },
  /** 考勤设置与考勤管理（OA-04 起）：班次、打卡点、考勤组；之后的排班、考勤统计、假种也用它。默认给总裁与人力行政部 */
  'hr.attendance': { roles: ['owner'] },
  /** 本部门的排班与考勤查看（OA-05 起）：只看、不能改；各部门负责人与总经办 */
  'hr.attendanceDept': { roles: ['owner'] },
  /** 办公审批的模板设置（OA-12）：审批人层级、条件开关、抄送、启用。默认给总裁与人力行政部负责人 */
  'oa.templates': { roles: ['owner'] },
  /** 新建审批模板（8.3.64，docs/OA_APPROVAL_V2.md）：只能编辑自己建的、被指定的模板；停用、删除、改别人的模板要 oa.templates。默认给总裁、人力行政部（负责人与员工）、总经办 */
  'oa.templateCreate': { roles: ['owner'] },
  /** 全部办公审批单（OA-12）：查询、看详情、催办、导出、看板。默认给总裁、总经办、人力行政部负责人 */
  'oa.all': { roles: ['owner'] },
  /** 工资条（OA-17 起）：模板、制表、发放、签收跟踪、薪资审计。默认给总裁与人力行政部负责人；只认后台核实过的岗位 */
  'payroll.manage': { roles: ['owner'] },
  /** 员工培训管理（店主 2026-11-25，docs/TRAINING.md）：培训文件夹、上传与换版本、下架、看谁看过；有它的看得到全部文件夹。默认给总裁与人力行政部负责人 */
  'training.manage': { roles: ['owner'] },
  /** 学堂管理（店主 2026-11-27，docs/ACADEMY.md）：课程、学习地图、题库、指派、内置课件包、全员学习数据。默认给总裁与人力行政部负责人 */
  'academy.manage': { roles: ['owner'] },
  /** 学堂带教签核（docs/ACADEMY.md 第 5 节，XT08）：给本部门员工签实操考核、看本部门待签的实操。默认给总经办与各部门负责人 */
  'academy.coach': { roles: ['owner'] },
  /** 公司公告管理（员工办公 v1.1 第 5 批，docs/OA_MOBILE.md）：发布、编辑、置顶、撤回公司与部门公告、查看已读名单。默认给总裁与人力行政部负责人 */
  'oa.announce': { roles: ['owner'] },
  /** 业财法审批流的角色映射（店主 2026-11-26，docs/APPROVAL_V4.md）：把真实账号配成财总、CFO、董事长等；只给总裁，不拿店主顶替这些角色 */
  'gf.roles': { roles: ['owner'] },
  'catalog.manage': { roles: ['owner', 'store_manager'] },
  /** 技师名册：新建、编辑、停用技师（v0.7.0，待确认：默认店主与店总） */
  'technician.manage': { roles: ['owner', 'store_manager'] },
  /** 钟房：上牌、派钟、上钟、下钟、加钟、退钟（v0.7.1，待确认：前台岗位都能做；派钟、加钟、退钟还要能挂账） */
  'technician.dispatch': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /**
   * 超时退技师（8.2.2，《技师排班系统需求沟通会》）：退钟、取消派钟超过本人更正时限（默认 15 分钟）也能直接退。
   * 待确认：默认当班管理层（值班经理及以上）；没有的超时后提示改走退项
   */
  'technician.voidLate': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /**
   * 看技师电话（技师 12.02：门店管理者出了问题要直接联系技师，未当班的也要查得到）：技师管理、钟房里看完整手机号，每次查看记审计。
   * 待确认：默认当班管理层（值班经理及以上）与前厅、娱乐、康养负责人、总经办
   */
  'technician.phone': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /**
   * 上钟播报（回测整改 P03，回测 4-1）：「技师 → 上钟播报」页——看排位、手动叫号、由本机播报（音量、静音、重播、播报记录）。
   * 与钟房分开授：排位员可以只有这一项；默认有钟房的岗位都有
   */
  'technician.announce': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  // 回测整改 P09（回测 4-2）：技师上钟轮播（只读大屏），可单独授给值班经理、排位员
  'technician.board': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /**
   * 泡池（店主 2026-12-16「男宾部、女宾部可以看到发卡台（挂账、点单）、泡池等，但不能看房态。娱乐部多休闲娱乐和钟房」，
   * docs/POSITIONS_V8118.md 第 6 节）：没有「钟房派钟」的岗位也能用泡池页——看排位、刷手牌与工牌派钟（要连同「前台操作」，挂账）、
   * 上钟、下钟；服务端只放泡池那一类（助浴的项目、不进房间的钟），钟房、房态、换房照旧要「钟房派钟」。
   * 有「钟房派钟」的岗位本来就能用泡池，不靠这一项。旧岗位默认店主、店总；新岗位进男宾部、女宾部的负责人与员工（迁移 699）
   */
  'technician.pool': { roles: ['owner', 'store_manager'] },
  /**
   * 技师提成绩效（店主 2026-12-13 第一份技师需求第 3 条，docs/TECH_1213.md 第 4 节）：技师管理「提成绩效」页签——按岗位（技师类型）与提成板块看提成、
   * 上钟数、扩钟，按时段筛、勾选导出；也能开关「班次结束自动下牌」（第 6 条）。待确认（TO5）：默认店主、店总，岗位保健部负责人（高级管理员）与总经办
   */
  'technician.performance': { roles: ['owner', 'store_manager'] },
  /**
   * 包房技师终端（店主 2026-12-09，docs/ROOM_TERMINAL.md）：技师房里的平板，只能打开包房终端、只能操作后台绑给它的那一间房。
   * 只给「包房终端」设备账号（与店主，便于查看）；不进岗位的默认权限
   */
  'technician.roomTerminal': { roles: ['owner', 'room_terminal'] },
  /** 餐饮点单：按手牌给在店客人点菜（挂账）、催单、上菜（S5 第一步，待确认：前台岗位都能做；下单还要能挂账） */
  'dining.order': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'], duties: ['kangmei'] },
  /** 8.1.37：餐饮台账（全店每道菜、金额、退菜）——以前点单的都能看、能导出，改成值班经理及以上与餐饮、康美、前厅负责人 */
  'dining.ledger': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 厨房出品屏：开始做、出餐、沽清（S5 第一步，待确认：前台岗位与后勤人员；厨房可以用后勤账号） */
  'dining.kitchen': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk', 'backoffice'] },
  /**
   * 打开平板点餐（8.0.10，DC16 待确认：能点单的前台岗位与「点餐平板」）：看电子菜单、按手牌找在店客人、看这张手牌点过的菜；
   * 下单另要一位有「餐饮点单」+「前台挂账」的员工输点单密码确认
   */
  'emenu.view': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk', 'tablet'] },
  /** 维护电子菜单（8.0.10，DC16 待确认：店主、店总，与管理价目同一批人）：分类与供应时段、版面、菜品图文与图片、设置 */
  'emenu.manage': { roles: ['owner', 'store_manager'] },
  /**
   * 餐饮设置（菜单配置第 1 批，店主 2026-12-10 MC24，docs/MENU_CONFIG.md 第 4.1 节）：后台 → 餐饮 → 餐饮设置里的出品与桌台运营项、
   * 档口与出单打印机、传菜单、托盘、备菜、平板点餐开关与下单密码、自助餐区、忌口选项。默认店主、店总；店主在「岗位权限」给餐饮部负责人打开。
   * 和钱有关的（餐饮总开关、小额退菜上限、服务费、返台时限、餐段与餐费、水吧赠饮）照旧只有「修改经营规则设置」；桌台与房型照旧「管理价目」
   */
  'dining.settings': { roles: ['owner', 'store_manager'] },
  /** UI 工作台：改草稿、传素材、预览（8.1.1，GZ3：店主、设计师）。看得到菜单内容（菜名、图片、价格），看不到会员、账、经营数据 */
  'studio.edit': { roles: ['owner', 'designer'] },
  /** UI 工作台：发布、回滚（8.1.1，店主 2026-11-15 定设计师可以发布，GZ3）；都记审计 */
  'studio.publish': { roles: ['owner', 'designer'] },
  /** 客房：入住、续住、换房、退房、收退押金、撤销入住、夜审（S7，v0.7.4，待确认：前台岗位都能做） */
  'room.operate': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 预约（v0.7.28，待确认：前台岗位都能做）：预约技师、派对房、客房电话预订；确认、改时间、到店、取消、记爽约 */
  'booking.manage': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /**
   * 技师预约（8.2.3，店主 2026-11-26「技师预约权限不给前台」，docs/V8223_FRONTDESK.md 第 6 条）：预约技师单独一项；
   * 「预约」（booking.manage）只管派对房、客房。前台（收银）默认没有，值班经理及以上默认有；迁移 550 给原来有「预约」的其他岗位都加上
   */
  'booking.technician': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 客房：打扫、维修（房态）（S7，v0.7.4，待确认：前台岗位与后勤人员；客房服务员可以用后勤账号） */
  'room.housekeep': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk', 'backoffice'] },
  /**
   * 项目安排（店主 2026-12-15「康美部员工应该需要这个板块」，docs/CRM_ROOM_FLOW.md 第 55 节）：没有「钟房派钟」的岗位（康美部）也能在「项目安排」
   * 一次出单——要连同「前台操作」（挂账）一起有；页里看得到出单要的客人姓名与性别、项目与价格、空闲技师。康美养生房态页照旧只看房态与手牌号（FT-13）。
   * 有「钟房派钟」+「前台操作」的岗位本来就能用，不靠这一项。旧岗位默认店主、店总与带「康美部」职责的；新岗位进康美部负责人、员工（迁移 979）
   */
  'room.arrange': { roles: ['owner', 'store_manager'], duties: ['kangmei'] },
  /**
   * 看平面图（店主 2026-12-15「康美部需要有访问平面图的权限」）：康美养生、休闲娱乐房间页里的「平面图」视图，只看。
   * 有「客房入住」「客房打扫」「结账收款」的岗位本来就能看，不靠这一项；康美部的账户在图上照 FT-13 只看房态与手牌号。默认同「项目安排」
   */
  'room.map': { roles: ['owner', 'store_manager'], duties: ['kangmei'] },
  /**
   * 房间调度：退房、换房（店主 2026-12-16「康美部的员工也需要开启退房、换房等操作权限」，docs/CRM_ROOM_FLOW.md 第 60 节）：没有「钟房派钟」的岗位（康美部）
   * 在康美养生给技师房、休息床位退房（转待清、按规则记房费）与换房（整间或只换一位）。有「钟房派钟」的岗位本来就能做，不靠这一项。
   * 康美部的账户照 FT-13 看不到客人的账：退房预览只给房费与还有几个项目没做完，账没结的一律带着手牌在店、到前厅收银台结；免房费由前厅在收银台办。
   * 同日店主「关于房间的行为都要拥有这些操作权限」（第 61 节）：再加撤房、并房、拆并，与技师房、床位的改房态（标待清、清洁完成、查房完成、维修、恢复）、
   * 设清房员 / 查房员与指派（同「客房打扫、维修」在这些房间上能做的；客房的房态照旧要「客房打扫、维修」）。
   * 同日店主「计费也给康美部」（第 64 节）：再加开始计费、撤销计费（撤销超过 15 分钟照旧要值班经理），康美部的卡片上跟着给房费。
   * 房内项目操作另设 room.session（RF125）。退项目、提醒、提成人照旧要「钟房派钟」。
   * 旧岗位默认店主、店总与带「康美部」职责的；新岗位进康美部负责人、员工与总经办（迁移 762）
   */
  'room.dispatch': { roles: ['owner', 'store_manager'], duties: ['kangmei'] },
  /**
   * 房内项目操作（迁移 1019，店主 2026-12-19 迁移 1033 扩展）：按房间作用域授权，不授予通用钟房权限或前台发卡台权限。
   * 涵盖：查看完整房内明细、加钟、换技师、加项目、换项目、上钟、下钟、退项目、房态补单、切换过夜与补传留夜确认单，
   * 以及在房态页内查房内消费明细、打消费单、挂零售/杂项/开瓶费、安排休息/虫洞与查房态记录。
   */
  'room.session': { roles: ['owner', 'store_manager'], duties: ['kangmei'] },
  /** 实时位置（v0.7.17，待确认：前台岗位）：平面图上的在场人员、区域人数、轨迹；只显示手牌号与技师，不显示会员姓名、手机号 */
  'location.view': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 上报位置（v0.7.17，待确认：店主、店总）：后台模拟刷卡；RQ-001 的设备桥用只有这项权限的账号登录上报 */
  'location.report': { roles: ['owner', 'store_manager'] },
  /** 对客导览（v0.7.19，待确认：所有岗位）：区域色块、中英双语、设施图标的导览图与大屏轮播；不显示房号、房态、人员，没有经营数据 */
  'guide.view': { roles: ['owner', 'store_manager', 'duty_manager', 'account_manager', 'clerk', 'backoffice'] },
  /**
   * 看设备状态（v0.7.21，待确认：前台岗位）：门店主导航「设备」一屏看全部设备；开着页面的终端替桥上报状态也用这项。
   * 后勤默认没有：只用 ERP 的后勤照旧没有「返回门店」（v0.7.3 验收 E2）；库房要上报扫码枪时在「岗位权限」给后勤加上
   */
  'device.view': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /** 测试打印（v0.7.21，待确认：值班经理及以上） */
  'device.test': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 维护设备（v0.7.21，待确认：店主、店总）：设备登记、按采购清单导入、启用停用 */
  'device.manage': { roles: ['owner', 'store_manager'] },
  /**
   * 打印单据到小票机（v0.7.28，N7 待确认：前台岗位）：结账单、退款单、交班表、日结单直接打到网口小票机，断网时排队、恢复后补打；
   * 还要能看那张单据（与浏览器打印同一套权限）
   */
  'print.network': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'] },
  /**
   * 维护小程序内容（小程序线，MP7，待确认：店主、店总）：门店信息、首页轮播、项目介绍、对顾客开放的开关。
   * 原定也给客户经理，但客户经理不进后台（v0.6.0），先不给；要给客户经理须先让他们能进后台只看这一项（MP7 待店主定）
   */
  'mp.content': { roles: ['owner', 'store_manager'] },
  /** 顾客小程序在线客服坐席单独授权，不随内容维护权限授予 */
  'mp.support': { roles: ['owner'] },
  /** 解绑会员的微信（小程序线，MP6、MP7，待确认：值班经理及以上）：换手机号、换微信时在前台解绑，写原因、记经办人 */
  'mp.unbind': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /** 线上充值（小程序线第二期 2a，MP_RECHARGE.md，待确认：店主、店总）：设置（开关、可充套餐、限额），处理「已付款待处理」的单子 */
  'mp.recharge': { roles: ['owner', 'store_manager'] },
  /** 领券中心（小程序线第二期 2c，MP_COUPONS.md，MP27 待确认：店主、店总，与维护券模板同一批人）：哪些券可领、领取限制、停领 */
  'mp.coupon': { roles: ['owner', 'store_manager'] },
  /** 到期提醒（小程序线第三期 3a，MP_PHASE3.md 第 1 节，待确认：店主、店总）：开关、三种订阅消息模板 */
  'mp.reminder': { roles: ['owner', 'store_manager'] },
  /** 邀请好友（小程序线第三期 3b，MP_PHASE3.md 第 2 节，待确认：店主、店总）：开关、看邀请记录 */
  'mp.invite': { roles: ['owner', 'store_manager'] },
  'mp.food': { roles: ['owner', 'store_manager'] },
  'mp.booking': { roles: ['owner', 'store_manager'] },
  'settings.manage': { roles: ['owner'] },
  /** 岗位权限（8.2.44，店主 2026-11-30「人事要给员工账号管理和岗位权限」）：按岗位调整权限（分部门岗位职权配置、旧岗位的权限表），不含其他经营规则；岗位默认给人力行政部负责人 */
  'positions.manage': { roles: ['owner'] },
  'audit.read': { roles: ['owner', 'store_manager'] },
  // ── 数据看板（v0.6.0；当日看板仍按「查看当日流水与日结」）──
  /** 经营总览：任选时段的营业额、客流、客单价、收款与部门构成、环比（总经理看） */
  'report.executive': { roles: ['owner', 'store_manager'] },
  /** 会员总览：储值余额、新增与渠道、活跃与沉睡、等级分布、赠金到期（客户经理看） */
  'report.members': { roles: ['owner', 'store_manager', 'account_manager'] },
  /** 技师业绩：任选时段每位技师的钟数、点钟 / 轮钟与金额（v0.7.0，待确认：默认值班经理及以上） */
  // 8.2.2：财务职责（对账付款、成本核算）也能看技师业绩与提成（「每月有业绩任务，财务也需查看」）
  'report.technicians': { roles: ['owner', 'store_manager', 'duty_manager'], duties: ['payable', 'cost'] },
  /** 技师提成：按提成规则算出的每位技师提成与明细导出（v0.7.1，待确认：默认店主与店总） */
  'report.commission': { roles: ['owner', 'store_manager'], duties: ['payable', 'cost'] },
  /**
   * 康美部员工出单统计与导出（店主 2026-12-19）：按开单员归集康美部员工出单项目数、金额与多场景提成，支持查看明细与导出。
   * 仅部门负责人及以上管理层可见：旧岗位默认店主、店总（不挂 kangmei 职责，防普通员工看到）；新岗位默认进康美部负责人（kangmei.lead）与总经办（迁移 1026）
   */
  'kangmeiSales.read': { roles: ['owner', 'store_manager'] },
  /** 康美部员工出单提成规则配置（店主 2026-12-19）：编辑与发布按门店版本化的多场景提成规则；默认仅店主 */
  'kangmeiSales.config': { roles: ['owner'] },
  /** 营销成本测算（8.0.4，HY14）：券、赠金、会员折扣、服务类权益的实核成本；有财务职责的账号一律没有（见 FINANCE_EXCLUDED） */
  'marketing.cost': { roles: ['owner', 'store_manager'] },
  // ── 前台风控（8.1.15《浴族系统需求汇总》块 A，docs/FRONTDESK_RISK_V8115.md，FK1 待确认：值班经理及以上）──
  /** 黑名单：把会员或手机号加入黑名单、解除，看黑名单清单 */
  'frontdesk.blacklist': { roles: ['owner', 'store_manager', 'duty_manager'] },
  /**
   * 前台风控的当场授权：名下有没处理完的「未结离店」的会员发牌、超时加收；
   * 有这一项的人自己加收不用另请授权，「未结离店」的待办也由有这一项的人写处理结果
   */
  'auth.checkinRisk': { roles: ['owner', 'store_manager', 'duty_manager'] },
  // 8.2.4 餐饮（docs/V8224_DINING.md）：返台补低消（已结账的还要「反结账」）、当场授权「公司承担」（待店主确认：默认值班经理及以上）
  'dining.returnTable': { roles: ['owner', 'store_manager', 'duty_manager'] },
  'auth.companyCharge': { roles: ['owner', 'store_manager', 'duty_manager'] },
  // 8.1.15 块 B（docs/DINING_V8115.md 第 4 节）：按出品口下单，点单页只显示有权限的出品口，服务端逐行核对；
  // 店主 2026-12-19（迁移 1033）：康美部同步支持餐厅点单（房间点单默认仅足浴房、客房、轰趴房开放）。
  // 8.1.17（BW3，docs/DISHES_V8117.md 第 5 节）：平板电子菜单也按出品口核对，「点餐平板」默认三处都有；店里去掉哪一处，平板上那一处的菜就点不了
  'dining.orderRestaurant': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk', 'tablet'], duties: ['kangmei'] },
  'dining.orderWater': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk', 'tablet'], duties: ['kangmei'] },
  'dining.orderFruit': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk', 'tablet'], duties: ['kangmei'] },
  /**
   * 在餐厅只点酒水（店主 2026-12-31，issue #1230，迁移 1198，给娱乐部）：按小分类认酒水（@shared/dining 的 isRestaurantDrinkSlot）。
   * 有「在餐厅下单」的本来就能点酒水，不用另给；旧岗位只写店主，免得店里去掉了「在餐厅下单」的岗位又从这一项点到酒水
   */
  'dining.orderRestaurantDrinks': { roles: ['owner'] },
  /**
   * 菜品管理（8.1.15，docs/DISHES_V8115.md，CP6、CP7 待确认：店主、店总）：维护权限按出品口分三项——新增、编辑、上下架、做法、加料、套餐、图片；
   * 没有某个出品口权限的看得到、改不了。有任一项（或改价）就看得到餐饮里的「菜品管理」
   */
  'dish.restaurant': { roles: ['owner', 'store_manager'] },
  'dish.water': { roles: ['owner', 'store_manager'] },
  'dish.fruit': { roles: ['owner', 'store_manager'] },
  /** 菜品定价与改价（8.1.15）：单独一项，新建时定价、以后改价都要它，并且要有这道菜所在出品口的维护权限；每次改价写改价记录 */
  'dish.price': { roles: ['owner', 'store_manager'] },
  /**
   * 导入菜品表（菜品理顺第 4b 批，店主 2026-12-13 LS2：「出品部负责人及以上岗位有权限更改，这个功能也可以单独配置给某一个人」）：
   * 菜品 SKU 表第 3 批 3c 起在「餐饮 → 菜品管理」导出、上传《菜品SKU》表（看得到菜品列表）；全品类价目表不再管菜，也不再给它看。
   * 新岗位默认出品部负责人、总经办（总裁全有）；旧岗位默认店主、店总；给某一个人用个人微调
   */
  'dish.import': { roles: ['owner', 'store_manager'] },
  // 8.1.17 退菜按出品口（BW-4）：餐饮的菜退菜时按这道菜所在的出品口核对；店主 2026-12-19（迁移 1033）起康美部支持餐厅/水吧/果吧退菜
  'dining.voidRestaurant': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'], duties: ['kangmei'] },
  'dining.voidWater': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'], duties: ['kangmei'] },
  'dining.voidFruit': { roles: ['owner', 'store_manager', 'duty_manager', 'clerk'], duties: ['kangmei'] },
  /** 只退餐厅的酒水（店主 2026-12-31，迁移 1198，给娱乐部）：有「退菜：餐厅的菜」的本来就能退酒水，不用另给 */
  'dining.voidRestaurantDrinks': { roles: ['owner'] },
} as const satisfies Record<string, Rule>;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

/** 只属于店主、不能在后台授给其他岗位的权限：管理员工账号、修改经营规则（含岗位权限本身）、导入期初余额 */
// 8.2.44：「管理员工账号」放开给人事（店主 2026-11-30），开、改总裁与技术支持部的账号照旧只有他们自己能（staff.ts 的 assertTopAccount）
export const LOCKED_PERMISSIONS: readonly Permission[] = ['settings.manage', 'wallet.opening'];
/**
 * 管账号与权限的敏感项（8.2.45，Codex 审查 #99）：岗位要由总裁或人事在后台给（核实过）才生效；老账号自己选成人力行政部负责人、
 * 后台还没核实的没有这些权限（与 managesOrg 里 hr.org 的规矩一样，Codex 安全审查 fd91220），免得自选岗位就能重置别人的密码、改权限或跨部门批量开账号。
 */
export const VERIFIED_POSITION_PERMISSIONS: readonly Permission[] = ['staff.manage', 'positions.manage', 'hr.importCrossDept'];

/**
 * 与财务隔离的权限（8.0.4，HY14）：有这些职责的账号一律没有，后台岗位权限加了也不生效；店主不受限制。
 * 营销成本是经营测算，不进财务凭证与报表，财务账号看不到测算明细（需求表 11）。
 */
export const FINANCE_EXCLUDED: Partial<Record<Permission, readonly Duty[]>> = { 'marketing.cost': ['payable', 'cost'] };

/**
 * 这位账号的职责把这项权限挡掉了（与财务隔离）。financeExclusion 是经营规则「有财务职责的账号看不到营销成本」
 * （HY14，默认开；8.0.7 起在「门店基本规则 → 可调的数值」里改，关掉以后按岗位权限给）
 */
export function excludedByDuty(subject: Pick<PermissionSubject, 'role' | 'duties'>, permission: Permission, financeExclusion = true): boolean {
  if (subject.role === 'owner' || !financeExclusion) return false;
  return !!FINANCE_EXCLUDED[permission]?.some((d) => subject.duties?.includes(d));
}

/** 可以在后台调整权限的岗位（店主固定拥有全部权限） */
export const EDITABLE_ROLES = ROLES.filter((r): r is Exclude<Role, 'owner'> => r !== 'owner');
export type EditableRole = (typeof EDITABLE_ROLES)[number];

/** 后台对岗位权限的调整：相对默认规则增加、去掉的权限（以后新增的权限仍按默认，不会被旧的调整挡住） */
export type RoleOverrides = Partial<Record<EditableRole, { add: Permission[]; remove: Permission[] }>>;

/** 默认规则下岗位本身（不含职责）是否有这项权限 */
export function roleDefault(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as Rule).roles.includes(role);
}

/** 按后台调整后，岗位本身（不含职责）是否有这项权限 */
export function roleHas(role: Role, permission: Permission, overrides?: RoleOverrides | null): boolean {
  if (role === 'owner') return true;
  if (LOCKED_PERMISSIONS.includes(permission)) return false;
  const o = overrides?.[role];
  if (o?.remove.includes(permission)) return false;
  if (o?.add.includes(permission)) return true;
  return roleDefault(role, permission);
}

/** 岗位权限（按后台调整）与职责权限（固定）的并集 */
/** 旧岗位的调整与新岗位的调整（会话、授权人、审批人算权限都用它） */
export interface PermissionOverrides {
  roles: RoleOverrides;
  positions: PositionOverrides;
  /**
   * 岗位的建议权限（回测整改 P04：存在库里的「分部门岗位职权配置」，position_suggestions）。给了这个岗位的就按它，
   * 没给（库里还没有这张表、或没有这个岗位）按代码里的岗位模板 positionDefaults（与库里的初始数据一致）
   */
  suggested?: Partial<Record<PositionKey, readonly Permission[]>>;
}

/** 算权限要的员工资料：岗位（position）必须给出（没有就是 null），免得漏了新岗位按旧岗位算 */
export interface PermissionsOfSubject {
  role: Role;
  duties?: readonly Duty[];
  position: PositionKey | null;
  /** 员工档案里的个人微调（8.1.18，GW8） */
  adjust?: PermissionAdjust | null;
}

/** 只给旧岗位的调整（RoleOverrides）时当作没有新岗位的调整 */
function normalizeOverrides(overrides: PermissionOverrides | RoleOverrides | null | undefined): PermissionOverrides | null {
  if (!overrides) return null;
  return 'positions' in overrides && 'roles' in overrides ? (overrides as PermissionOverrides) : { roles: overrides as RoleOverrides, positions: {} };
}

/** 岗位的建议权限：库里的（P04）优先，没有按代码里的模板 */
export function suggestedOf(position: PositionKey, overrides?: Pick<PermissionOverrides, 'suggested'> | null): Permission[] {
  if (hasAllPermissions(position)) return [...ALL_PERMISSIONS];
  const fromDb = overrides?.suggested?.[position];
  return fromDb ? ALL_PERMISSIONS.filter((p) => fromDb.includes(p)) : positionDefaults(position, ALL_PERMISSIONS);
}

export function permissionsOf(subject: PermissionsOfSubject, rawOverrides?: PermissionOverrides | RoleOverrides | null, opts: { financeExclusion?: boolean } = {}): Permission[] {
  const finance = opts.financeExclusion ?? true;
  const overrides = normalizeOverrides(rawOverrides);
  // 总裁与技术支持部（8.2.41，店主 2026-11-30「权限等同于超级管理员」）：全部权限，含店主专属的几项；个人微调不适用
  if (hasAllPermissions(subject.position) || (!subject.position && subject.role === 'owner')) return [...ALL_PERMISSIONS];
  if (subject.position) {
    // 新岗位：岗位模板 → 后台按岗位的增减 → 个人微调；店主专属的权限（LOCKED_PERMISSIONS）只有总裁有
    const base = applyAdjust(suggestedOf(subject.position, overrides), overrides?.positions[subject.position as Exclude<PositionKey, 'president'>], LOCKED_PERMISSIONS);
    const mine = applyAdjust(base, subject.adjust, LOCKED_PERMISSIONS);
    return ALL_PERMISSIONS.filter((p) => mine.has(p) && !LOCKED_PERMISSIONS.includes(p) && !excludedByDuty(subject, p, finance));
  }
  const legacy = ALL_PERMISSIONS.filter(
    (p) => !excludedByDuty(subject, p, finance) && (roleHas(subject.role, p, overrides?.roles) || !!(PERMISSIONS[p] as Rule).duties?.some((d) => subject.duties?.includes(d))),
  );
  if (!subject.adjust) return legacy;
  const mine = applyAdjust(legacy, subject.adjust, LOCKED_PERMISSIONS);
  return ALL_PERMISSIONS.filter((p) => mine.has(p) && !excludedByDuty(subject, p, finance));
}

export function can(subject: PermissionSubject, permission: Permission): boolean {
  if (subject.permissions) return subject.permissions.includes(permission);
  if (excludedByDuty(subject, permission)) return false;
  const rule = PERMISSIONS[permission] as Rule;
  if (rule.roles.includes(subject.role)) return true;
  return !!rule.duties?.some((d) => subject.duties?.includes(d));
}

/** 把后台提交的「各岗位应有的权限」换算成相对默认的增减；店主专属的权限不能授出 */
export function overridesFrom(target: Partial<Record<EditableRole, readonly Permission[]>>): RoleOverrides {
  const out: RoleOverrides = {};
  for (const role of EDITABLE_ROLES) {
    const want = target[role];
    if (!want) continue;
    const add = ALL_PERMISSIONS.filter((p) => want.includes(p) && !roleDefault(role, p) && !LOCKED_PERMISSIONS.includes(p));
    const remove = ALL_PERMISSIONS.filter((p) => !want.includes(p) && roleDefault(role, p));
    if (add.length || remove.length) out[role] = { add, remove };
  }
  return out;
}

export const PERMISSION_LABELS: Record<Permission, string> = {
  'customer.read': '客户部：查看同源经营、会员及本人业绩',
  'customer.operate': '客户部：记录服务、申请绑定与成交归属',
  'customer.manage': '客户部：核验归属、审批绑定与维护目标',
  'concierge.read': '管家部：查看服务档案、协调预约与凭证；会员中心能看到全店会员的档阶、余额与到访（没有「查找与查看会员」的，未建服务档案的会员手机号打码）',
  'concierge.operate': '管家部：建档、拍单、人工余额核对、服务与交班',
  'concierge.manage': '管家部：经理监管、名称核准、已确认凭证更正',
  'concierge.export': '管家部：业务与原图导出',
  'member.read': '查找与查看会员',
  'member.write': '新建与编辑会员',
  'recharge.create': '确认充值入账',
  'recharge.customBonus': '自定义赠金（不按档级比例）',
  'consume.create': '登记消费扣款',
  'consume.customAmount': '手动输入消费金额',
  'consume.reverse': '撤销消费（整单）',
  'ledger.readToday': '查看当日流水与日结',
  'ledger.readHistory': '查看历史营业日',
  'ledger.export': '导出流水与日结',
  'settlement.close': '确认日结',
  'wallet.opening': '导入旧系统会员余额（期初）、旧系统逐笔流水，与作废',
  'member.rules': '修改会员规则（档级门槛、赠送比例、周期）',
  'member.adjust': '手动调整会员档阶（写原因）',
  'member.refund': '退储值（要店主或店总当场授权）',
  'memberRefund.review': '核对退储值：核对申请、登记打款、每日核对',
  'memberRefund.approve': '批准退储值申请',
  'member.status': '停用、启用会员（写原因）',
  'member.phone': '改会员手机号（不用授权；没有这一项的要当场授权）',
  'member.merge': '合并会员（同一个人的两份档案，写原因）',
  'countcard.sell': '售次卡（现金类收款，记到当班）',
  'countcard.refund': '退次卡（退剩下的次数，按售价折算）',
  'member.card': '会员实体卡：发卡、挂失、补卡',
  'platform.redeem': '平台核销补登记（已在平台 App 核销、没有结账的券）',
  'platform.void': '作废平台核销补登记',
  'platform.settle': '平台打款登记与对账',
  'member.retention': '看会员体系看板与到期提醒名单',
  'member.lookup': '他店查询（按手机号查会员档阶，只读）',
  'benefit.publish': '维护会员权益（导入清单、修改、发布、暂缓）',
  'benefit.use': '登记会员权益使用（服务类，数次数）',
  'frontdesk.read': '查看在店手牌与手牌账单',
  'frontdesk.operate': '接待发牌、同行绑牌、挂账、换牌',
  'frontdesk.correct': '作废他人或超时明细、撤销来访',
  'frontdesk.tags': '维护手牌池（建牌、找回与解锁、停用）',
  'frontdesk.lockers': '柜况查看、衣柜远程开柜与泰格锁柜同步',
  'frontdesk.checkout': '结账收款、登记团购券',
  'frontdesk.checkoutVoid': '反结账（撤销结账单）',
  'frontdesk.backfill': '按实际时间补录纸质单',
  'frontdesk.refund': '开退款单（离店后部分退款）与作废当班的退款单',
  'frontdesk.onAccount': '结账时挂账到协议单位',
  'frontdesk.supplement': '补单：按实际时间、出单员补录餐饮与项目',
  'frontdesk.complaints': '客诉台账：查看、标已处理、打印',
  'coupon.manage': '维护券模板、发券规则与无记名券',
  'coupon.issue': '发券给会员',
  'coupon.void': '作废会员没用过的券',
  'inventory.read': '查看库存与物资单据',
  'inventory.cost': '看成本：库存金额、耗用成本、项目毛利',
  'deptCost.read': '看全部部门的每月使用成本（部门主管看自己部门不用这一项）',
  'inventory.operate': '初始库存、收货、领料、退回、耗用、报损、盘点录入（总仓）',
  'inventory.receiptPrice': '看、核对入库价格（只限收货单据）',
  'inventory.master': '维护 SKU 与供应商档案',
  'inventory.category': '维护物品分类与编码（小类、管法、把 SKU 归类）',
  'inventory.department': '维护部门档案（新建、停用、设主管）',
  'purchase.manage': '编制与提交采购单',
  'purchase.rules': '维护采购规则（截单、急采分级审批、询价门槛……）',
  'supplierReturn.create': '发起退供应商',
  'supplierReturn.answer': '登记供应商对退货的答复',
  'payable.read': '查看供应商货款与对账',
  'payable.manage': '登记期初未付、付款、核销与供应商退款',
  'inventory.approve': '负责人确认（采购、报损、盘点调整、退货、付款）',
  'inventory.void': '冲销库存单据（只限当月）',
  'finance.void': '冲销付款、期初未付、报销与备用金（只限当月）',
  'deptStock.operate': '本部门小仓：签收领料、急采与补单、耗用、报损、盘点',
  'deptStock.audit': '部门小仓（所有部门）：查看、盘点、登记耗用',
  'inventory.export': '导出库存与对账',
  'board.read': '董事会看板 · 查看已发布汇总',
  'board.submit': '数据管理中心 · 核对原表并发布',
  'board.review': '数据管理中心 · 发布、撤下、回退与处理历史待复核',
  'erp.revenue': 'ERP：看营业数据（只读）',
  'canteen.manage': '员工食堂：名单、开通卡片、用餐记录与设置',
  'patrol.read': '安保巡场：看巡场清单、记录与导出',
  'patrol.manage': '安保巡场：场所与二维码、设置、作废记录',
  'csReview.manage': '差评公示：登记差评、评查、转发抄送、批量闭环、导出、抄送记录与应用设置',
  'canteen.menu': '柚子饭堂：改菜单、导入一周菜单与调整开饭时间',
  'canteen.checkin': '柚子饭堂：核餐（扫饭卡码、手动登记、撤销）',
  'canteen.mailbox': '柚子饭堂：柚子信箱（看、回员工留言）',
  'techMobile.use': '技师手机端：本人钟单、收派钟提醒、预约接钟确认与发起换机',
  'techMobile.commission': '技师手机端：查看本人提成明细、提成规则与提交申诉',
  'techMobile.manage': '技师手机端：应用设置、技师关联、预约回执看板与提成申诉复核',
  'techMobile.deviceApprove': '技师手机端：审批换机申请与强制解绑设备（一人一机）',
  'expense.read': '查看费用报销、备用金与每日平账',
  'expense.manage': '登记费用报销（发票、税点、科目）',
  'petty.manage': '登记备用金打款、退回、补付',
  'petty.use': '备用金申用：申用（占用部门备用金的可用额度）、提交 / 撤回报销、更新补单、作废申用',
  'expense.approve': '确认超门槛的报销',
  'expense.export': '导出报销明细与每日平账',
  'request.create': '提部门采购需求单（只限本部门）',
  'request.review': '审核需求单、转采购单',
  'request.stock': '需求单核库（有货的转领用、提议替代品）',
  'approval.act': '审批中心：审批（按审批规则）、批量同意、设自己的代理人',
  'approval.rules': '审批中心：维护审批规则、给别人设代理人',
  'contract.read': '合同：查看台账、详情、审查意见与扫描件',
  'contract.manage': '合同：起草、提交、签署、用印申请、归档、变更、终止',
  'payment.request': '付款：发起付款申请、修改与撤回',
  'budget.manage': '设定费用预算（部门 × 费用科目的月度额度）',
  'invoice.manage': '管理进项发票（台账里登记、标认证、上传照片、作废）',
  'invoice.issue': '开票：处理客人的开票申请（登记已开、交给服务商开、驳回、作废）',
  'ar.read': '应收与挂账：看协议单位、挂账、回款、平台回款与账龄',
  'ar.manage': '应收与挂账：维护协议单位、登记与冲销回款',
  'asset.read': '资产与易耗：看资产卡片与盘点',
  'linen.read': '布草洗涤：看布草数量、单据与洗涤费对账',
  'linen.manage': '布草洗涤：维护品类，开送洗、收回、新增、报废单',
  'costcard.dining': '成本卡：餐饮板块（建单算成本、当日汇总一键出单、历史记录）',
  'costcard.ent': '成本卡：娱乐板块（建单算成本、当日汇总一键出单、历史记录）',
  'costcard.kangmei': '成本卡：康美板块（建单算成本、当日汇总一键出单、历史记录）',
  'costcard.daily': '成本卡：每日用品板块（建单算成本、当日汇总一键出单、历史记录）',
  'costcard.price': '成本卡：填单换价（新增、删除原料，改采购价）、看价格浮动',
  'costcard.all': '成本卡：管理者（四个板块都能建单、看汇总与历史，删别人建的卡，也能填单换价）',
  'gift.read': '签赠：看签赠台账（明细、按授权人、按个人、占比）',
  'gift.issue': '签赠：给会员发放签赠券（要选授权人）',
  'gift.authorize': '签赠：能被选作签赠的授权人',
  'gift.manage': '签赠：维护签赠知识库（签赠券类型）与配置',
  'asset.manage': '资产与易耗：建卡、调拨、改状态、报废、扫码盘点',
  'auth.overLimit': '当场授权超过单笔上限的充值 / 消费',
  'auth.memberRefund': '当场授权退储值',
  'auth.memberPhone': '当场授权改会员手机号',
  'auth.vipOverride': '当场授权散客或低等级会员使用 VIP 柜',
  'auth.discount': '当场授权优惠 / 免单、降低票种与免票',
  'staff.manage': '管理员工账号',
  'staff.dept': '管理本部门员工账号（新建、编辑、停用本部门的员工岗位）',
  'hr.org': '组织架构与员工档案：部门上级与主管、工号、手机号、入职与离职',
  'hr.importCrossDept': '跨部门批量开通员工账号：批量导入其他部门员工档案与账号（不含部门负责人、总经办、总裁与技术支持部）',
  'hr.attendance': '考勤管理：班次、打卡点、考勤组、排班与考勤统计',
  'hr.attendanceDept': '查看本部门员工的排班与考勤',
  'oa.templates': '办公审批的模板设置：审批人、条件加签、抄送',
  'oa.templateCreate': '新建办公审批模板，编辑自己建的与被指定的模板',
  'oa.all': '全部办公审批单：查询、催办、导出与看板',
  'payroll.manage': '工资条：模板、制表、发放、签收跟踪与薪资审计',
  'training.manage': '员工培训：文件夹、上传与换版本、下架、查看谁看过（看得到全部文件夹）',
  'academy.manage': '学堂：课程、学习地图、题库、指派、内置课件包与全员学习数据',
  'academy.coach': '学堂带教：给本部门员工签实操考核、看本部门待签的实操',
  'oa.announce': '公司公告：发布、编辑、置顶、撤回公司与部门公告，查看已读名单',
  'gf.roles': '业财法审批：角色映射（财务审核人、财总、CFO、法务、CEO、董事长等配给真实账号）',
  'catalog.manage': '管理充值套餐与消费项目',
  'technician.manage': '维护技师名册',
  'technician.dispatch': '钟房派钟、上下钟、加钟、退钟、上牌',
  'technician.voidLate': '超时退技师：退钟、取消派钟超过本人更正时限也能直接退',
  'technician.phone': '看技师电话：技师管理、钟房里看技师的完整手机号（每次查看记审计）',
  'technician.announce': '上钟播报：看排位、手动叫号、由本机播报',
  'technician.board': '技师上钟轮播：只读大屏，看谁在上钟、上什么、排在哪',
  'technician.pool': '泡池：刷手牌、刷工牌派钟（助浴的项目，还要有「前台操作」）、上钟、下钟（给没有「钟房派钟」的岗位用，如男宾部、女宾部）',
  'technician.performance': '技师提成绩效：按岗位与提成板块看提成、上钟数、扩钟并导出；开关「班次结束自动下牌」',
  'technician.roomTerminal': '包房技师终端：技师房里的平板，到房上钟、加钟、暂停计时、呼叫服务、提交换技师等申请（只能操作这台设备绑定的那间房）',
  'dining.order': '餐饮点单、催单、上菜',
  'dining.ledger': '餐饮台账：全店每道菜的明细、金额、退菜，导出',
  'dining.kitchen': '厨房出品屏：开始做、出餐、沽清',
  'emenu.view': '打开平板点餐（电子菜单；下单要服务员输点单密码）',
  'emenu.manage': '维护电子菜单（分类、版面、菜品图文、设置）',
  'dining.settings': '餐饮设置：档口与出单打印机、传菜单、出品与桌台运营项、平板点餐开关与下单密码、自助餐区、忌口选项（不含服务费、退菜上限、餐费）',
  'room.operate': '客房入住、续住、换房、退房、押金、夜审',
  'booking.manage': '预约派对房、客房：新建、确认、改时间、到店、取消、记爽约',
  'booking.technician': '预约技师：新建、确认、改时间、到店、取消、记爽约',
  'room.housekeep': '客房打扫、维修（房态）',
  'room.arrange': '项目安排：几位客人一张表一次出单、单房开房、排队等房（给没有「钟房派钟」的岗位用，如康美部；无需前台挂账权限）',
  'room.map': '看平面图（康美养生、休闲娱乐的房间平面图，只看）',
  'room.session':
    '房内项目操作：查看完整房内明细，加钟、换技师、加项目、换项目、上钟、下钟、退项目、房态补单、切换过夜及补传留夜确认单，以及房内消费明细、打消费单、零售杂项与开瓶费（限房态页，不含发卡台与通用钟房）',
  'room.dispatch': '房间调度：康美养生的退房、换房、撤房、并房、开始与撤销计费、改房态、派清房查房、房态记录与安排休息/虫洞（给没有「钟房派钟」的岗位用，如康美部；免房费在前厅收银台办）',
  'location.view': '看实时位置（平面图上的在场人员与轨迹）',
  'location.report': '上报位置（模拟刷卡、设备桥）',
  'guide.view': '看对客导览（区域导览图、门店大屏轮播）',
  'device.view': '看设备状态（一屏看全部设备、终端上报）',
  'device.test': '测试打印（打印机、标签机）',
  'device.manage': '维护设备（登记、按采购清单导入、启用停用）',
  'print.network': '打印单据到小票机（结账单、退款单、交班表、日结单；断网时排队，恢复后补打）',
  'mp.content': '维护小程序内容（门店信息、首页轮播、项目介绍、开关）',
  'mp.support': '接待小程序在线咨询、回复消息和处理留言工单',
  'mp.unbind': '解绑会员的微信（换手机号、换微信）',
  'mp.recharge': '小程序线上充值：设置，处理已付款没能自动入账的单子',
  'mp.coupon': '小程序领券中心：哪些券可领、每人限领几张、停领',
  'mp.reminder': '小程序到期提醒：开关、订阅消息模板',
  'mp.invite': '小程序邀请好友：开关、看邀请记录',
  'mp.food': '小程序扫码点餐：开关、可点的菜、打印桌码、看点单记录',
  'mp.booking': '小程序预约：开关、可约的项目与房间、看小程序的预约',
  'settings.manage': '修改经营规则设置',
  'positions.manage': '岗位权限：按岗位调整权限',
  'audit.read': '查看操作审计',
  'report.executive': '看经营总览（任选时段、环比）',
  'report.members': '看会员总览（储值、新增、活跃、等级）',
  'report.technicians': '看技师业绩（钟数、点钟 / 轮钟、金额）',
  'report.commission': '看技师提成与导出提成明细',
  'kangmeiSales.read': '康美出单统计：看康美部员工出单项目数、金额、提成明细并导出（仅部门负责人及以上）',
  'kangmeiSales.config': '康美出单提成规则：配置与发布指定项目、价格区间、出单量阶梯及组合提成比例',
  'marketing.cost': '营销成本测算（券、赠金、会员折扣的实核成本；有财务职责的账号不生效）',
  'studio.edit': 'UI 工作台：改版面草稿、传素材、预览',
  'studio.publish': 'UI 工作台：发布、回滚版面（平板马上换成新样子）',
  'frontdesk.blacklist': '维护黑名单（加入、解除、看清单）',
  'group.manage': '团队预订：管家套餐与团队预订的新建、修改、导入、取消（发卡台按预订发牌用「接待发牌」）',
  'auth.checkinRisk': '当场授权未结离店的会员发牌、超时加收；客人待处理点「已处理」、取消超时提醒；找回、解锁手牌',
  'dining.returnTable': '包房返台补低消（已结账的返台还要「反结账」）；点了菜以后换台、改人数会让低消少补的也要它',
  'auth.companyCharge': '当场授权结账时「公司承担」（客人身体不适、招待等）',
  'dining.orderRestaurant': '点单：在餐厅下单',
  'dining.orderWater': '点单：在水吧下单',
  'dining.orderFruit': '点单：在果吧下单',
  'dining.orderRestaurantDrinks': '点单：在餐厅下单（仅酒水）',
  'dish.restaurant': '菜品管理：维护餐厅的菜品（新增、编辑、上下架、做法、加料、套餐）',
  'dish.water': '菜品管理：维护水吧的菜品（新增、编辑、上下架、做法、加料、套餐）',
  'dish.fruit': '菜品管理：维护果吧的菜品（新增、编辑、上下架、做法、加料、套餐）',
  'dish.price': '菜品管理：定价与改价（还要有那个出品口的维护权限；每次改价留记录）',
  'dish.import': '菜品管理：导出、上传《菜品SKU》表（核对、确认生效、退回上一份）',
  'dining.voidRestaurant': '退菜：餐厅的菜',
  'dining.voidWater': '退菜：水吧的菜',
  'dining.voidFruit': '退菜：果吧的菜',
  'dining.voidRestaurantDrinks': '退菜：餐厅酒水（不含餐品）',
};

export const PERMISSION_GROUPS: { title: string; items: Permission[] }[] = [
  { title: '客户部', items: ['customer.read', 'customer.operate', 'customer.manage'] },
  { title: '管家部', items: ['concierge.read', 'concierge.operate', 'concierge.manage', 'concierge.export'] },
  {
    title: '会员与储值',
    items: [
      'member.read',
      'member.write',
      'recharge.create',
      'recharge.customBonus',
      'consume.create',
      'consume.customAmount',
      'consume.reverse',
      'ledger.readToday',
      'ledger.readHistory',
      'ledger.export',
      'settlement.close',
      'wallet.opening',
    ],
  },
  {
    title: '前台手牌与账单',
    items: [
      'frontdesk.read',
      'frontdesk.operate',
      'frontdesk.correct',
      'frontdesk.tags',
      'frontdesk.lockers',
      'frontdesk.checkout',
      'frontdesk.checkoutVoid',
      'frontdesk.refund',
      'frontdesk.onAccount',
      'frontdesk.backfill',
      'frontdesk.supplement',
      'frontdesk.complaints',
      'group.manage',
      'technician.dispatch',
      'technician.voidLate',
      'technician.phone',
      'technician.announce',
      'technician.board',
      'technician.pool',
      'technician.performance',
      'technician.roomTerminal',
      'dining.order',
      'dining.ledger',
      'dining.kitchen',
      'dining.returnTable',
      'emenu.view',
      'room.operate',
      'room.housekeep',
      'room.arrange',
      'room.map',
      'room.dispatch',
      'room.session',
      'booking.manage',
      'booking.technician',
      'platform.redeem',
      'platform.void',
      'platform.settle',
      'location.view',
      'location.report',
      'guide.view',
    ],
  },
  {
    title: '会员体系',
    items: [
      'member.rules',
      'member.adjust',
      'member.retention',
      'member.lookup',
      'benefit.publish',
      'benefit.use',
      'member.refund',
      'memberRefund.review',
      'memberRefund.approve',
      'member.status',
      'member.phone',
      'member.merge',
      'countcard.sell',
      'countcard.refund',
      'member.card',
    ],
  },
  { title: '券与会员权益', items: ['coupon.manage', 'coupon.issue', 'coupon.void'] },
  { title: '签赠', items: ['gift.read', 'gift.issue', 'gift.authorize', 'gift.manage'] },
  { title: '设备', items: ['device.view', 'device.test', 'device.manage', 'print.network'] },
  { title: '微信小程序', items: ['mp.content', 'mp.support', 'mp.unbind', 'mp.recharge', 'mp.coupon', 'mp.reminder', 'mp.invite', 'mp.food', 'mp.booking'] },
  {
    title: 'ERP（库存、采购、货款、费用、营业数据）',
    items: [
      'inventory.read',
      'inventory.cost',
      'deptCost.read',
      'inventory.operate',
      'inventory.receiptPrice',
      'inventory.master',
      'inventory.category',
      'inventory.department',
      'purchase.manage',
      'purchase.rules',
      'supplierReturn.create',
      'supplierReturn.answer',
      'payable.read',
      'payable.manage',
      'inventory.approve',
      'inventory.void',
      'inventory.export',
      'deptStock.operate',
      'deptStock.audit',
      'expense.read',
      'expense.manage',
      'petty.manage',
      'petty.use',
      'expense.approve',
      'finance.void',
      'expense.export',
      'request.create',
      'request.review',
      'request.stock',
      'erp.revenue',
      'approval.act',
      'approval.rules',
      'contract.read',
      'contract.manage',
      'payment.request',
      'budget.manage',
      'invoice.manage',
      'invoice.issue',
      'ar.read',
      'ar.manage',
      'asset.read',
      'asset.manage',
      'linen.read',
      'linen.manage',
      'costcard.dining',
      'costcard.ent',
      'costcard.kangmei',
      'costcard.daily',
      'costcard.price',
      'costcard.all',
    ],
  },
  {
    title: '员工工作台',
    items: [
      'canteen.manage',
      'canteen.menu',
      'canteen.checkin',
      'canteen.mailbox',
      'patrol.read',
      'patrol.manage',
      'techMobile.use',
      'techMobile.commission',
      'techMobile.manage',
      'techMobile.deviceApprove',
    ],
  },
  { title: '客服', items: ['csReview.manage'] },
  {
    title: '人事与办公',
    items: [
      'hr.org',
      'hr.importCrossDept',
      'hr.attendance',
      'hr.attendanceDept',
      'oa.templates',
      'oa.templateCreate',
      'oa.all',
      'payroll.manage',
      'training.manage',
      'academy.manage',
      'academy.coach',
      'oa.announce',
    ],
  },
  { title: '业财法审批', items: ['gf.roles'] },
  { title: '当场授权', items: ['auth.overLimit', 'auth.vipOverride', 'auth.discount', 'auth.memberRefund', 'auth.memberPhone', 'auth.companyCharge'] },
  {
    title: '数据看板',
    items: [
      'board.read',
      'board.submit',
      'board.review',
      'report.executive',
      'report.members',
      'report.technicians',
      'report.commission',
      'kangmeiSales.read',
      'kangmeiSales.config',
      'marketing.cost',
    ],
  },
  { title: '管理后台', items: ['staff.manage', 'staff.dept', 'positions.manage', 'catalog.manage', 'dining.settings', 'emenu.manage', 'technician.manage', 'settings.manage', 'audit.read'] },
  { title: 'UI 工作台', items: ['studio.edit', 'studio.publish'] },
  { title: '前台风控', items: ['frontdesk.blacklist', 'auth.checkinRisk'] },
  { title: '餐饮：按出品口下单', items: ['dining.orderRestaurant', 'dining.orderRestaurantDrinks', 'dining.orderWater', 'dining.orderFruit'] },
  { title: '菜品管理', items: ['dish.restaurant', 'dish.water', 'dish.fruit', 'dish.price', 'dish.import'] },
  { title: '餐饮：按出品口退菜', items: ['dining.voidRestaurant', 'dining.voidRestaurantDrinks', 'dining.voidWater', 'dining.voidFruit'] },
];
