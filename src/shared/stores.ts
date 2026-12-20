// 多门店与公司主体（8.0.22，docs/MULTISTORE_V8022.md）。

export const DEFAULT_STORE_ID = 1;
export const DEFAULT_ENTITY_ID = 1;

/**
 * 按店的设置键（第 4 节）：第二家店改了存 store_settings，本店照旧用 settings；门店名取门店档案。
 * 其余设置（钱包、会员、券、ERP、审批、付款……）全公司一份。
 */
export const STORE_SCOPED_SETTING_KEYS = [
  'business_day_start_hour',
  'business_hours',
  'require_open_shift',
  'shift_mode',
  'cash_drawers',
  'print_mode',
  'print_wait_minutes',
  'frontdesk_rules',
  'dining_rules',
  'emenu_rules',
  'room_rules',
  'booking_rules',
  'usage_rules',
  // 6 小时浴票 + 畅玩券（2026-12-10，docs/PLAY_PASS.md）
  'play_pass_rules',
  'technician_rules',
  'clockroom_rules',
  // 技师板块第 3 批（2026-12-16，docs/TECH_1216.md 第 7 节）：钟房提醒（接单、起钟时限与提醒，超时改派，白板、即将上班、暂离、播报）
  'clockroom_alerts',
  // 技师板块第 5 批（店主 2026-12-16，docs/TECH_1216.md 第 7 节）：对客屏技师榜单的口径（周期、权重、置顶）
  'technician_ranking',
  // 对客按摩双 APK（店主 2026-12-19）：包房按摩 / 休息按摩系统项目分类映射与解锁有效期
  'guest_massage_config',
  'location_rules',
  'guide_rules',
  'stock_usage_rules',
  // 发牌前风控的开关（8.1.15，docs/FRONTDESK_RISK_V8115.md）
  'frontdesk_risk_rules',
  // 8.2.3：客人类别、偏好字段、区域拥挤与高风险提示的阈值（docs/V8223_FRONTDESK.md）
  'frontdesk_guest_rules',
  // 8.1.15：建档表单的字段显隐、必填与实体卡押金（docs/MEMBERS_V8115.md）
  'member_form_rules',
  // 福田店整改（2026-11-26，docs/FUTIAN_1126.md）：房态中心的三个时限、房间计费、虫洞清洁时段
  'room_center_rules',
  // 8.1.41：轮班周期（班次按店分，轮班跟着按店；docs/V8141_ROTA.md）
  'technician_rotas',
  // 菜品按菜限制能点的分区（2026-12-11，dish-zones.ts）：存的是这家店的分区编号，只读本店自己的那一份、不回落到全公司的
  'dish_zone_limits',
  // 菜品 SKU 表的「其他包房」一列（店主 2026-12-14 SM4、SM27，dish-sheet.ts）：哪些菜在房态中心的房间里能点；按店存、不回落
  'dish_room_orders',
  // 菜品 SKU 表第 2 批（店主 2026-12-15 SM28「更新版本就换」，dish-locations.ts）：每道菜自己的出餐位置；有这一行 = 这家店按表点单；按店存、不回落
  'dish_locations',
] as const;

export const STORE_CODE_PATTERN = /^[A-Z0-9]{2,8}$/;

export interface StoreBrief {
  id: number;
  code: string;
  name: string;
}

export interface StoreView extends StoreBrief {
  entityId: number;
  entityName: string;
  address: string;
  phone: string;
  active: boolean;
  sortOrder: number;
  version: number;
  staffCount: number;
}

export interface EntityView {
  id: number;
  name: string;
  taxNo: string;
  addressPhone: string;
  bankName: string;
  bankAccount: string;
  active: boolean;
  version: number;
  storeCount: number;
}

/**
 * 门店之间的储值结算（docs/MULTISTORE_V8022.md 第 7 节，MD19 待确认）：会员在开卡店（第一笔充值所在的门店，
 * 没有充值的算本店）以外的门店用储值消费，开卡店收着这笔钱、别家店做了服务。时段内的储值消费计正、撤销计负。
 */
export interface StoreSettlementPair {
  /** 开卡店：收着钱的一方 */
  homeStoreId: number;
  /** 消费店：做了服务的一方 */
  spendStoreId: number;
  count: number;
  principal: number;
  bonus: number;
}

export interface StoreSettlementReport {
  from: string;
  to: string;
  stores: StoreBrief[];
  pairs: StoreSettlementPair[];
  /** 两两轧差以后：from 店应付给 to 店的本金（只列大于 0 的） */
  net: { fromStoreId: number; toStoreId: number; principal: number }[];
}
