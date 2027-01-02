// 前后端共用的接口数据结构。金额字段均为整数「分」。

import type { Dictionaries } from './custom-fields';
import type { BusinessHours } from './business-date';
import type { RechargeSpendBase, SpendQuota } from './spend-quota';
import type { CategoryHotkeys, ClockKind, ItemVenueScope, PriceTier, Strength, TierPrice } from './catalog';
import type { CashDrawer, CheckoutMethod, CouponPlatform, ShiftMode } from './checkout';
import type { DeductionRule, WalletBalance } from './deduction';
import type { InstanceKind } from './instance';
import type { EntryType, PaymentMethod } from './labels';
import type { MemberTagBrief } from './member-tags';
import type { CardDepositDayTotals, MemberCardType, MemberFormRules } from './member-form';
import type { BonusLotRow, MemberChannel } from './members';
import type { MemberGradeFields, MemberGradeInfo } from './membership';
import type { Duty, Permission, Role } from './permissions';
import type { PositionKey } from './positions';
import type { Tunables } from './tunables';
import type { LotBalance } from './wallet-lots';
import type { InvoiceMark } from './sales-invoices';

export type AppEnv = 'development' | 'trial' | 'production' | 'test';

export interface ApiErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

export interface StaffBrief {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  duties: Duty[];
  mustChangePassword: boolean;
  /** 新岗位（8.1.18，docs/POSITIONS_V8118.md）；没有的是还没重新选岗的老账号或专用账号 */
  position: PositionKey | null;
  /** 老账号这一版以后第一次登录要先选新岗位（GW7） */
  needsPosition: boolean;
}

/** 经营规则（会话里带到各页面）；8.0.7 起加上「可调的数值」（Tunables，@shared/tunables） */
export interface StoreRules extends Tunables {
  /** 新扣款与退款规则的启用日期（YYYY-MM-DD，营业日）；null = 没启用 */
  walletLotsFrom: string | null;
  deductionRule: DeductionRule;
  businessDayStartHour: number;
  /** 单笔充值上限（店主 #9 默认 50 万元）；超过需要店主或店总当场授权 */
  maxRechargeCents: number;
  /** 单笔消费上限（默认 50 万元）；超过需要店主或店总当场授权 */
  maxConsumeCents: number;
  /**
   * 充值当日的储值消费比例（8.0.4 需求表 04，HY01）：会员在某个营业日充了值，这一天用储值付的钱不超过
   * 「当天第一笔充值前的余额 + 当天充值 × 这个百分比」（当天充值按 rechargeSpendBase 算）；null 为不限（默认 70）
   */
  rechargeSpendPct: number | null;
  /** 当天充值按什么算（8.3.37 PRD D3）：实收加赠金（默认）或只算实收；与比例一起管储值消费的上限与收银台的最低充值推荐 */
  rechargeSpendBase: RechargeSpendBase;
  /** 次卡售卖（8.0.4 需求表 03，HY05）：默认停售，已售的照常用、退、打印；8.0.7 起在「门店基本规则 → 可调的数值」里开关 */
  countCardSales: boolean;
  /** 撤销与反结账时限（#10，2026-10-29 签认默认 48 小时）：消费 / 结账后多少小时内可以撤销、反结账，超过后只有店主可以；null 为不限 */
  reversalWindowHours: number | null;
  /** 充值、结账、反结账前必须先开班（2026-10-29 签认，默认开）；关闭后没开班的收款不属于任何班次 */
  requireOpenShift: boolean;
  /** 交班方式（v0.7.28 ⑨，N11 待确认）：按人交班（默认）或按钱箱交班；切换后新开的班按新做法，开着的班照旧到交班为止 */
  shiftMode: ShiftMode;
  /** 钱箱清单（按钱箱交班时开班选钱箱） */
  cashDrawers: CashDrawer[];
  /** 隐藏页面上的「待确认」标记（店主签认经营规则后打开，R1.3）；只影响显示，不改任何规则 */
  hidePendingMarks: boolean;
  /** 营业时间（#4，待确认）；null 为全天 24 小时营业。只用于显示与提醒 */
  businessHours: BusinessHours | null;
  /** 自定义赠金（不按套餐）的有效期天数（#2）；null 为长期有效。套餐的有效期在套餐上设置 */
  customBonusValidDays: number | null;
  /** 会员渠道来源的可选项（v0.6.0，后台「渠道与标签」维护） */
  memberChannels: MemberChannel[];
  /** 数据字典（8.0.21，CW11）：作废、撤销、退款、报损……的快捷原因，后台「数据字典与字段」维护；原因照旧存文字，也可以手填 */
  dictionaries: Dictionaries;
  /** 建档表单的字段显隐、必填与实体卡押金（8.1.15，后台「会员体系 → 渠道与标签」，按门店） */
  memberForm: MemberFormRules;
}

