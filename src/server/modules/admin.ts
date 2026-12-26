// 管理后台（v0.6.0）：后台首页、规则总表、岗位权限。
// 规则总表把散在各处的设置（门店与营业、储值、会员、前台、库存、岗位权限）列在一张表里：当前值、默认值、
// 是否改过、最近谁改的、去哪里改；只读，修改仍走各自的接口（每次修改都记审计）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ADMIN_PERMISSIONS, type AdminOverview, type EditablePosition, type RolePermissionMatrix, type RuleEntry, type RuleGroup } from '@shared/admin';
import { PRINT_MODE_LABELS, type PrintMode } from '@shared/tunables';
import { describeBusinessHours } from '@shared/business-date';
import { RECHARGE_SPEND_BASE_LABELS } from '@shared/spend-quota';
import { SHIFT_MODE_LABELS } from '@shared/checkout';
import { DEFAULT_FRONTDESK_RULES, type FrontdeskRules } from '@shared/frontdesk';
import { ROUND_OFF_LABELS } from '@shared/frontdesk-billing';
import { serviceFeeText } from '@shared/table-charges';
import { APPROVAL_RULE_LABELS, type ApprovalRules } from '@shared/inventory';
import { DEDUCTION_RULE_LABELS, describeHours, ROLE_LABELS } from '@shared/labels';
import { MEMBER_FORM_FIELD_LABELS, MEMBER_FORM_FIELDS } from '@shared/member-form';
import { DEFAULT_MEMBERSHIP_RULES, type MembershipRules } from '@shared/membership';
import { CALL_TYPE_LABELS, DEFAULT_TECHNICIAN_RULES } from '@shared/technicians';
import {
  AFTER_DESIGNATED_LABELS,
  AFTER_ROTATION_LABELS,
  DEFAULT_CLOCKROOM_RULES,
  DEFAULT_COMMISSION_RULES,
  describeCommissionBase,
  describePerMinute,
  isV2Commission,
  PREP_OVERDUE_LABELS,
} from '@shared/clockroom';
import { DEFAULT_DINING_RULES } from '@shared/dining';
import { DEFAULT_EMENU_RULES } from '@shared/emenu';
import { DEFAULT_ROOM_RULES } from '@shared/rooms';
import { formatYuan } from '@shared/money';
import { DEFAULT_PURCHASE_RULES, DEPT_CONFIRM_RULE_LABELS, REPLENISH_LOOKBACK_DAYS } from '@shared/purchasing';
import { DEFAULT_PAYMENT_RULES, payDaysLabel } from '@shared/payments';
import { DEFAULT_EXPENSE_RULES } from '@shared/expenses';
import { DEFAULT_CANTEEN_SETTINGS, mealWindowText } from '@shared/canteen';
import { PATROL_ROUND_DEFAULT_MINUTES } from '@shared/patrol';
import {
  ALL_PERMISSIONS,
  can,
  EDITABLE_ROLES,
  LOCKED_PERMISSIONS,
  overridesFrom,
  PERMISSION_LABELS,
  roleDefault,
  roleHas,
  ROLES,
  suggestedOf,
  type Permission,
  type PermissionOverrides,
  type Role,
} from '@shared/permissions';
import type { Db } from '../db';
import { loadPaymentRules, PAYMENT_RULES_KEY } from './payments/rules';
import { loadExpenseRules } from './expenses';
import { loadCanteenSettings } from './canteen/settings';
import { loadPatrolSettings } from './patrol/core';
import { guardAny } from '../auth/guard';
import { loadRoleOverrides } from '../auth/role-permissions';
import { applyAdjust, hasAllPermissions, isCustomPosition, POSITION_KEYS, positionLabel, type PositionOverrides } from '@shared/positions';
import { ctxOf, type Actor, type Deps } from '../lib/context';
import { badRequest } from '../lib/errors';
import { sameJson, saveRuleSetting } from '../lib/rule-settings';
import { parse } from '../lib/validate';
import { loadFrontdeskRules } from './frontdesk/common';
import { loadRiskRules, RISK_RULES_KEY } from './frontdesk/risk';
import { DEFAULT_FRONTDESK_RISK_RULES } from '@shared/frontdesk-risk';
import { loadMembershipRules } from './membership';
import { DEFAULT_APPROVAL_RULES, DEFAULT_APPROVAL_THRESHOLD_CENTS, DEFAULT_URGENT_CAP_CENTS, DEFAULT_USAGE_WINDOW_DAYS, DEFAULT_CYCLE_RULES, loadInventorySettings } from './inventory/common';
import { DEFAULT_SETTINGS, loadSettings, SETTINGS_KEYS } from './settings';
import { loadTechnicianRules } from './technicians';
import { loadClockroomRules } from './clockroom';
import { loadClockroomAlerts } from './clockroom-alerts';
import { DEFAULT_CLOCKROOM_ALERTS, describeClockroomAlerts } from '@shared/clockroom-alerts';
import { loadPurchaseRules } from './inventory/purchase-rules';
import { DEFAULT_AUTO_REPLENISH, loadAutoReplenish } from './inventory/auto-replenish';
import { loadStockUsageRules } from './stock-usage';
import { DEFAULT_STOCK_USAGE_RULES } from '@shared/stock-usage';
import { commissionSettings } from './commission';
import { loadDiningRules } from './dining';
import { loadEmenuRules } from './emenu/core';
import { loadRoomRules } from './rooms';
import { loadLocationRules } from './locations';
import { DEFAULT_LOCATION_RULES } from '@shared/locations';
import { loadUsageRules } from './usages';
import { loadBookingRules } from './bookings';
import { DEFAULT_BOOKING_RULES, type BookingRules } from '@shared/bookings';
import { DEFAULT_USAGE_RULES } from '@shared/usages';
import { loadGuideRules } from './guide';
import { DEFAULT_GUIDE_RULES } from '@shared/guide';
import { currentStoreId } from '../lib/store-context';

// 存进 jsonb 的对象键会重新排序（例如会员规则的各档），比较前按键名排好
const same = sameJson;
const onOff = (v: boolean, on: string, off: string) => (v ? on : off);
const approvals = (r: ApprovalRules) => {
  const on = (Object.keys(APPROVAL_RULE_LABELS) as (keyof ApprovalRules)[]).filter((k) => r[k]).map((k) => APPROVAL_RULE_LABELS[k]);
  return on.length ? `${on.join('、')}（盘点调整固定需要）` : '只有盘点调整需要';
};
const overrideCount = (o: Partial<Record<string, { add: unknown[]; remove: unknown[] }>>) => Object.values(o).reduce((n, x) => n + (x?.add.length ?? 0) + (x?.remove.length ?? 0), 0);

interface Meta {
  updatedAt: string | null;
  updatedBy: string | null;
}

async function settingsMeta(db: Db): Promise<Map<string, Meta>> {
  const rows = await db<{ key: string; updatedAt: string; updatedBy: string | null }[]>`
    SELECT s.key, s.updated_at, st.display_name AS updated_by FROM settings s LEFT JOIN staff st ON st.id = s.updated_by`;
  // 迁移写入、调整的初始值没有修改人，按「系统默认」显示，不列修改时间
  return new Map(rows.filter((r) => r.updatedBy).map((r) => [r.key, { updatedAt: new Date(r.updatedAt).toISOString(), updatedBy: r.updatedBy }]));
}

/**
 * 一条规则除了名字与取值以外的几项。pending 不写按「店主还没签认、先按推荐做的默认做法」；
 * defaultValue 只在默认值不按 text 说的写（功能开关的默认值写「关闭」，出厂是开着的也这样写）
 */
type RuleMore = Partial<Pick<RuleEntry, 'pending' | 'tab' | 'href' | 'hint' | 'defaultValue'>>;