export interface SessionInfo {
  netcafeEnabled?: boolean;
  netcafeDesk?: boolean;
  staff: StaffBrief;
  permissions: Permission[];
  storeName: string;
  /** 当前门店（8.0.22，docs/MULTISTORE_V8022.md 第 2 节） */
  store: import('./stores').StoreBrief;
  /** 能进的门店（最近用过的在前）；不止一家时导航栏的门店名可以点开换店 */
  stores: import('./stores').StoreBrief[];
  rules: StoreRules;
  /** 当前营业日 YYYY-MM-DD（会员业务，按营业日切换时间） */
  today: string;
  /** 门店时区的自然日（库存与采购按自然日） */
  calendarToday: string;
  timezone: string;
  env: AppEnv;
  version: string;
  /** 构建时写入的提交 SHA（可能为空） */
  commit: string;
  instance: InstanceKind;
  /** 库里存在合成演示数据 */
  hasSyntheticData: boolean;
  /** 技师功能已开启（v0.7.1：主导航的「钟房」只在开启后显示） */
  technicians: boolean;
  /** 餐饮功能已开启（主导航的「餐饮」只在开启后显示） */
  dining: boolean;
  /** 没加上的单在顶上一直提醒（防并发 BK16，前台规则里的开关）：只有点单权限的岗位读不到前台规则，跟着会话给 */
  unplacedReminder: boolean;
  /** 客房功能已开启（S7，v0.7.4：主导航的「客房」只在开启后显示） */
  rooms: boolean;
  /** 平板点餐已开启（8.0.10：自己的开关与餐饮功能都开着） */
  emenu: boolean;
  /** ERP 里能用的模块（v0.7.3：店主的模块开关与依赖算好的结果） */
  erpModules: import('./erp').ErpModuleKey[];
  /** 自己当主管的部门（部门档案，docs/DEPT_ASSETS.md 第 3.2 节）：看得到这几个部门的每月使用成本 */
  headOf: number[];
  /** 微信小程序已开启（8.0.19：没开的门店，会员详情不显示「微信小程序」一行——还绑着的例外） */
  miniProgram: boolean;
  /** 组织架构里新建的部门的名字（8.2.41）：页面上显示这些部门的岗位名用（positionLabel） */
  customDepartments: { key: string; name: string }[];
}

export interface MemberSummary extends MemberGradeFields {
  id: number;
  memberNo: string;
  name: string;
  /** 手机号；只有匿名卡可以没有（8.1.15） */
  phone: string | null;
  /** 卡类型（8.1.15）：电子卡、实体卡、匿名卡 */
  cardType: MemberCardType;
  gender: 'female' | 'male' | null;
  birthday: string | null;
  note: string;
  principalBalance: number;
  bonusBalance: number;
  status: 'active' | 'frozen';
  isSynthetic: boolean;
  createdAt: string;
  lastActivityAt: string | null;
  /** 渠道来源的编号（见 StoreRules.memberChannels）；没登记为 null */
  channel: string | null;
  /** 已合并到的会员（v0.7.26）：这份档案停用、余额已转过去；没合并为 null */
  mergedIntoId: number | null;
  /** 推荐人（8.1.15）：另一位会员；没登记为 null */
  referrerMemberId: number | null;
  /** 偏好项目（8.1.15）：一组短文字，如「足疗」「汗蒸」 */
  preferredItems: string[];
}

export interface MemberDetail extends MemberSummary {
  createdByName: string | null;
  /** 推荐人（8.1.15）：会员号与姓名 */
  referrer: { id: number; memberNo: string; name: string } | null;
  /** 押着的实体卡押金（8.1.15，收 − 退）；押金是负债，不在储值余额里 */
  cardDepositHeld: number;
  /** 会员体系 v2 的等级卡：档阶、周期消费与保级、下一档、状态变化记录（v0.7.23） */
  gradeInfo: MemberGradeInfo;
  /** 全部赠金批次（可用、已用完、已过期），最近的在前（v0.6.0） */
  bonusLotHistory: BonusLotRow[];
  /** 储值按每笔充值分批的各批余额，先花的在前（docs/WALLET_LOTS.md）；没启用时没有这一项，扣款照总额 */
  lots?: LotBalance[] | null;
  /** 有剩余的赠金批次，先到期的在前（expiresAt 为 null 表示长期有效） */
  bonusLots: { remaining: number; expiresAt: string | null }[];
  /** 从旧系统导入的期初（有效的那一笔） */
  opening: { importNo: string; docNo: string; source: string; legacyNo: string; principal: number; bonus: number; legacyRecharged: number; importedAt: string } | null;
  /** 被合并到的会员（v0.7.26，M79）：这份档案停用，余额已转过去；没合并为空 */
  mergedInto: { id: number; memberNo: string; name: string } | null;
  /** 充值当日的储值额度（8.0.4 需求表 04）：今天充了值才有，否则为空 */
  spendQuota: SpendQuota | null;
  /** 会员标签（8.0.4 需求表 05，替代原来的自定义字段） */
  tags: MemberTagBrief[];
  stats: {
    totalPaid: number;
    totalBonusGranted: number;
    rechargeCount: number;
    totalConsumed: number;
    consumeCount: number;
    reversedCount: number;
  };
}

export interface RechargePlan {
  id: number;
  name: string;
  payAmount: number;
  bonusAmount: number;
  /** 赠金有效期（天）；null 为长期有效 */
  bonusValidDays: number | null;
  note: string;
  active: boolean;
  sortOrder: number;
}