/** 规则总表：各项设置的当前值与默认值；pending 为店主还没签认、先按推荐做的默认做法 */
export async function ruleCatalog(db: Db): Promise<RuleEntry[]> {
  const s = await loadSettings(db);
  const d = DEFAULT_SETTINGS;
  const fd = await loadFrontdeskRules(db);
  const inv = await loadInventorySettings(db);
  const pr = await loadPurchaseRules(db);
  const ar = await loadAutoReplenish(db);
  const sur = await loadStockUsageRules(db);
  const tech = await loadTechnicianRules(db);
  const overrides = await loadRoleOverrides(db);
  const meta = await settingsMeta(db);
  const none: Meta = { updatedAt: null, updatedBy: null };
  const k = SETTINGS_KEYS;

  const entries: RuleEntry[] = [];
  const add = (e: Omit<RuleEntry, 'isDefault' | 'updatedAt' | 'updatedBy'> & { current: unknown; dflt: unknown; metaKey: string }) => {
    const { current, dflt, metaKey, ...rest } = e;
    entries.push({ ...rest, isDefault: same(current, dflt), ...(meta.get(metaKey) ?? none) });
  };
  /**
   * 同一份设置里的几条规则：现在的值与默认值用同一个 text 说成一句话；fields 是这一条看的字段，有一个和默认不同就算改过。
   * metaKey 是这份设置在库里的键（按它找最近谁改的），不写就是这一条的 key
   */
  const sheet =
    <R extends object>(cur: R, dflt: R, base: Pick<RuleEntry, 'group' | 'section'> & RuleMore & { metaKey?: string }) =>
    (key: string, label: string, fields: (keyof R)[], text: (r: R) => string, more: RuleMore = {}) =>
      add({ key, label, pending: true, metaKey: key, value: text(cur), defaultValue: text(dflt), ...base, ...more, current: fields.map((f) => cur[f]), dflt: fields.map((f) => dflt[f]) });
  const days = (n: number | null) => (n === null ? '长期有效' : `${n} 天`);
  const pad = (n: number) => String(n).padStart(2, '0');

  // ── 门店与营业 ──
  const store = sheet(s, d, { group: 'store', section: 'rules' });
  store('store_name', '门店名称', ['storeName'], (r) => r.storeName, { pending: false });
  store('business_day_start_hour', '营业日切换时间', ['businessDayStartHour'], (r) => `每天 ${pad(r.businessDayStartHour)}:00`, { hint: '凌晨的业务记入前一个营业日' });
  store('business_hours', '营业时间', ['businessHours'], (r) => describeBusinessHours(r.businessHours), { hint: '只用于显示与提醒' });
  store('hide_pending_marks', '「待确认」标记', ['hidePendingMarks'], (r) => onOff(r.hidePendingMarks, '隐藏（店主已签认）', '显示'), { pending: false });
  // ── 储值与收款 ──
  const wallet = sheet(s, d, { group: 'wallet', section: 'rules' });
  wallet('deduction_rule', '本金与赠金的扣款顺序', ['deductionRule'], (r) => DEDUCTION_RULE_LABELS[r.deductionRule].title);
  // 储值按每笔充值分开扣、分开退（docs/WALLET_LOTS.md，CZT12）
  wallet('wallet_lots_from', '新扣款与退款规则的启用日期', ['walletLotsFrom'], (r) => r.walletLotsFrom ?? '没启用', {
    pending: false,
    hint: '到了这一天，储值按每笔充值分开扣、分开退；只有店主能改，启用以后不能改回',
  });
  wallet('max_recharge_cents', '单笔充值上限', ['maxRechargeCents'], (r) => formatYuan(r.maxRechargeCents), { pending: false, hint: '超过需店主或店总当场授权' });
  wallet('max_consume_cents', '单笔消费上限', ['maxConsumeCents'], (r) => formatYuan(r.maxConsumeCents), { pending: false, hint: '超过需店主或店总当场授权' });
  // 充值当日的储值消费比例（8.0.4 需求表 04，HY01）
  wallet('recharge_spend_pct', '充值当日的储值消费上限', ['rechargeSpendPct'], (r) => (r.rechargeSpendPct === null ? '不限' : `当天第一笔充值前的余额 + 当天充值 × ${r.rechargeSpendPct}%`), {
    hint: '超过的储值支付直接拒绝并显示剩余额度；没充值的日子不限',
  });
  // 8.3.37（PRD D3）：当天充值按什么算
  wallet('recharge_spend_base', '充值当日的消费上限按什么算', ['rechargeSpendBase'], (r) => RECHARGE_SPEND_BASE_LABELS[r.rechargeSpendBase], {
    pending: false,
    hint: '「当天充值」算实收加赠金（店主定版默认），或只算实收；收银台推荐最低充值用同一个算法',
  });
  wallet('reversal_window_hours', '撤销与反结账时限', ['reversalWindowHours'], (r) => (r.reversalWindowHours === null ? '不限' : `消费 / 结账后 ${describeHours(r.reversalWindowHours)}内`), {
    pending: false,
    hint: '超过后只有店主可以',
  });
  wallet('require_open_shift', '收款前必须先开班', ['requireOpenShift'], (r) => onOff(r.requireOpenShift, '必须先开班', '不要求'), { pending: false });
  // 交班方式（v0.7.28 ⑨，N11 待确认）
  wallet('shift_mode', '交班方式', ['shiftMode'], (r) => SHIFT_MODE_LABELS[r.shiftMode], { hint: '按钱箱交班：同一个钱箱的人在同一个班次上，交班时点这个钱箱的钱' });
  wallet(
    'cash_drawers',
    '钱箱',
    ['cashDrawers'],
    (r) =>
      r.cashDrawers
        .filter((x) => x.active)
        .map((x) => x.label)
        .join('、') || '没有启用的钱箱',
    { hint: '按钱箱交班时开班选钱箱' },
  );
  wallet('custom_bonus_valid_days', '自定义赠金有效期', ['customBonusValidDays'], (r) => days(r.customBonusValidDays), { hint: '套餐的赠金有效期在「价目与套餐」里设置' });
  // ── 会员与渠道 ──
  const channels = (list: typeof s.memberChannels) => {
    const on = list.filter((c) => c.active).map((c) => c.label);
    return `${on.join('、') || '没有启用的渠道'}${list.length > on.length ? `（另有 ${list.length - on.length} 个已停用）` : ''}`;
  };
  sheet(s, d, { group: 'members', section: 'membership', tab: 'channels' })('member_channels', '渠道来源', ['memberChannels'], (r) => channels(r.memberChannels));
  // 建档表单与实体卡押金（8.1.15，docs/MEMBERS_V8115.md；按门店）
  const form = sheet(s.memberForm, d.memberForm, { group: 'members', section: 'membership', tab: 'channels', metaKey: 'member_form_rules' });
  const formFields = ({ fields }: typeof s.memberForm) => {
    const hidden = MEMBER_FORM_FIELDS.filter((f) => !fields[f].show).map((f) => MEMBER_FORM_FIELD_LABELS[f]);
    const required = MEMBER_FORM_FIELDS.filter((f) => fields[f].required).map((f) => MEMBER_FORM_FIELD_LABELS[f]);
    return `${hidden.length ? `不显示：${hidden.join('、')}` : '选填项都显示'}；${required.length ? `必填：${required.join('、')}` : '都不必填'}`;
  };
  form('member_form_fields', '建档表单的选填项', ['fields'], formFields, { hint: '姓名、手机号（匿名卡除外）、卡类型、会员等级固定必填' });
  form('member_card_deposit', '实体卡押金', ['cardDeposit'], (r) => (r.cardDeposit ? formatYuan(r.cardDeposit) : '不收押金'), { hint: '押金是负债：不进储值、不算营业额；退卡时全额退' });
  // 会员自定义字段 8.0.4 起改成会员标签（数据，不是规则；在「会员与渠道 → 会员标签」维护），不在规则总表里
  // ── 会员体系 v2（v0.7.23，后台「会员体系 → 会员规则」）──
  const membership = sheet(await loadMembershipRules(db), DEFAULT_MEMBERSHIP_RULES, { group: 'members', section: 'membership', tab: 'rules', metaKey: 'membership_rules' });
  const ladder = (r: MembershipRules) =>
    r.grades
      .slice(1)
      .map((g, i) => `L${i + 1} ${g.name} ${formatYuan(g.thresholdCents)} / ${g.bonusBp / 100}%`)
      .join('，');
  const cycle = (r: MembershipRules) => `周期 ${r.cycleDays} 天；享阶 ${r.enjoyPct}%、尊阶（保级）${r.honorPct}%；补充期 ${r.graceDays} 天`;
  const mins = (r: MembershipRules) => `首充 ${r.firstRechargeMinCents ? formatYuan(r.firstRechargeMinCents) : '不限'}，续充 ${r.topUpMinCents ? formatYuan(r.topUpMinCents) : '不限'}`;
  membership('membership_rules.grades', '档级：门槛 / 赠送比例', ['grades'], ladder, { hint: '按滚动 365 天累计充值升档' });
  membership('membership_rules.cycle', '阶位与会籍周期', ['cycleDays', 'enjoyPct', 'honorPct', 'graceDays'], cycle);
  membership('membership_rules.minimum', '单笔最低充值', ['firstRechargeMinCents', 'topUpMinCents'], mins, { hint: '建议续充改成 1,000 或不限（M4）' });
  membership('membership_rules.reminderDays', '到期提醒', ['reminderDays'], (r) => r.reminderDays.map((x) => `${x} 天`).join('、'));
  // 生日礼提前几天到账（8.0.4，HY13）；VIP 柜 8.0.4 起归「会员权益」，不在规则总表里
  membership('membership_rules.birthdayLeadDays', '生日礼到账', ['birthdayLeadDays'], (r) => (r.birthdayLeadDays === 0 ? '生日当天' : `生日前 ${r.birthdayLeadDays} 天`), {
    hint: '发券规则的生日礼、权益清单的生日礼遇都按它',
  });
  // ── 前台与结账 ──
  const tags = sheet(fd, DEFAULT_FRONTDESK_RULES, { group: 'frontdesk', section: 'tags', pending: false, metaKey: 'frontdesk_rules' });
  tags('frontdesk_rules.selfVoidMinutes', '店员自行更正时限', ['selfVoidMinutes'], (r) => `${r.selfVoidMinutes} 分钟`, { hint: '超时或他人登记的由值班经理及以上处理' });
  tags('frontdesk_rules.lostTagFeeCents', '丢牌赔偿', ['lostTagFeeCents'], (r) => (r.lostTagFeeCents ? formatYuan(r.lostTagFeeCents) : '不收'));
  tags('frontdesk_rules.overtimeGraceMinutes', '门票跳档宽限', ['overtimeGraceMinutes'], (r) => `${r.overtimeGraceMinutes} 分钟`, { hint: '12 小时分界点之后多少分钟内不跳档' });
  const desk = sheet(fd, DEFAULT_FRONTDESK_RULES, { group: 'frontdesk', section: 'tags', tab: 'rules', pending: false, metaKey: 'frontdesk_rules' });
  // 门店需求 1205-00 / 1205-18：手牌结账的服务费与自动抹零（默认不收、不抹，待店主确认）
  desk('frontdesk_rules.serviceFeeBp', '手牌结账服务费', ['serviceFeeBp'], (r) => (r.serviceFeeBp > 0 ? serviceFeeText(r.serviceFeeBp) : '不收'), {
    pending: true,
    hint: '每位客人结账时按消费（扣掉打折）加一行服务费；桌台结账用桌台自己的服务费',
  });
  // 防并发 BK7（店主 2026-12-22）：重复下单提醒
  desk('frontdesk_rules.repeatOrderMinutes', '重复下单提醒', ['repeatOrderMinutes'], (r) => (r.repeatOrderMinutes > 0 ? `往回看 ${r.repeatOrderMinutes} 分钟` : '关'), {
    hint: '同一张手牌（一桌）几分钟内别人或另一处登录刚点过同样的，提交时先问一句，可以继续',
  });
  // 防并发 BK12（第二期）：正在操作标签
  desk('frontdesk_rules.deskPresence', '正在操作标签', ['deskPresence'], (r) => onOff(r.deskPresence, '开', '关'), {
    hint: '显示谁正在给哪张手牌（哪一桌）结账、加单；别处正在结账时加单先问一句，可以继续',
  });
  // 防并发 BK19（第三期）：先占住
  desk('frontdesk_rules.deskHold', '先占住', ['deskHold'], (r) => onOff(r.deskHold, '开', '关'), { hint: '谁先选中一间房、一张手牌就先替谁占着，别人点到时当场说、能换一个也能接手' });
  // 防并发 BK16（第二期）：没加上的单一直提醒
  desk('frontdesk_rules.unplacedReminder', '没加上的单一直提醒', ['unplacedReminder'], (r) => onOff(r.unplacedReminder, '开', '关'), {
    hint: '加项目、点单、加钟被拒绝以后，那台设备顶上一直列着，直到加上了或员工点「不用加了」',
  });
  desk('frontdesk_rules.roundOff', '手牌结账自动抹零', ['roundOff'], (r) => ROUND_OFF_LABELS[r.roundOff] ?? r.roundOff, {
    pending: true,
    hint: '扣掉会员折扣、券、优惠以后的零头自动记成优惠（自动抹零），不用授权',
  });
  // 按摩礼遇（店主 2026-12-12 至 12-13，AY15，docs/CASHIER_GIFTS.md）
  const giftText = ({ massageGift: g }: FrontdeskRules) =>
    g.enabled ? `会员每满 ${formatYuan(g.memberEvery)}、非会员每满 ${formatYuan(g.guestEvery)} 减一张裸票（按门票价：12 小时 ${g.bare12hCode ?? '自动'}、24 小时 ${g.bare24hCode ?? '自动'}）` : '不送';
  desk('frontdesk_rules.massageGift', '按摩礼遇', ['massageGift'], giftText, { pending: true, hint: '先减本牌的票，多的减同一张结账单里同行的；按摩用了次卡或券就不送' });
  // ── 技师（v0.7.0）──
  const technician = sheet(tech, DEFAULT_TECHNICIAN_RULES, { group: 'technicians', section: 'technicians', metaKey: 'technician_rules' });
  technician('technician_rules.enabled', '技师功能', ['enabled'], (r) => onOff(r.enabled, '开启（挂需要技师的项目时选技师）', '关闭（与升级前一样）'), {
    pending: false,
    defaultValue: '关闭（与升级前一样）',
  });
  technician('technician_rules.requireTechnician', '挂技师项目必须选技师', ['requireTechnician'], (r) => onOff(r.requireTechnician, '必须选', '可以暂不指定'));
  technician('technician_rules.tierByGrade', '价格跟技师等级', ['tierByGrade'], (r) => onOff(r.tierByGrade, '按技师等级取价（专业 / 资深）', '前台自选价格档'), { hint: '只有一档价格的项目不分等级' });
  technician('technician_rules.defaultCallType', '默认上钟方式', ['defaultCallType'], (r) => CALL_TYPE_LABELS[r.defaultCallType], { hint: '客人点名的改成点钟' });
  // ── 钟房与提成（v0.7.1）──
  const cr = await loadClockroomRules(db);
  const clockroom = sheet(cr, DEFAULT_CLOCKROOM_RULES, { group: 'technicians', section: 'technicians', metaKey: 'clockroom_rules' });
  clockroom('clockroom_rules.afterRotation', '轮钟排尾', ['afterRotation'], (r) => AFTER_ROTATION_LABELS[r.afterRotation]);
  clockroom('clockroom_rules.afterDesignated', '点钟后的排位', ['afterDesignated'], (r) => AFTER_DESIGNATED_LABELS[r.afterDesignated]);
  clockroom(
    'clockroom_rules.reject',
    '被退钟、取消派钟',
    ['rejectKeepsPlace', 'rejectEndAfter'],
    (r) => `${r.rejectKeepsPlace ? '回到原位' : '不回原位'}${r.rejectEndAfter ? `，连续 ${r.rejectEndAfter} 次排到队尾` : ''}`,
  );
  clockroom('clockroom_rules.backToEnd', '休息回牌', ['backToEnd'], (r) => onOff(r.backToEnd, '排到队尾', '回到原位'));
  clockroom('clockroom_rules.skipNeedsReason', '轮钟跳过排第一的技师', ['skipNeedsReason'], (r) => onOff(r.skipNeedsReason, '必须写原因（记钟房日志）', '不用写原因'));
  clockroom('clockroom_rules.askQueued', '点钟选了正忙的技师', ['askQueued'], (r) => onOff(r.askQueued, '先说前面还有几位，确认要等才排上', '直接排在后面'), { pending: false });
  clockroom('clockroom_rules.extensionAsDesignated', '加钟', ['extensionAsDesignated'], (r) => onOff(r.extensionAsDesignated, '原技师继续，记为点钟', '原技师继续，按原上钟方式'), {
    defaultValue: '原技师继续，记为点钟',
  });
  clockroom('clockroom_rules.minutes', '上钟计时', ['defaultMinutes', 'remindMinutes'], (r) => `没写时长的项目一钟 ${r.defaultMinutes} 分钟；提前 ${r.remindMinutes} 分钟提醒快到钟`);
  // 12.08 第 2 批：泡池准备期（TK12）
  const prepText = (r: typeof cr) =>
    r.prepEnabled
      ? `泡池派钟先准备 ${r.prepMinutes} 分钟${r.prepMaleMinutes !== null ? `（男宾区 ${r.prepMaleMinutes}）` : ''}${r.prepFemaleMinutes !== null ? `（女宾区 ${r.prepFemaleMinutes}）` : ''}，到岗确认才上钟；超时${PREP_OVERDUE_LABELS[r.prepOverdue]}`
      : '泡池派了就上钟（不设准备期）';
  clockroom('clockroom_rules.prep', '泡池准备期', ['prepEnabled', 'prepMinutes', 'prepMaleMinutes', 'prepFemaleMinutes', 'prepOverdue'], prepText);
  // 12.13 第 6 条：班次结束自动下牌（默认关；有「技师提成绩效」的也能在技师管理 → 技师班次开关）
  clockroom('clockroom_rules.shiftEndAutoOff', '班次结束自动下牌', ['shiftEndAutoOff'], (r) => onOff(r.shiftEndAutoOff, '自动下牌（还在钟上的下钟后下；跨进下一个班次的人工下牌）', '人工下牌'));
  clockroom(
    'clockroom_rules.singleClockMaxMinutes',
    '单双钟加钟分界',
    ['singleClockMaxMinutes'],
    (r) => `项目标了钟型的按标的；没标的 ≤ ${r.singleClockMaxMinutes} 分钟为单钟（整个加，原价原时长）、> ${r.singleClockMaxMinutes} 分钟为双钟（加单钟半价半时长 / 加双钟原价全时长）`,
    { pending: false },
  );
  // 技师板块第 3 批：钟房提醒（接单、起钟时限，超时改派，白板、即将上班、暂离、播报）
  const ca = await loadClockroomAlerts(db);
  add({
    key: 'clockroom_alerts',
    group: 'technicians',
    label: '钟房提醒',
    value: describeClockroomAlerts(ca),
    defaultValue: describeClockroomAlerts(DEFAULT_CLOCKROOM_ALERTS),
    pending: true,
    section: 'technicians',
    current: ca,
    dflt: DEFAULT_CLOCKROOM_ALERTS,
    metaKey: 'clockroom_alerts',
  });
  const cs = await commissionSettings(db);
  const commissionText = (r: typeof cs.current.rules) =>
    r.perMinute
      ? `${describePerMinute(r.perMinute, isV2Commission(r) ? r.callBonus : null)}${Object.keys(r.items).length ? `；${Object.keys(r.items).length} 个项目单独设置` : ''}`
      : `${describeCommissionBase(r.base)}${r.callBonus ? `；扩钟每钟另加 ${formatYuan(r.callBonus)}` : ''}${Object.keys(r.items).length ? `；${Object.keys(r.items).length} 个项目单独设置` : ''}`;
  entries.push({
    key: 'commission_rules',
    group: 'technicians',
    label: '技师提成',
    value: commissionText(cs.current.rules),
    defaultValue: commissionText(DEFAULT_COMMISSION_RULES),
    isDefault: same(cs.current.rules, DEFAULT_COMMISSION_RULES),
    pending: true,
    section: 'technicians',
    hint: '按结账时刻的规则版本计算，改规则不影响已结的钟',
    updatedAt: cs.current.effectiveAt,
    updatedBy: cs.current.createdByName,
  });
  // ── 餐饮（S5 第一步）──
  const dining = sheet(await loadDiningRules(db), DEFAULT_DINING_RULES, { group: 'dining', section: 'dining', metaKey: 'dining_rules' });
  dining('dining_rules.enabled', '餐饮功能', ['enabled'], (r) => onOff(r.enabled, '开启（点单、厨房出品屏、沽清）', '关闭（与升级前一样）'), { pending: false, defaultValue: '关闭（与升级前一样）' });
  dining('dining_rules.trackServed', '上菜确认', ['trackServed'], (r) => onOff(r.trackServed, '出餐后服务员点「上菜」', '出餐即算上菜'));
  dining('dining_rules.warnMinutes', '出品超时提醒', ['warnMinutes'], (r) => `下单 ${r.warnMinutes} 分钟还没出餐标红`);
  // ── 点餐系统 · 平板电子菜单（8.0.10，docs/EMENU.md）──
  const emenu = sheet(await loadEmenuRules(db), DEFAULT_EMENU_RULES, { group: 'emenu', section: 'emenu', metaKey: 'emenu_rules' });
  emenu('emenu_rules.enabled', '平板点餐', ['enabled'], (r) => onOff(r.enabled, '开启（餐桌平板翻菜单、下单）', '关闭（与升级前一样）'), { pending: false, defaultValue: '关闭（与升级前一样）' });
  emenu('emenu_rules.requirePin', '点单密码', ['requirePin'], (r) =>
    onOff(r.requirePin, '要（下单、重新提交、作废都要服务员输 6 位点单密码）', '不要（核对手牌与桌号后直接下单，经办人记平板的账号）'),
  );
  emenu('emenu_rules.textSize', '平板上字与按钮的大小', ['textSize'], (r) => (r.textSize === 'design' ? '设计稿原样' : '放大'));
  emenu('emenu_rules.avoidOptions', '忌口选项', ['avoidOptions'], (r) => r.avoidOptions.join('、') || '没有', { hint: '多选，写在这一单每道菜的口味备注上' });
  emenu('emenu_rules.serveOptions', '起菜方式', ['serveOptions'], (r) => r.serveOptions.join('、') || '没有', { hint: '单选，可以不选' });
  emenu('emenu_rules.idleMinutes', '没人动多久锁回选桌页', ['idleMinutes'], (r) => (r.idleMinutes === 0 ? '不自动锁' : `${r.idleMinutes} 分钟没人动锁回选桌页、没下单的菜按桌留在平板上`));
  // 自助餐区（餐厅第 3 批的全店开关与勾的区域；菜单配置第 2 批起是分区上的开关，MC10）：开了自助、没停用的分区
  const buffetZones = await db<{ name: string }[]>`
    SELECT name FROM dining_zones WHERE store_id = ${currentStoreId()} AND buffet AND active ORDER BY sort_order, id`;
  const [zoneMeta] = await db<{ updatedAt: string; updatedBy: string }[]>`
    SELECT z.updated_at, st.display_name AS updated_by FROM dining_zones z JOIN staff st ON st.id = z.updated_by
    WHERE z.store_id = ${currentStoreId()} ORDER BY z.updated_at DESC LIMIT 1`;
  entries.push({
    key: 'dining_zones.buffet',
    group: 'dining',
    label: '自助餐区',
    value: buffetZones.length ? `自助餐区：${buffetZones.map((z) => z.name).join('、')}` : '没有分区开自助餐',
    defaultValue: '没有分区开自助餐',
    pending: true,
    section: 'dining',
    hint: '「餐饮设置 → 分区」里开了自助的分区，桌开台就是自助桌：平板只填桌号能点、餐厅的菜不收钱、吃完清台不经收银',
    isDefault: buffetZones.length === 0,
    updatedAt: zoneMeta ? new Date(zoneMeta.updatedAt).toISOString() : null,
    updatedBy: zoneMeta?.updatedBy ?? null,
  });
  // ── 客房（S7，v0.7.4）──
  const room = sheet(await loadRoomRules(db), DEFAULT_ROOM_RULES, { group: 'rooms', section: 'rooms', tab: 'rules', metaKey: 'room_rules' });
  const clock = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
  room('room_rules.enabled', '客房功能', ['enabled'], (r) => onOff(r.enabled, '开启（房态、入住、押金、夜审）', '关闭（与升级前一样）'), { pending: false, defaultValue: '关闭（与升级前一样）' });
  room(
    'room_rules.checkout',
    '全天房退房时间',
    ['checkoutMinute', 'lateFullMinute'],
    (r) => `${clock(r.checkoutMinute)} 退房；${clock(r.checkoutMinute)}–${clock(r.lateFullMinute)} 加收半天，${clock(r.lateFullMinute)} 以后加收一晚`,
    { hint: '夜审也在加收一晚的时刻以后做' },
  );
  room('room_rules.hourlyGraceMinutes', '钟点房超时宽限', ['hourlyGraceMinutes'], (r) => `${r.hourlyGraceMinutes} 分钟`, { hint: '超过已付时段加宽限才按段补' });
  room('room_rules.defaultDeposit', '入住默认押金', ['defaultDeposit'], (r) => (r.defaultDeposit ? `默认收 ${formatYuan(r.defaultDeposit)}` : '默认不收'), {
    hint: '新版入住不收押金，到收银台用「押金」命令收；住客都有手牌、离店前在前台结清',
  });
  // ── 预约（v0.7.28 ③，N4）──
  const booking = sheet(await loadBookingRules(db), DEFAULT_BOOKING_RULES, { group: 'bookings', section: 'bookings', metaKey: 'booking_rules' });
  const windowText = (r: BookingRules) => `${r.openTime}–${r.closeTime}，每 ${r.slotMinutes} 分钟一格，最远约 ${r.maxDaysAhead} 天后`;
  const mpText = (r: BookingRules) => `每人同时最多 ${r.mpMaxOpen} 个；开始前 ${r.confirmLeadMinutes} 分钟还没确认自动取消；开始前 ${r.mpCancelLeadMinutes} 分钟以前可以自己取消`;
  const noShowText = (r: BookingRules) =>
    `过了开始 ${r.noShowMinutes} 分钟没到店记爽约；${r.noShowWindowDays} 天内爽约 ${r.noShowLimit} 次${r.noShowBanDays ? `，之后 ${r.noShowBanDays} 天不能在小程序预约` : '，不限制'}`;
  const lengthText = (r: BookingRules) =>
    `派对房等可约 ${r.spaceDurations.map((m) => `${m / 60} 小时`).join('、')}；技师项目没写时长按 ${r.defaultServiceMinutes} 分钟；客房电话预订保留到预计到店后 ${r.roomHoldMinutes} 分钟；技师预约开始前 ${r.technicianHoldMinutes} 分钟锁定技师`;
  booking('booking_rules.window', '能约的时段', ['openTime', 'closeTime', 'slotMinutes', 'maxDaysAhead'], windowText, { hint: '前台、电话、小程序都按这个时段约' });
  booking('booking_rules.mp', '小程序预约', ['mpMaxOpen', 'confirmLeadMinutes', 'mpCancelLeadMinutes'], mpText, { hint: '小程序的预约先「待确认」，前台确认' });
  booking('booking_rules.noShow', '爽约', ['noShowMinutes', 'noShowWindowDays', 'noShowLimit', 'noShowBanDays'], noShowText);
  booking('booking_rules.lengths', '时长与保留', ['spaceDurations', 'defaultServiceMinutes', 'roomHoldMinutes', 'technicianHoldMinutes'], lengthText);
  // ── 平面图收尾（v0.7.19）：开单即占用的业态 ──
  // 店主 2026-12-15（FJ1）：开单即占用的设置在后台「房间 → 规则 → 开房与计费」
  const usage = sheet(await loadUsageRules(db), DEFAULT_USAGE_RULES, { group: 'floormap', section: 'rooms', tab: 'rules', metaKey: 'usage_rules' });
  const usageText = (types: string[]) => (types.length ? `${types.join('、')}：有开着的使用单算使用中` : '没有（派对房等只显示业态）');
  usage('usage_rules.businessTypes', '开单即占用的业态', ['businessTypes'], (r) => usageText(r.businessTypes), {
    hint: '这些业态的房间不派技师，开单即「使用中」，结束、使用人结账或撤单后空闲',
  });
  const guide = sheet(await loadGuideRules(db), DEFAULT_GUIDE_RULES, { group: 'floormap', section: 'spaces', metaKey: 'guide_rules' });
  guide('guide_rules.carouselSeconds', '对客导览大屏轮播', ['carouselSeconds'], (r) => `每层停 ${r.carouselSeconds} 秒`, { hint: '门店大屏打开「对客导览 → 大屏模式」按楼层轮播' });
  // ── 第一级实时位置（RQ-004，v0.7.17）──
  const lr = await loadLocationRules(db);
  const zoneNames = new Map((await db<{ id: number; name: string }[]>`SELECT id, name FROM zones WHERE id IN ${db([lr.checkinZoneId ?? 0, lr.restZoneId ?? 0])}`).map((z) => [z.id, z.name]));
  const zoneText = (r: typeof lr) =>
    `接待区：${r.checkinZoneId ? (zoneNames.get(r.checkinZoneId) ?? '已删除的区域') : '不推导'}；技师休息区：${r.restZoneId ? (zoneNames.get(r.restZoneId) ?? '已删除的区域') : '不推导（下钟后位置不明）'}`;
  const location = sheet(lr, DEFAULT_LOCATION_RULES, { group: 'locations', section: 'spaces', tab: 'locations', metaKey: 'location_rules' });
  location('location_rules.enabled', '实时位置', ['enabled'], (r) => onOff(r.enabled, '开启（刷卡与业务动作推导客人、技师在哪）', '关闭'), {
    defaultValue: '关闭',
    hint: '关着时不推导、刷卡上报拒绝；离店照样清掉已有的位置',
  });
  location('location_rules.zones', '接待区与技师休息区', ['checkinZoneId', 'restZoneId'], zoneText, { hint: '发手牌后客人在接待区；技师上牌、下钟后在休息区' });
  // ── 库存与采购 ──
  const invd = {
    scopeName: '后勤总库',
    // 迁移 002 写入的初始口径
    priceBasis: '含税到货价（模拟口径，待确认）',
    urgentCapCents: DEFAULT_URGENT_CAP_CENTS,
    approvalRules: DEFAULT_APPROVAL_RULES,
    approvalThresholdCents: DEFAULT_APPROVAL_THRESHOLD_CENTS,
    usageWindowDays: DEFAULT_USAGE_WINDOW_DAYS,
    ...DEFAULT_CYCLE_RULES,
  };
  const inventoryBase = { group: 'inventory', section: 'rules', href: '/erp/settings/inventory' } as const;
  const inventory = sheet<typeof invd>(inv, invd, inventoryBase);
  inventory('inventory_scope_name', '库存范围', ['scopeName'], (r) => r.scopeName);
  inventory('inventory_price_basis', '价格口径', ['priceBasis'], (r) => r.priceBasis);
  sheet<typeof invd>(inv, invd, { ...inventoryBase, metaKey: 'purchase_rules' })(
    'inventory_urgent_cap_cents',
    '急采上限',
    ['urgentCapCents'],
    (r) => `每张急采单不超过 ${formatYuan(r.urgentCapCents)}`,
    { hint: '8.0.1 起由采购在「采购 → 急采」登记，按金额分级审批后仓库验收、采购补单；上限就是「采购规则」里急采分级的最高一档，在那里改' },
  );
  inventory('inventory_approval_rules', '需要负责人确认的单据', ['approvalRules'], (r) => approvals(r.approvalRules));
  inventory(
    'inventory_approval_threshold_cents',
    '免确认门槛',
    ['approvalThresholdCents'],
    (r) => (r.approvalThresholdCents > 0 ? `${formatYuan(r.approvalThresholdCents)} 以内不用负责人确认` : '全部要负责人确认'),
    { hint: '采购单、报损、退供应商、付款、期初在设为需要确认时，金额不超过门槛的提交即生效；总仓盘点调整照旧要确认' },
  );
  inventory('inventory_usage_window_days', '可用天数的用量统计', ['usageWindowDays'], (r) => `按近 ${r.usageWindowDays} 天的用量`, {
    hint: '物料设了提醒天数时，可用天数 = 结存 ÷ 这段时间的日均用量，少于提醒天数就提醒',
  });
  // 称重与盘点、对账提醒（#14、#23，v0.7.13）：存成一条 inventory_cycle_rules
  const cycles = sheet<typeof invd>(inv, invd, { ...inventoryBase, metaKey: 'inventory_cycle_rules' });
  cycles('inventory_cycle_rules.weighTolerancePct', '称重收货容差', ['weighTolerancePct'], (r) => `可以比采购单多 ${r.weighTolerancePct}%`, {
    hint: '物料设为称重的，按实际称重收货，可以比采购单这一行的订购数量多出这么多；货款按实收重量算',
  });
  cycles('inventory_cycle_rules.stocktake', '每月盘点提醒', ['stocktakeDay', 'stocktakeGraceDays'], (r) => `每月 ${r.stocktakeDay} 号起提醒，过 ${r.stocktakeGraceDays} 天没盘完标红`, {
    hint: '每个仓按「月初有结存的物料本月都在盘点单里盘到」算盘完；部门小仓的台面日耗品不用清点',
  });
  cycles(
    'inventory_cycle_rules.recon',
    '供应商对账提醒',
    ['monthlyReconDay', 'monthlyReconGraceDays', 'batchReconGraceDays'],
    (r) => `月结：每月 ${r.monthlyReconDay} 号起提醒对上个月的账，过 ${r.monthlyReconGraceDays} 天标红；按批次：收货后 ${r.batchReconGraceDays} 天标红`,
    { hint: '挂账供应商在档案里选「月结」或「按批次」；对完账在「货款 → 对账」登记' },
  );
  // 采购规则（v0.7.29 ERP 采购五项，docs/ERP_PURCHASING.md）：存成一条 purchase_rules
  const purchaseBase = { group: 'inventory', section: 'rules', href: '/erp/settings/purchase' } as const;
  const purchase = sheet(pr, DEFAULT_PURCHASE_RULES, { ...purchaseBase, metaKey: 'purchase_rules' });
  const channelText = (r: typeof pr) => r.channels.map((c) => (c.needsNote ? `${c.label}（写说明）` : c.label)).join('、');
  purchase('purchase_rules.channels', '采购途径', ['channels'], channelText, { hint: '采购单、报销单记在哪买的；供应商档案可设默认途径。在「ERP 设置 → 采购规则」里改' });
  purchase(
    'purchase_rules.quotes',
    '询价比价门槛',
    ['quoteThresholdCents', 'minQuotes'],
    (r) => (r.quoteThresholdCents > 0 ? `${formatYuan(r.quoteThresholdCents)} 及以上要询价比价，至少 ${r.minQuotes} 家报价` : '不要求询价比价'),
    { hint: '合计到门槛的采购单第一次提交时要来自已定标的询价单；只有一家报价的标单一来源、由负责人定标；补单与改版不拦' },
  );
  const replText = (r: typeof pr) =>
    `可用天数少于 ${r.reorderDays} 天（物料设了提醒天数按物料的）就建议补，补到 ${r.targetDays} 天；` +
    (r.regularUseDays > 1 ? `近 ${REPLENISH_LOOKBACK_DAYS} 天有领用的天数不到 ${r.regularUseDays} 天的看作一次性采购、不提` : '领过一次就算常用');
  purchase('purchase_rules.replenish', '补货建议', ['reorderDays', 'targetDays', 'regularUseDays'], replText, {
    hint: '只看总仓；在途（没到的采购单）算进去；按采购单位向上取整。物料档案里的补货方式是「按需采购」的不提，「常备」的一直提，「自动识别」的按领用次数与资产卡片认',
  });
  // 8.0.20（docs/ERP_V8020.md 第 2、3 节）：两个新开关在「ERP 设置」里改
  sheet(ar, DEFAULT_AUTO_REPLENISH, purchaseBase)(
    'auto_replenish',
    '自动补货',
    ['enabled', 'time'],
    (r) => (r.enabled ? `开着：每天 ${r.time} 以后按补货建议给每家供应商建一张采购单草稿（不提交）` : '关着'),
    { hint: '只给补货建议里真正建议、有供应商的行建草稿；草稿算在途、不重复建，删掉的第二天会再建——不想再提的物料在建议行点「不用备货」' },
  );
  sheet(sur, DEFAULT_STOCK_USAGE_RULES, inventoryBase)(
    'stock_usage_rules',
    '结账、出品时按用料扣库存',
    ['enabled'],
    (r) => onOff(r.enabled, '开着：进厨房 / 水吧的出品完成时扣，不进的结账时扣；没设用料的项目不扣', '关着'),
    { hint: '库存不够不拦结账与出品，欠着的列在 ERP「用料与扣料」的待扣料里，补货后自动扣；从哪个仓扣也在那里设' },
  );
  // 8.0.18 规则总表补全（docs/IA_V8017.md 第 3.3 节）：8.0.17 加的两项采购规则，付款、报销、员工食堂、安保巡场的规则原来不在总表里
  purchase('purchase_rules.deptConfirm', '部门主管确认', ['deptConfirm'], (r) => DEPT_CONFIRM_RULE_LABELS[r.deptConfirm], {
    hint: '哪些需求单要部门主管先确认，采购才能审核通过；部门没设主管、提单人就是主管、店主提的不拦',
  });
  purchase('purchase_rules.flowStall', '流程图里一个环节等了几天标红', ['flowStallDays'], (r) => `${r.flowStallDays} 天`, { hint: '采购流程图；到货按预计到货日另算' });
  // 自购店主复核（PS5）：8.2.13 是常量，之后（不改版本号）在采购规则里可改
  purchase(
    'purchase_rules.selfOwnerReview',
    '自购店主复核',
    ['selfOwnerReviewCents'],
    (r) => (r.selfOwnerReviewCents > 0 ? `合计超过 ${formatYuan(r.selfOwnerReviewCents)} 的自购，负责人之后加一级店主复核` : '每张自购都在负责人之后加一级店主复核'),
    { hint: '自购的采购单都要负责人审批、提交人不能审；审批中心给采购单配了规则的按规则。改了只管以后提交的' },
  );
  const payment = sheet(await loadPaymentRules(db), DEFAULT_PAYMENT_RULES, { group: 'erp', section: 'rules', href: '/erp/settings/payments', metaKey: PAYMENT_RULES_KEY });
  payment('payment_rules.payDays', '固定付款日', ['payDays'], (r) => payDaysLabel(r.payDays) || '没有固定付款日', {
    hint: '只是日子：新建付款申请默认取下一个付款日，流程图的付款环节按它提示',
  });
  payment('payment_rules.threeWay', '三单比对的容差', ['threeWayPctBp', 'threeWayCapCents'], (r) => `差额不超过收货金额的 ${r.threeWayPctBp / 100}% 且不超过 ${formatYuan(r.threeWayCapCents)}`, {
    hint: '采购单、收货、发票三个金额；超过的挂起、财务放行',
  });
  payment('payment_rules.contractGoods', '挂合同的货款', ['requireRequestForContractGoods'], (r) => onOff(r.requireRequestForContractGoods, '要先提付款申请', '可以直接登记付款'));
  const expense = sheet(await loadExpenseRules(db), DEFAULT_EXPENSE_RULES, { group: 'erp', section: 'rules', href: '/erp/settings/expenses', metaKey: 'expense_rules' });
  // 8.2.12（B1）：门槛以内自动确认默认关，全部报销都要审批；门槛只在打开时才有用
  expense('expense_rules.threshold', '报销要负责人确认的门槛', ['approvalThresholdCents'], (r) =>
    r.autoConfirmBelowThreshold ? `单笔超过 ${formatYuan(r.approvalThresholdCents)}` : '全部要审批（门槛以内自动确认已关）',
  );
  expense('expense_rules.overdue', '备用金多久没平账标红', ['overdueDays'], (r) => `打款后超过 ${r.overdueDays} 天`);
  // 人员与行政：员工食堂的开饭时间、安保巡场的间隔（页面在后台「人员与行政」，8.0.18）
  const canteen = sheet<Pick<typeof DEFAULT_CANTEEN_SETTINGS, 'meals'>>(await loadCanteenSettings(db), DEFAULT_CANTEEN_SETTINGS, {
    group: 'workplace',
    section: 'canteen',
    pending: false,
    metaKey: 'canteen',
  });
  canteen('canteen.meals', '开饭时间', ['meals'], (r) => r.meals.map(mealWindowText).join('、'), { hint: '员工食堂 → 设置；打卡按它算哪一餐' });
  const patrol = await loadPatrolSettings(db);
  add({
    key: 'patrol.round',
    group: 'workplace',
    label: '巡场间隔',
    value: `每 ${patrol.roundMinutes} 分钟一轮${patrol.startHour === null ? '' : `，从 ${pad(patrol.startHour)}:00 起`}`,
    defaultValue: `每 ${PATROL_ROUND_DEFAULT_MINUTES} 分钟一轮`,
    pending: false,
    section: 'patrol',
    hint: '安保巡场 → 设置；同一个场所每轮只记一次',
    current: patrol.roundMinutes,
    dflt: PATROL_ROUND_DEFAULT_MINUTES,
    metaKey: 'patrol',
  });
  // ── 可调的数值（8.0.7 A1，店主 2026-11-10：有争议的规则不要写死；后台「门店基本规则 → 可调的数值」）──
  const tun = (key: keyof typeof k, group: RuleGroup, label: string, show: (v: never) => string, hint?: string) => {
    const prop = k[key] as keyof typeof s;
    add({
      key,
      group,
      label,
      value: show(s[prop] as never),
      defaultValue: show(d[prop] as never),
      pending: true,
      section: 'rules',
      // 属于 ERP 的数值（8.0.18）在「ERP 设置 → 其他数值」里改
      ...(group === 'erp' || group === 'inventory' ? { href: '/erp/settings/tunables' } : {}),
      ...(hint ? { hint } : {}),
      current: s[prop],
      dflt: d[prop],
      metaKey: key,
    });
  };
  const n = (unit: string) => (v: number) => `${v} ${unit}`;
  tun('approval_batch_max_cents', 'erp', '批量同意：每张不超过', (v: number) => formatYuan(v), 'A5；超过的要打开单独审');
  tun('approval_batch_max', 'erp', '批量同意：一次最多', n('张'), 'A5');
  tun('approval_overdue_hours', 'erp', '审批超时', (v: number) => `当前这一级等了超过 ${v} 小时`, 'A6；超时的排在最前');
  tun('delegation_max_days', 'erp', '代理人最长', n('天'), 'A7；含首尾');
  tun('urgent_escalate_days', 'erp', '急采待补单升级', (v: number) => `收货生效后超过 ${v} 天没补采购单`, 'A10；进负责人待办');
  tun('contract_remind_days', 'erp', '合同到期提醒', (v: number) => `结束日前 ${v} 天`, 'C11');
  tun('pdf_max_mb', 'inventory', 'PDF 每份最大', n('MB'), 'CG08；签约供应商合同、收货附件、发票附件');
  tun('receipt_attachments_max', 'inventory', '每张收货单最多附件', n('份'), 'CG11');
  tun('receipt_photos_min', 'inventory', '确认收货至少验收照片', (v: number) => (v === 0 ? '可以免拍' : `${v} 张`), 'ERP V1.1 FR-07；0 = 可以免拍');
  tun('mp_food_max_quantity', 'dining', '扫码点餐一单最多', n('份'), 'N1');
  tun('mp_food_max_total_cents', 'dining', '扫码点餐一单最多金额', (v: number) => formatYuan(v), 'N1');
  tun('platform_backfill_days', 'frontdesk', '平台核销最早补到', (v: number) => `${v} 天前`, 'N6');
  tun('print_mode', 'frontdesk', '打印方式', (v: PrintMode) => PRINT_MODE_LABELS[v], '店主 2026-11-10：连接打印机由各自的电脑负责');
  tun('print_wait_minutes', 'frontdesk', '小票机断网时最多等', n('分钟'), 'N7；只在「服务器直连网口小票机」时用');
  tun('campaign_max_members', 'members', '批量发券一次最多', n('位会员'), 'HY07');
  tun('campaign_notice_days', 'members', '到账弹窗最多显示', n('天'), 'HY16');
  tun('sms_max_attempts', 'members', '短信最多试', n('次'), 'HY08');
  tun('count_card_sales', 'members', '次卡', (v: boolean) => (v ? '照常售卖' : '停售（已售的照常用、退）'), 'HY05');
  tun('finance_hides_marketing_cost', 'staff', '财务账号看营销成本', (v: boolean) => (v ? '有财务职责的看不到' : '按岗位权限给'), 'HY14');
  // 8.0.7 供应链收尾与应收（docs/ERP_V807.md 第 6 节）
  tun('supplier_approved_only', 'inventory', '采购单只能给已准入的供应商', (v: boolean) => (v ? '是（待准入、暂停的拒绝）' : '否（只提醒）'), 'V2');
  tun('license_remind_days', 'inventory', '供应商证照到期提醒', (v: number) => `到期前 ${v} 天`, 'V3');
  tun('supplier_watch_score', 'inventory', '供应商观察名单', (v: number) => `季度分数低于 ${v} 分`, 'V5；权重准时 40、合格 40、价格 20（V4）');
  tun('consumption_purposes', 'inventory', '部门耗用的用途', (v: string[]) => v.join('、'), 'V6');
  tun('slow_moving_days', 'inventory', '久未出库', (v: number) => `有结存、超过 ${v} 天没出库`, 'V7；只提醒（V8）');
  tun('acceptance_holds_payment', 'erp', '验收不合格挂起付款', (v: boolean) => (v ? '挂起，重新验收合格解除' : '不挂起'), 'V9');
  tun('recon_link_days', 'erp', '对账确认链接有效', n('天'), 'V10；供应商只能回一次');
  tun('ar_overdue_days', 'erp', '应收提醒', (v: number) => `超过 ${v} 天没回`, 'V14；协议单位挂账、平台回款');
  tun('expiry_remind_days', 'inventory', '批次快过期提醒', (v: number) => `到期前 ${v} 天`, 'V18');
  tun('wecom_weekly_push', 'erp', '每周一推企业微信', (v: boolean) => (v ? '推送（机器人地址在服务器 .env）' : '不推'), 'V19、V20；每周一 9:00');
  tun('wecom_daily_sensitive', 'erp', '每日敏感操作汇总推企业微信', (v: boolean) => (v ? '推送（同一个群机器人）' : '不推'), '8.3.33 PRD I16；营业日切换 30 分钟以后推上一个营业日的');
  // ── 岗位与权限 ──
  const changed = overrideCount(overrides.roles) + overrideCount(overrides.positions);
  add({
    key: 'role_permissions',
    group: 'staff',
    label: '岗位权限',
    value: changed ? `在默认基础上调整了 ${changed} 处` : '按默认',
    // 8.1.18：新岗位按「分部门岗位职权配置」的建议值（docs/POSITIONS_V8118.md），超级管理员可以逐项开关
    defaultValue: '按默认',
    pending: true,
    section: 'permissions',
    hint: '店主一栏固定拥有全部权限',
    current: changed,
    dflt: 0,
    metaKey: 'role_permissions',
  });
  // ── 前台风控（8.1.15，docs/FRONTDESK_RISK_V8115.md；FK2 待确认）──
  const risk = sheet(await loadRiskRules(db), DEFAULT_FRONTDESK_RISK_RULES, { group: 'frontdesk', section: 'tags', tab: 'rules', metaKey: RISK_RULES_KEY });
  risk('frontdesk_risk_rules.enabled', '发牌前风控', ['enabled'], (r) => onOff(r.enabled, '开启', '关闭'), {
    hint: '黑名单拒绝、未结离店要当场授权、当日重复到店提示、预约带出并核销；关了发牌与以前一样',
  });
  return entries;
}