export interface ServiceItem {
  id: number;
  name: string;
  category: string;
  /** 默认档价格（标准 → 专业 → 优选中第一个提供的）；不带档位的请求按它计价 */
  price: number;
  /** 各档价格，按标准、专业、优选排序；只提供一档时只有一项 */
  prices: TierPrice[];
  durationMinutes: number | null;
  /** 钟型（12.08 第 3 批）：单钟 / 双钟；没标为 null */
  clockKind?: ClockKind | null;
  /** 泡池派钟后的准备分钟（12.08 第 2 批）：null = 按区域、门店默认 */
  prepMinutes?: number | null;
  /** 只限某一性别（如私汤木桶浴仅女宾）；null 为不限 */
  gender: 'male' | 'female' | null;
  strength: Strength | null;
  essentialOil: boolean;
  heatTherapy: boolean;
  popular: boolean;
  /** 需要技师（v0.7.0）：技师功能开启时，挂这个项目要选技师与点钟 / 轮钟 */
  technicianRequired: boolean;
  /** 不收服务费（3d-3，FJ26：开瓶费、赔偿费）：结账算服务费时不进基数；升级前的服务端没有这一项 */
  noServiceFee?: boolean;
  /** 可用房型（1206-05，room_categories.id）：与 roomSpaceIds 都空 = 不限房 */
  roomCategoryIds: number[];
  /** 按摩价目表明确指定的房型。 */
  massageRoomTypes?: string[] | null;
  /** 按摩项目分类（店主 2026-12-31 统一收口 MC1–MC5，迁移 1022 / 1194）：唯一主表 item_room_groups 的 ID、名称及场所属性 */
  roomGroupId?: number | null;
  roomGroup?: string | null;
  roomGroupVenueScope?: ItemVenueScope | null;
  roomGroupSortOrder?: number | null;
  roomGroupHotkey?: string | null;
  roomGroupGuestDisplayName?: string | null;
  roomGroupGiftEligible?: boolean;
  /** 可用房间（1206-05，spaces.id）：单独勾的房间、床位 */
  roomSpaceIds: number[];
  note: string;
  active: boolean;
  sortOrder: number;
  /** 价目表的分类（重做第一批，PC19）：落库自生效中的价目表；不是价目表来的为 null */
  catalogCategory: ItemCatalogCategory | null;
  /** 价目表的原始编号（重做第五批，点单时按名称或编号搜）；没有的为 null */
  catalogCode: string | null;
  /** 商品库的 SKU 编码（店主 2026-12-11，前台加项目也能按它搜）：只有 /api/catalog 带；还没编码的为 null */
  skuCode?: string | null;
  /** 价目表新建的（8.1.34）：名称、分类、时长、性别限定随价目表同步，后台只读；门店原有、后来对接上的为 false */
  catalogManaged?: boolean;
  /** 现在对接着价目表（总店那份，8.1.35）：取消对接以后为 false，价目表留下的分类与来源不算对接 */
  catalogLinked?: boolean;
  /** 删除了（店主 2026-12-11，消费项目与菜品管理同一个标记）：一定是停用的，消费项目默认不列，能恢复 */
  deleted?: boolean;
  /** 是菜（挂了出品档口、不要技师）：菜品理顺第 3b 批起只在「餐饮 → 菜品管理」改，消费项目不列（LS1） */
  dish?: boolean;
  /** 这一行的版本（updated_at 的微秒数，与菜品管理的 rev 同一个写法）：删除、恢复带上，别人先改过就拒绝（VERSION_CONFLICT） */
  rev?: string;
}

/** 收银项目上的价目表分类：编码 + 名称（表格原文）+ 上一级（零点菜品是餐段，其余是工作表名）+ 排序 */
export interface ItemCatalogCategory {
  code: string;
  name: string;
  group: string;
  sort: number;
}

export interface Catalog {
  plans: RechargePlan[];
  items: ServiceItem[];
  /** 分类的数字快捷键（12.08 第 3 批）：分类名 → 数字；空 = 按先后 1–9 */
  categoryKeys?: CategoryHotkeys;
}

export interface RechargeDoc {
  id: number;
  docNo: string;
  memberId: number;
  planId: number | null;
  planName: string | null;
  paidAmount: number;
  bonusAmount: number;
  paymentMethod: PaymentMethod;
  paymentRef: string;
  note: string;
  businessDate: string;
  operatorName: string;
  createdAt: string;
  /** 超过单笔上限时当场授权的店主或店总 */
  overLimitApproverName: string | null;
  /** 赠金到期时刻（那个营业日开始时作废）；没有赠金或长期有效时为 null */
  bonusExpiresAt: string | null;
  /** 渠道（v0.7.26）：前台 / 小程序线上充值（微信支付到账，不进交班） */
  channel: 'counter' | 'mp';
}

export interface ConsumptionLine {
  id: number;
  itemId: number | null;
  /** 所选价格档；手动输入金额的明细为 null */
  tier: PriceTier | null;
  name: string;
  unitPrice: number;
  quantity: number;
  amount: number;
}

export interface ReversalBrief {
  id: number;
  docNo: string;
  reason: string;
  businessDate: string;
  operatorName: string;
  createdAt: string;
}

export interface ConsumptionDoc {
  id: number;
  docNo: string;
  memberId: number;
  totalAmount: number;
  principalAmount: number;
  bonusAmount: number;
  deductionRule: DeductionRule;
  note: string;
  status: 'completed' | 'reversed';
  businessDate: string;
  operatorName: string;
  createdAt: string;
  /** 超过单笔上限时当场授权的店主或店总 */
  overLimitApproverName: string | null;
  lines: ConsumptionLine[];
  reversal: ReversalBrief | null;
  /** 前台结账用储值支付生成的消费单：只能随结账单一起反结账，不能在会员这里单独撤销 */
  checkout: { id: number; checkoutNo: string; status: 'completed' | 'voided' } | null;
}

export interface ReversalDoc {
  id: number;
  docNo: string;
  consumptionId: number;
  consumptionDocNo: string;
  memberId: number;
  principalAmount: number;
  bonusAmount: number;
  reason: string;
  businessDate: string;
  operatorName: string;
  createdAt: string;
  /** 恢复的赠金回到了已到期的批次、随即作废时的赠金过期单 */
  expiredBonus: { docNo: string; amount: number } | null;
}

interface OperationBase {
  /** true 表示这是一次重复提交，返回的是第一次已入账的结果 */
  replayed: boolean;
  balanceBefore: WalletBalance;
  balanceAfter: WalletBalance;
  member: MemberSummary;
}

export type OperationResult =
  | (OperationBase & { type: 'recharge'; recharge: RechargeDoc })
  | (OperationBase & { type: 'consume'; consumption: ConsumptionDoc })
  | (OperationBase & { type: 'reversal'; reversal: ReversalDoc; consumption: ConsumptionDoc });

/** 查回结果：abandoned 表示该编号已确认作废，原操作永远不会入账 */
export type OperationLookup = { found: false; abandoned: boolean } | ({ found: true } & OperationResult);

export interface LedgerRow {
  id: number;
  entryType: EntryType;
  docNo: string;
  memberId: number;
  memberNo: string;
  memberName: string;
  /** 没留手机号的（匿名卡，8.1.15）为 null */
  memberPhone: string | null;
  principalDelta: number;
  bonusDelta: number;
  principalAfter: number;
  bonusAfter: number;
  businessDate: string;
  createdAt: string;
  operatorName: string;
  rechargeId: number | null;
  consumptionId: number | null;
  reversalId: number | null;
  /** 赠金过期单 */
  expiryId: number | null;
  /** 期初明细（期初导入 / 期初作废） */
  openingId: number | null;
  /** 充值实收 */
  paidAmount: number | null;
  paymentMethod: PaymentMethod | null;
  /** 消费单当前状态 */
  consumptionStatus: 'completed' | 'reversed' | null;
  /** 前台结账储值支付的消费单所属结账单号（只能反结账，不能单独撤销） */
  checkoutNo: string | null;
  /** 那张结账单的编号（8.2.3：点单号打开结账明细）；不是前台结账的为 null */
  checkoutId: number | null;
  /** 消费单对应的撤销单号 / 撤销单对应的原消费单号 */
  relatedDocNo: string | null;
  /** 撤销单的原消费营业日，跨日撤销时与本行营业日不同 */
  relatedBusinessDate: string | null;
  /** 消费项目摘要 / 撤销原因 / 充值套餐 */
  summary: string;
  /** 充值行：开票到哪一步（CZT13）；没有能开的是 null，不是充值的行没有 */
  invoice?: InvoiceMark | null;
}

export interface SettlementCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