/** 「最近改动」里 settings_updated 按改的是哪一条设置说 */
const SETTINGS_CHANGES: Record<string, string> = {
  frontdesk_rules: '修改了前台规则',
  frontdesk_risk_rules: '修改了发牌前风控的开关',
  vip_locker_rules: '修改了 VIP 柜设置（会员权益）',
  role_permissions: '调整了岗位权限',
  technician_rules: '修改了技师规则',
  technician_kinds: '修改了技师类型的清单',
  technician_rotas: '修改了技师的轮班周期',
  clockroom_rules: '修改了钟房与轮钟规则',
  commission_rules: '修改了技师提成规则',
  item_category_keys: '修改了项目分类的数字快捷键',
  dining_rules: '修改了餐饮规则',
  room_rules: '修改了客房规则',
  location_rules: '修改了实时位置的开关与区域',
  usage_rules: '修改了开单即占用的业态',
  play_pass_rules: '修改了畅玩券规则',
  booking_rules: '修改了预约规则',
  guide_rules: '修改了对客导览的设置',
  einvoice_rules: '修改了通联开票设置（开票内容、税率、印码、自动交）',
};

const SETTING_LABELS: Record<string, string> = {
  storeName: '门店名称',
  deductionRule: '扣款顺序',
  walletLotsFrom: '新扣款与退款规则的启用日期',
  walletRefundPolicy: '退款设置',
  businessDayStartHour: '营业日切换时间',
  maxRechargeCents: '单笔充值上限',
  maxConsumeCents: '单笔消费上限',
  rechargeSpendPct: '充值当日的储值消费上限',
  rechargeSpendBase: '充值当日的消费上限按什么算',
  countCardSales: '次卡售卖',
  reversalWindowHours: '撤销与反结账时限',
  businessHours: '营业时间',
  customBonusValidDays: '自定义赠金有效期',
  requireOpenShift: '收款前必须先开班',
  shiftMode: '交班方式',
  cashDrawers: '钱箱',
  hidePendingMarks: '「待确认」标记',
  memberChannels: '渠道来源',
  memberForm: '建档表单与实体卡押金',
};