export interface SettlementAnomaly {
  kind:
    | 'reversal'
    | 'cross_day_reversal'
    | 'duplicate_blocked'
    | 'rejected'
    | 'abandoned'
    | 'balance_mismatch'
    | 'chain_break'
    | 'checkout_void'
    // R1.2：前台少收与更正（优惠 / 免单、降低票种或免票、撤销误开的牌、作废明细）
    | 'discount'
    | 'ticket_override'
    | 'visit_cancel'
    | 'line_void'
    // R1.9：按实际时间补录纸质单
    | 'backfill'
    // v0.7.20：退款单（离店后部分退款）与当天作废的退款单
    | 'refund'
    | 'refund_void'
    // 储值退回（v0.7.26）
    | 'member_refund'
    // 8.2.4：结账时公司承担（客人身体不适、招待……，当场授权）
    | 'company_charge'
    // 8.3.31（I16、D2）：门票一键降档（含撤销）、解开结账锁单
    | 'ticket_downgrade'
    | 'bill_unlock'
    // 8.3.32（I16）：门票打折 / 赠送 / 改价（含恢复原价）
    | 'ticket_discount'
    // 8.3.33（I16 敏感操作日报）：收银台的单项打折 / 赠送（含恢复原价）
    | 'line_discount'
    // CX70（店主 2026-12-07，docs/CASHIER_REVAMP.md 第 5 节）：日报加的几类，来源见 settlement-sensitive.ts
    | 'group_buy'
    | 'manual_epay'
    | 'deposit_refund'
    | 'ar_charge'
    | 'round_off'
    | 'wallet_bind'
    | 'no_dispatch'
    | 'away_overdue'
    | 'away_no_prepay'
    | 'pay_refund_back'
    | 'pay_refund_offline'
    | 'pay_tx_reuse'
    // CX75：新建的协议单位（收银台、ERP 建的都算）
    | 'ar_unit_new'
    // 收银台改版 ⑦：经理授权按手机号挂会员（CX62）、撤下会员（CX66）、会员管理页取消消费密码（CX65）
    | 'member_phone_attach'
    | 'member_detach'
    | 'member_pin_cancel'
    // 亮会员码结账 LM13：客人没带手机也没带卡，值班经理授权用储值付款
    | 'wallet_pay_grant'
    // CX23：团队负责人先离场的预授权（登记、做单、撤销）
    | 'preauth'
    // CX37：值班经理取消了一张浴票的超时提醒（写了原因）
    | 'overtime_dismiss'
    // 客人待处理点了「已处理」（店主 2026-12-27，docs/GUEST_PENDING.md）
    | 'guest_handled'
    // 房间第 3 批 3d-1（FJ41、FJ32）：撤销计费（开始计费以来挂上的房费作废）、房费换付费人（已挂没结的房费转到另一张牌）
    | 'room_fee_revoke'
    | 'room_fee_payer'
    // 同一位店员一个营业日里手填金额扣同一位会员的储值，合计超过单笔要授权的数（店主 2027-01-02，JD10）
    | 'manual_consume_split';
  at: string | null;
  docNo: string | null;
  memberName: string | null;
  /** 会员编号：给了的能点到会员页（目前只有「手填扣储值超限」给） */
  memberId?: number;
  description: string;
  amount: number | null;
  /** 经办人（CX71 日报按收银员分）；加这一项以前确认的日结快照里没有 */
  staffName?: string | null;
  /** 经办人编号：按经办人分按它分，同名的两个人不并成一个（#332）；之前的没有 */
  staffId?: number | null;
}