function settingsChange(detail: Record<string, unknown>): string {
  const known = SETTINGS_CHANGES[String(detail.key)];
  if (known) return known;
  const keys = Object.keys((detail.after ?? {}) as Record<string, unknown>).map((x) => SETTING_LABELS[x] ?? x);
  return keys.length ? `修改了${keys.join('、')}` : '修改了经营规则';
}

/** 一条改动怎么说；name 是「名称」（审计里没有名称的为空） */
type ChangeText = (name: string, detail: Record<string, unknown>) => string;

/** 审计里带了一句话说明（summary）的照那一句，没带的按 text 说 */
const summed =
  (text: (name: string) => string): ChangeText =>
  (name, detail) =>
    typeof detail.summary === 'string' ? detail.summary : text(name);

/** 后台首页「最近改动」列哪些审计动作、各怎么说 */
const CHANGES: Record<string, ChangeText> = {
  settings_updated: (_name, detail) => settingsChange(detail),
  inventory_settings_updated: () => '修改了库存与采购规则',
  plan_saved: (name) => `保存了充值套餐${name}`,
  item_saved: (name) => `保存了项目${name}`,
  item_deleted: (name) => `删除了项目${name}（停用并隐藏）`,
  item_restored: (name) => `恢复了项目${name}（仍是停用）`,
  price_list_imported: () => '导入了价目表',
  price_catalog: (_name, detail) => `价目表：${String(detail.label ?? '改动')}`,
  price_sync_failed: (_name, detail) => `没同步：${String(detail.label ?? '价目表与房间、台位')}`,
  price_sync_retried: (_name, detail) => String(detail.label ?? '重新同步好了'),
  product_library: (_name, detail) => String(detail.label ?? '商品库有改动'),
  ticket_type_saved: (name) => `保存了票种${name}`,
  staff_created: (name) => `新建员工账号${name}`,
  staff_updated: (name) => `修改了员工账号${name}`,
  hand_tags_created: () => '按号段建了手牌',
  hand_tags_imported: () => '导入了柜号清单',
  opening_imported: () => '导入了期初余额',
  opening_voided: () => '作废了期初余额',
  technician_saved: summed((name) => `保存了技师${name}`),
  commission_call_confirmed: summed(() => '确认了扩钟提成'),
  technicians_imported: summed(() => '导入了技师名册'),
  items_technician_updated: () => '调整了需要技师的项目',
  kitchen_station_saved: summed(() => '保存了出品档口'),
  kitchen_pass_saved: summed(() => '保存了传菜方案'),
  dining_zone_saved: summed(() => '保存了分区'),
  dining_zone_deleted: summed(() => '删除了分区'),
  item_room_group_saved: summed(() => '保存了按摩项目分类'),
  item_room_group_deleted: summed(() => '删除了按摩项目分类'),
  item_room_group_assigned: summed(() => '调整了项目归哪个按摩项目分类'),
  dining_category_rules_saved: summed(() => '保存了分类在哪能点'),
  items_station_updated: () => '调整了菜品的出品档口',
  items_slot_updated: () => '调整了菜品的点单分类',
  room_type_saved: summed(() => '保存了房型'),
  room_saved: summed(() => '保存了房间'),
  space_saved: summed(() => '修改了空间台账'),
  space_zone_saved: summed(() => '修改了楼层或区域'),
  space_import: summed(() => '导入了空间台账'),
  training_folder_saved: summed(() => '修改了培训文件夹'),
  training_file_saved: summed(() => '修改了培训文件'),
  academy_course_saved: summed(() => '修改了学堂课程'),
  academy_path_saved: summed(() => '修改了学习地图'),
  academy_assignment_saved: summed(() => '修改了学堂指派'),
  academy_question_saved: summed(() => '修改了学堂题库'),
  academy_certificate_revoked: summed(() => '撤销了学堂证书'),
  academy_pack_imported: summed(() => '导入了学堂内置课程包'),
  academy_questions_imported: summed(() => '导入了学堂题库'),
  location_reader_saved: summed(() => '保存了刷卡点'),
  items_zone_updated: () => '调整了项目所在区域（实时位置）',
  // 8.1.15 菜品管理
  dish_saved: summed((name) => `保存了菜品${name}`),
  dish_active_set: summed(() => '菜品上架 / 下架'),
  dish_price_changed: summed((name) => `菜品${name}改价`),
  dishes_imported: summed(() => '导入了菜品'),
  dish_price_mode: summed((name) => `菜品${name}改了计价方式`),
  // 店主 2026-12-15 房间第 2 批：房型的收费方案
  room_fee_plan: summed((name) => `改了房型${name}的收费`),
  // 店主 2026-12-16 房间价格表 5d
  room_price_table: summed(() => '改了房间价格表'),
};

function describeChange(action: string, detail: Record<string, unknown>): string {
  const name = detail.name ?? detail.displayName ?? detail.username;
  return CHANGES[action]?.(name ? `「${String(name)}」` : '', detail) ?? action;
}

export async function adminOverview(db: Db, deps: Deps, actor: Actor): Promise<AdminOverview> {
  const s = await loadSettings(db);
  const [c] = await db<
    {
      staffActive: number;
      members: number;
      membersNewToday: number;
      items: number;
      plans: number;
      tickets: number;
      tagsActive: number;
      tagsLocked: number;
      tagsInactive: number;
      techniciansActive: number;
    }[]
  >`
    SELECT (SELECT count(*) FROM staff WHERE active)::int AS staff_active,
           (SELECT count(*) FROM members)::int AS members,
           (SELECT count(*) FROM members WHERE created_at >= now() - interval '1 day')::int AS members_new_today,
           (SELECT count(*) FROM service_items WHERE active)::int AS items,
           (SELECT count(*) FROM recharge_plans WHERE active)::int AS plans,
           (SELECT count(*) FROM ticket_types WHERE active)::int AS tickets,
           (SELECT count(*) FROM hand_tags WHERE active AND store_id = ${currentStoreId()})::int AS tags_active,
           (SELECT count(*) FROM hand_tags WHERE active AND locked AND store_id = ${currentStoreId()})::int AS tags_locked,
           (SELECT count(*) FROM hand_tags WHERE NOT active AND placeholder_of IS NULL AND store_id = ${currentStoreId()})::int AS tags_inactive,
           (SELECT count(*) FROM technicians WHERE active AND store_id = ${currentStoreId()})::int AS technicians_active`;
  const byRole = await db<{ role: Role; n: number }[]>`SELECT role, count(*)::int AS n FROM staff WHERE active GROUP BY role`;
  const rules = await ruleCatalog(db);
  let recentChanges: AdminOverview['recentChanges'] = null;
  if (can(actor, 'audit.read')) {
    const rows = await db<{ createdAt: string; staffName: string | null; action: string; detail: Record<string, unknown> }[]>`
      SELECT a.created_at, s.display_name AS staff_name, a.action, a.detail
      FROM audit_logs a LEFT JOIN staff s ON s.id = a.staff_id
      WHERE a.action IN ${db(Object.keys(CHANGES))} ORDER BY a.id DESC LIMIT 8`;
    recentChanges = rows.map((r) => ({ at: new Date(r.createdAt).toISOString(), staffName: r.staffName, action: r.action, summary: describeChange(r.action, r.detail ?? {}) }));
  }
  return {
    store: {
      name: s.storeName,
      instance: deps.config.instance,
      version: deps.config.version,
      commit: deps.config.commit,
      timezone: deps.config.timezone,
      businessDayStartHour: s.businessDayStartHour,
      businessHours: describeBusinessHours(s.businessHours),
    },
    counts: {
      staffActive: c!.staffActive,
      staffByRole: Object.fromEntries(byRole.map((r) => [r.role, r.n])),
      members: c!.members,
      membersNewToday: c!.membersNewToday,
      items: c!.items,
      plans: c!.plans,
      tickets: c!.tickets,
      tags: { active: c!.tagsActive, locked: c!.tagsLocked, inactive: c!.tagsInactive },
      technicians: { active: c!.techniciansActive, enabled: (await loadTechnicianRules(db)).enabled },
    },
    rules: { total: rules.length, changed: rules.filter((r) => !r.isDefault).length, pending: rules.filter((r) => r.pending && r.isDefault).length },
    recentChanges,
  };
}