export interface SettlementTotals {
  recharge: {
    count: number;
    paid: number;
    bonus: number;
    byMethod: { method: PaymentMethod; count: number; amount: number }[];
    /** 其中线上（小程序，v0.7.26）：微信支付到账，不进交班；之前确认的快照没有 */
    online?: { count: number; paid: number; bonus: number };
  };
  consume: { count: number; total: number; principal: number; bonus: number; reversedCount: number };
  reversal: { count: number; principal: number; bonus: number; crossDayCount: number };
  /** 赠金到期作废（Batch 2.4c）：不是收款，也不是退款 */
  expiry: { count: number; bonus: number };
  /** 旧系统余额期初导入（Batch 2.4d，扣除当天作废的）：不是收款 */
  opening: { count: number; voidCount: number; principal: number; bonus: number };
  /**
   * 储值退回（v0.7.26，M69–M74）：退的本金（按退款方式）与扣回的赠金。不是营业额，是储值减少、钱退回去；
   * 升级之前确认的日结快照没有这一项，按 0 补齐
   */
  memberRefund: {
    count: number;
    principal: number;
    bonus: number;
    byMethod: { method: PaymentMethod; count: number; amount: number }[];
    /**
     * 其中退线上充值（小程序）的（v0.7.27）：钱从小程序的微信支付商户号退出去；auto 是交给门店系统原路退回的部分。
     * 之前确认的快照没有，按 0 补齐
     */
    online?: { count: number; amount: number; auto: number };
    /** 按每笔充值退的（docs/WALLET_LOTS.md）：剩下不退的本金转收入；没有就不带这一项 */
    converted?: number;
  };
  /** 本营业日流水的余额净变动 */
  net: WalletBalance;
  /**
   * 营业口径（Batch 3）：前台结账。当天结的计入当天，反结账计入反结账当天（负数），已确认的日结不受之后反结账影响。
   * 会员储值支付在会员口径里同时是一笔储值消费，两边由「结账储值支付 = 储值消费」核对。
   */
  business: BusinessTotals;
  /**
   * 按实际时间补录进本营业日的步骤数（R1.9：接待、挂账、结账各算一步）。不是金额口径：只补录了接待、挂账时金额不变，
   * 靠它让已确认的日结提示「有变动」
   */
  backfill: { count: number };
  /**
   * 客房押金（S7，v0.7.4）：押金是负债，不算营业额。received / refunded 是当天收、退的押金（按收款方式，现金进出钱箱）；
   * held 是当天结束时的在住押金余额。升级之前确认的日结快照没有这一项，按 0 补齐
   */
  deposits: SettlementDeposits;
  /**
   * 次卡（v0.7.28）：售卡、退卡（按方式，现金进出钱箱）、结账使用、过期作废、期初导入与当天结束时还剩的次数。
   * 升级之前确认的日结快照没有这一项，按 0 补齐
   */
  countCards: import('./count-cards').CountCardDayTotals;
  /**
   * 平台核销补录（v0.7.28）：已在平台 App 核销、没有经过前台结账的券（按核销的营业日）。不结账、不算营业额，单列；
   * 升级之前确认的日结快照没有这一项，按 0 补齐
   */
  platformRedemptions: import('./platform').PlatformDayTotals;
  /**
   * 会员卡押金（8.1.15）：押金是负债，不算营业额、不进会员储值。received / refunded 是当天收、退的（按方式，现金进出钱箱）；
   * held 是当天结束时押着的余额。升级之前确认的日结快照没有这一项，按 0 补齐
   */
  cardDeposits: CardDepositDayTotals;
}

export interface SettlementDeposits {
  received: { method: PaymentMethod; count: number; amount: number }[];
  refunded: { method: PaymentMethod; count: number; amount: number }[];
  held: number;
}

export interface BusinessTotals {
  /** 当天结账（含之后反结账的） */
  checkouts: { count: number; total: number };
  /** 当天反结账（原单可能在之前的营业日） */
  voids: { count: number; total: number };
  /** 营业额（净额）= 结账合计 − 反结账合计 */
  net: number;
  /** 消费构成（净额）：门票 / 项目与其他 */
  ticket: number;
  items: number;
  /** 结账收款按方式（净额；会员储值、团购券不是本次实收） */
  byMethod: { method: CheckoutMethod; amount: number; count: number; voidCount: number }[];
  /** 平台团购核销（净额） */
  coupons: { platform: CouponPlatform; amount: number; count: number; voidCount: number }[];
  /**
   * 当天开的退款单（v0.7.20，离店后部分退款，不含当天作废的）：合计与按退款方式。净营业额与实收都要减去它；
   * 应收、门票与项目的构成不变。升级之前确认的日结快照没有这一项，按 0 补齐
   */
  refunds: { count: number; total: number; byMethod: { method: PaymentMethod; count: number; amount: number }[] };
}

/**
 * 结账记录的合计（8.0.8，A02）：口径与日结的营业额相同（当天结账计正、当天反结账计负、当天的退款单另列）；
 * 收款时没有开班的结账（「先开班」关掉、没人开班时）单列——这几笔不在任何交班的合计里
 */
export interface CheckoutDaySummary {
  businessDate: string;
  checkouts: { count: number; total: number };
  voids: { count: number; total: number };
  refunds: { count: number; total: number };
  /** 营业额（净额）= 结账合计 − 反结账合计（与日结相同；退款单另列） */
  net: number;
  unshifted: { count: number; total: number };
}

export interface SettlementSummary extends SettlementTotals {
  /** 日结页同一快照的核对版本。仅有前台查看权限时带未归班合计。 */
  review?: { storeId: number; version: string; unshifted?: CheckoutDaySummary['unshifted'] };
  businessDate: string;
  isToday: boolean;
  isFuture: boolean;
  balances: { opening: WalletBalance; closing: WalletBalance; membersNow: WalletBalance; ledgerNow: WalletBalance };
  checks: SettlementCheck[];
  anomalies: SettlementAnomaly[];
  byStaff: {
    staffId: number;
    name: string;
    rechargeCount: number;
    rechargePaid: number;
    consumeCount: number;
    consumeTotal: number;
    reversalCount: number;
  }[];
  closed: {
    closedAt: string;
    closedByName: string;
    note: string;
    revision: number;
    /** 日结确认后数据是否又有变动 */
    changedSinceClose: boolean;
  } | null;
}

export interface StaffRecord {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  duties: Duty[];
  /** 所属部门（v0.7.8；8.1.18 起叫「领料小仓」，部门申购、本部门小仓用） */
  departmentId: number | null;
  departmentName: string | null;
  /** 新岗位（8.1.18）：部门在岗位里（positionOf(position).department） */
  position: PositionKey | null;
  /** 个人微调（相对岗位模板的增减，GW8） */
  permissionAdjust: { add: Permission[]; remove: Permission[] };
  /** 老账号还没自己选新岗位 */
  needsPosition: boolean;
  /** 自己选岗的时间（超级管理员核对后在档案里改过的为 null） */
  positionChosenAt: string | null;
  active: boolean;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  /** 点单密码哪天生成的（8.0.10，平板点餐确认下单用）；没有为 null。不含密码本身 */
  orderPinSetAt: string | null;
  /** 当前岗位与个人权限是否同时具备「餐饮点单」和「前台挂账」（平板点单密码用得上）；专用设备账号固定 false */
  canOrderPin: boolean;
  /** 当场授权的授权密码哪天生成的（8.3.29，I17）；没有为 null。不含密码本身 */
  authPinSetAt: string | null;
  /** 绑了当场授权的权限卡（8.3.29，I17）；不给芯片号 */
  hasAuthCard: boolean;
  /** 授权密码、权限卡的版本号：改的时候原样带回，对不上（别人刚改过、晚到的旧请求）就拒绝 */
  authQuickVersion: number;
  /** 员工档案的手机号、工号（8.2.41：组织里的账号用手机号当登录账号；没建过档案的为 null） */
  phone: string | null;
  empNo: string | null;
  /** 员工档案的版本（没建过档案时是 0）：在员工账号里改手机号、工号时带上 */
  profileVersion: number;
}

export interface AuditRecord {
  id: number;
  action: string;
  staffName: string | null;
  targetType: string | null;
  targetId: string | null;
  detail: Record<string, unknown>;
  ip: string | null;
  createdAt: string;
}