export async function permissionMatrix(db: Db): Promise<RolePermissionMatrix> {
  const overrides = await loadRoleOverrides(db);
  const [meta] = await db<{ updatedAt: string; updatedBy: string | null }[]>`
    SELECT s.updated_at, st.display_name AS updated_by FROM settings s LEFT JOIN staff st ON st.id = s.updated_by WHERE s.key = 'role_permissions'`;
  const staff = await db<{ role: Role; n: number }[]>`SELECT role, count(*)::int AS n FROM staff WHERE active GROUP BY role`;
  const per = (f: (r: Role, p: Permission) => boolean) => Object.fromEntries(ROLES.map((r) => [r, ALL_PERMISSIONS.filter((p) => f(r, p))])) as Record<Role, Permission[]>;
  const posStaff = await db<{ position: string; n: number }[]>`SELECT position, count(*)::int AS n FROM staff WHERE active AND position IS NOT NULL GROUP BY position`;
  const [posMeta] = await db<{ updatedAt: string; updatedBy: string | null }[]>`
    SELECT s.updated_at, st.display_name AS updated_by FROM settings s LEFT JOIN staff st ON st.id = s.updated_by WHERE s.key = 'position_permissions'`;
  // 写在代码里的岗位（总裁、技术支持部固定全部权限，不列）+ 组织架构里新建的部门的岗位（库里有建议权限的，8.2.41）
  const positionKeys: EditablePosition[] = [...EDITABLE_POSITION_KEYS, ...Object.keys(overrides.suggested ?? {}).filter((k): k is EditablePosition => isCustomPosition(k))];
  return {
    positions: {
      overrides: overrides.positions,
      // 建议权限（回测整改 P04 起在库里，「分部门岗位职权配置」维护）
      defaults: Object.fromEntries(positionKeys.map((k) => [k, suggestedOf(k, overrides)])) as Record<EditablePosition, Permission[]>,
      effective: Object.fromEntries(positionKeys.map((k) => [k, positionPermissions(k, overrides)])) as Record<EditablePosition, Permission[]>,
      staffCount: Object.fromEntries(posStaff.map((x) => [x.position, x.n])),
      updatedAt: posMeta ? new Date(posMeta.updatedAt).toISOString() : null,
      updatedBy: posMeta?.updatedBy ?? null,
      needsPosition: Number((await db<{ n: number }[]>`SELECT count(*)::int AS n FROM staff WHERE active AND needs_position`)[0]?.n ?? 0),
    },
    overrides: overrides.roles,
    effective: per((r, p) => roleHas(r, p, overrides.roles)),
    defaults: per((r, p) => (r === 'owner' ? true : !LOCKED_PERMISSIONS.includes(p) && roleDefault(r, p))),
    updatedAt: meta ? new Date(meta.updatedAt).toISOString() : null,
    updatedBy: meta?.updatedBy ?? null,
    staffCount: Object.fromEntries(staff.map((x) => [x.role, x.n])),
  };
}

const PermissionInput = z.object({
  roles: z.partialRecord(z.enum(EDITABLE_ROLES), z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]], '有不认识的权限，请刷新页面后重试')).max(ALL_PERMISSIONS.length)),
});

/** 这个岗位按后台调整以后的权限（不含个人微调）：建议权限（库里的）± 「设立岗位」的增减 */
function positionPermissions(key: EditablePosition, overrides: Pick<PermissionOverrides, 'positions' | 'suggested'>): Permission[] {
  const set = applyAdjust(suggestedOf(key, overrides), overrides.positions[key], LOCKED_PERMISSIONS);
  return ALL_PERMISSIONS.filter((p) => set.has(p) && !LOCKED_PERMISSIONS.includes(p));
}

/** 「设立岗位」能调的岗位：写在代码里的、不是固定全部权限的（自建部门的岗位在「分部门岗位职权配置」里改） */
const EDITABLE_POSITION_KEYS = POSITION_KEYS.filter((k): k is Exclude<typeof k, 'president'> => !hasAllPermissions(k));

const PositionPermissionInput = z.object({
  positions: z.partialRecord(
    z.enum(EDITABLE_POSITION_KEYS as [EditablePosition, ...EditablePosition[]]),
    z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]], '有不认识的权限，请刷新页面后重试')).max(ALL_PERMISSIONS.length),
  ),
});

export function registerAdminRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  app.get('/api/admin/overview', { preHandler: guardAny(...ADMIN_PERMISSIONS) }, async (req) => adminOverview(sql, deps, req.actor));

  app.get('/api/admin/rules', { preHandler: guardAny('settings.manage', 'audit.read') }, async () => ruleCatalog(sql));

  app.get('/api/admin/permissions', { preHandler: guardAny('settings.manage', 'positions.manage', 'audit.read') }, async () => permissionMatrix(sql));

  // 提交各岗位应有的权限（只提交要改的岗位）；存为相对默认规则的增减，店主专属的权限不能授出
  app.put('/api/admin/permissions', { preHandler: guardAny('settings.manage', 'positions.manage') }, async (req) => {
    const { roles } = parse(PermissionInput, req.body);
    for (const [role, list] of Object.entries(roles)) {
      const locked = list?.find((p) => LOCKED_PERMISSIONS.includes(p));
      if (locked) throw badRequest(`「${PERMISSION_LABELS[locked]}」只属于店主，不能授给${ROLE_LABELS[role as Role]}`);
    }
    await saveRuleSetting(
      sql,
      'role_permissions',
      async (tx) => (await loadRoleOverrides(tx)).roles,
      (before) => {
        const target = Object.fromEntries(EDITABLE_ROLES.map((r) => [r, roles[r] ?? ALL_PERMISSIONS.filter((p) => roleHas(r, p, before))])) as Record<(typeof EDITABLE_ROLES)[number], Permission[]>;
        return overridesFrom(target);
      },
      ctxOf(req),
    );
    return permissionMatrix(sql);
  });

  // 新岗位的权限开关（8.1.18，GW8）：只提交要改的岗位，存为相对岗位模板的增减；只有超级管理员（总裁）改，店主专属的权限不能授出
  app.put('/api/admin/position-permissions', { preHandler: guardAny('settings.manage', 'positions.manage') }, async (req) => {
    const { positions } = parse(PositionPermissionInput, req.body);
    for (const [key, list] of Object.entries(positions)) {
      const locked = list?.find((p) => LOCKED_PERMISSIONS.includes(p));
      if (locked) throw badRequest(`「${PERMISSION_LABELS[locked]}」只属于总裁，不能授给${positionLabel(key as EditablePosition)}`);
    }
    let loaded!: PermissionOverrides;
    await saveRuleSetting(
      sql,
      'position_permissions',
      async (tx) => (loaded = await loadRoleOverrides(tx)).positions,
      () => {
        const after: PositionOverrides = {};
        for (const key of EDITABLE_POSITION_KEYS) {
          const want = positions[key] ?? positionPermissions(key, loaded);
          const dflt = suggestedOf(key, loaded);
          const add = ALL_PERMISSIONS.filter((p) => want.includes(p) && !dflt.includes(p));
          const remove = ALL_PERMISSIONS.filter((p) => !want.includes(p) && dflt.includes(p));
          if (add.length || remove.length) after[key] = { add, remove };
        }
        return after;
      },
      ctxOf(req),
    );
    return permissionMatrix(sql);
  });
}
