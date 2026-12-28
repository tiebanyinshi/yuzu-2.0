import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessDateOf, HHMM } from '@shared/business-date';
import { CASH_DRAWER_KEY, DEFAULT_CASH_DRAWERS, MAX_CASH_DRAWERS, SHIFT_MODES, type CashDrawer } from '@shared/checkout';
import { DEDUCTION_RULES } from '@shared/deduction';
import { DEFAULT_MEMBER_CHANNELS, MAX_MEMBER_CHANNELS, MEMBER_CHANNEL_KEY, type MemberChannel } from '@shared/members';
import { DEFAULT_MEMBER_FORM_RULES, MAX_CARD_DEPOSIT, MEMBER_FORM_FIELDS, normalizeMemberFormRules } from '@shared/member-form';
import { DEFAULT_TUNABLES, PRINT_MODES, TUNABLE_LIMITS } from '@shared/tunables';
import { MAX_CONSUMPTION_PURPOSES } from '@shared/supply';
import { RECHARGE_SPEND_BASES } from '@shared/spend-quota';
import { DEFAULT_DICTIONARIES, DICTIONARY_KEYS, MAX_DICTIONARY_ITEM_LENGTH, MAX_DICTIONARY_ITEMS, mergeDictionaries } from '@shared/custom-fields';
import type { StoreRules } from '@shared/types';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import { currentStoreId, DEFAULT_STORE_ID } from '../lib/store-context';
import { readSettingRows, upsertSetting } from '../lib/store-settings';
import { badRequest, forbidden, unprocessable } from '../lib/errors';
import type { Deps } from '../lib/context';
import { cents, dateSchema, parse } from '../lib/validate';
import { DEFAULT_LOT_REFUND_POLICY, MAX_LOT_REFUND_REASONS, normalizeLotRefundPolicy, type LotRefundPolicy } from '@shared/lot-refunds';
import { PAYMENT_METHODS } from '@shared/labels';
import { guard } from '../auth/guard';
import { lockSettings, sameJson } from '../lib/rule-settings';

export interface StoreSettings extends StoreRules {
  storeName: string;
  walletRefundPolicy: LotRefundPolicy;
}

const KEY_MAP = {
  store_name: 'storeName',
  deduction_rule: 'deductionRule',
  business_day_start_hour: 'businessDayStartHour',
  max_recharge_cents: 'maxRechargeCents',
  max_consume_cents: 'maxConsumeCents',
  reversal_window_hours: 'reversalWindowHours',
  business_hours: 'businessHours',
  custom_bonus_valid_days: 'customBonusValidDays',
  require_open_shift: 'requireOpenShift',
  hide_pending_marks: 'hidePendingMarks',
  member_channels: 'memberChannels',
  shift_mode: 'shiftMode',
  cash_drawers: 'cashDrawers',
  recharge_spend_pct: 'rechargeSpendPct',
  recharge_spend_base: 'rechargeSpendBase',
  count_card_sales: 'countCardSales',
  // 8.0.7 A1：原来写死、标「待确认」的数值（@shared/tunables）
  approval_batch_max_cents: 'approvalBatchMaxCents',
  approval_batch_max: 'approvalBatchMax',
  approval_overdue_hours: 'approvalOverdueHours',
  delegation_max_days: 'delegationMaxDays',
  urgent_escalate_days: 'urgentEscalateDays',
  contract_remind_days: 'contractRemindDays',
  pdf_max_mb: 'pdfMaxMb',
  receipt_attachments_max: 'receiptAttachmentsMax',
  receipt_photos_min: 'receiptPhotosMin',
  mp_food_max_quantity: 'mpFoodMaxQuantity',
  mp_food_max_total_cents: 'mpFoodMaxTotalCents',
  platform_backfill_days: 'platformBackfillDays',
  print_mode: 'printMode',
  print_wait_minutes: 'printWaitMinutes',
  campaign_max_members: 'campaignMaxMembers',
  campaign_notice_days: 'campaignNoticeDays',
  sms_max_attempts: 'smsMaxAttempts',
  finance_hides_marketing_cost: 'financeHidesMarketingCost',
  // 8.0.7 供应链收尾与应收（docs/ERP_V807.md 第 6 节）
  supplier_approved_only: 'supplierApprovedOnly',
  license_remind_days: 'licenseRemindDays',
  supplier_watch_score: 'supplierWatchScore',
  consumption_purposes: 'consumptionPurposes',
  slow_moving_days: 'slowMovingDays',
  acceptance_holds_payment: 'acceptanceHoldsPayment',
  recon_link_days: 'reconLinkDays',
  ar_overdue_days: 'arOverdueDays',
  expiry_remind_days: 'expiryRemindDays',
  wecom_weekly_push: 'wecomWeeklyPush',
  wecom_daily_sensitive: 'wecomDailySensitive',
  daily_sensitive_notice: 'dailySensitiveNotice',
  // 8.0.21 数据字典（快捷原因，docs/FINANCE_V8021.md 第 1 节）
  dictionaries: 'dictionaries',
  // 8.1.15 建档表单的字段显隐、必填与实体卡押金（按门店，docs/MEMBERS_V8115.md）
  member_form_rules: 'memberForm',
  // 储值按每笔充值分开扣、分开退（docs/WALLET_LOTS.md 第 3 节）：启用日期（营业日，空 = 没启用），全公司一套
  wallet_lots_from: 'walletLotsFrom',
  // 退款设置（第 5 节，CZT5、CZT9、CZT18）：花掉的 / 没用完的赠金怎么算、退款原因、券、发票、原路退天数、扣回折扣、审批界限
  wallet_refund_policy: 'walletRefundPolicy',
} as const satisfies Record<string, keyof StoreSettings>;

/** 设置项在库里的键（规则总表按它找最近修改的时间与人） */
export const SETTINGS_KEYS = KEY_MAP;

// 单笔上限按店主 2026-10-27 答复（#9）默认 50 万元；营业时间默认全天；
// 撤销与反结账时限默认 48 小时、收款前必须先开班（店主 2026-10-29 签认，迁移 017 把仍是「不限」的时限改为 48 小时）
const DEFAULTS: StoreSettings = {
  storeName: '柚子 · 城市汤泉',
  deductionRule: 'principal_first',
  businessDayStartHour: 6,
  maxRechargeCents: 50_000_000,
  maxConsumeCents: 50_000_000,
  reversalWindowHours: 48,
  businessHours: null,
  customBonusValidDays: null,
  requireOpenShift: true,
  hidePendingMarks: false,
  memberChannels: DEFAULT_MEMBER_CHANNELS,
  dictionaries: DEFAULT_DICTIONARIES,
  // 交班方式（v0.7.28 ⑨，N11 待确认）：默认按人交班（现在的做法）；按钱箱交班时开班选钱箱
  shiftMode: 'person',
  cashDrawers: DEFAULT_CASH_DRAWERS,
  // 8.0.4：充值当日的储值消费不超过「充值前余额 + 当天充值 × 70%」（HY01）；次卡停售（HY05，迁移 088 也写入「关」）
  rechargeSpendPct: 70,
  // 8.3.37（PRD D3）：当天充值按实收加赠金算（店主定版默认）；只算实收是 8.3.36 以前的算法
  rechargeSpendBase: 'paid_plus_bonus',
  countCardSales: false,
  // 8.0.7 A1：与原来写死的一样（打印方式按店主 2026-11-10：默认本机打印）
  ...DEFAULT_TUNABLES,
  // 8.1.15：建档表单的选填项都显示、都不必填，实体卡押金 20 元（待确认）
  memberForm: DEFAULT_MEMBER_FORM_RULES,
  // CZT12：做好先不启用，店主在后台填日期
  walletLotsFrom: null,
  walletRefundPolicy: DEFAULT_LOT_REFUND_POLICY,
};

export const DEFAULT_SETTINGS: Readonly<StoreSettings> = DEFAULTS;

const settingKeys = Object.keys(KEY_MAP) as (keyof typeof KEY_MAP)[];

export async function loadSettingsWith(db: Db, extraKeys: string[]) {
  const rows = await readSettingRows(db, [...settingKeys, ...extraKeys]);
  const settings: Record<string, unknown> = { ...DEFAULTS };
  for (const key of settingKeys) {
    const row = rows.row(key);
    if (!row) continue;
    const prop = KEY_MAP[key];
    settings[prop] =
      prop === 'dictionaries'
        ? mergeDictionaries(row.value)
        : prop === 'memberForm'
          ? normalizeMemberFormRules(row.value)
          : prop === 'walletRefundPolicy'
            ? normalizeLotRefundPolicy(row.value)
            : row.value;
  }
  return { settings: settings as unknown as StoreSettings, rows };
}

export async function loadSettings(db: Db): Promise<StoreSettings> {
  return (await loadSettingsWith(db, [])).settings;
}

/** 某个时刻（不给就是现在）按门店的营业日切换时间算哪一天 */
export async function businessDay(db: Db, timeZone: string, at: Date = new Date()): Promise<string> {
  // 开牌、挂账、核价和结账都要在自己的事务里核对一次。只读切日时间，仍在同一条查询里按门店覆盖公司设置。
  const key = 'business_day_start_hour';
  const row = (await readSettingRows(db, [key])).row<number>(key);
  return businessDateOf(at, timeZone, row ? row.value : DEFAULTS.businessDayStartHour);
}

/** 可调的整数项（8.0.7 A1）：范围见 TUNABLE_LIMITS */
function tunableInputs() {
  const out: Record<string, z.ZodNumber> = {};
  for (const [key, l] of Object.entries(TUNABLE_LIMITS)) {
    out[key] = z
      .number({ message: `${l.label}要填数字` })
      .int(`${l.label}要是整数`)
      .min(l.min, `${l.label}不能小于 ${l.min}`)
      .max(l.max, `${l.label}不能大于 ${l.max}`);
  }
  return out as { [K in keyof typeof TUNABLE_LIMITS]: z.ZodNumber };
}

/** 建档表单里一个选填项的设置（8.1.15）；缺了哪一项整份拒绝 */
const FORM_INCOMPLETE = '建档表单的字段设置不完整，请刷新页面后重试';
const MemberFormFieldInput = z.object({ show: z.boolean('请选择显示不显示'), required: z.boolean('请选择必填不必填') }, FORM_INCOMPLETE);

/** 渠道与钱箱：一行一个，编号保存后不变 */
type KeyedItem = MemberChannel | CashDrawer;
const keyedList = (noun: '渠道' | '钱箱', key: RegExp, labelMax: number, max: number) =>
  z
    .array(
      z.object({
        /** 已有的编号；新加的不带，由服务端分配 */
        key: z.string().regex(key, `${noun}编号不正确`).nullable().optional(),
        label: z.string().trim().min(1, `请填写${noun}名称`).max(labelMax, `${noun}名称最多 ${labelMax} 个字`),
        active: z.boolean().default(true),
      }),
    )
    .max(max, `${noun}最多 ${max} 个`);

/** 退款设置：整份提交 */
const perKind = <T extends [string, ...string[]]>(values: T) => z.object({ customer: z.enum(values), store: z.enum(values) });
const wholeDays = (label: string) => z.number(`${label}要填整数`).int(`${label}要填整数`).min(1, `${label}至少 1 天`).max(3650, `${label}最多 3650 天`);
const RefundPolicyInput = z.object(
  {
    bonusUsed: perKind(['deduct', 'ignore']),
    bonusLeft: perKind(['void', 'keep']),
    reasons: z
      .array(z.object({ name: z.string().trim().min(2, '退款原因至少 2 个字').max(20, '退款原因最多 20 个字'), kind: z.enum(['customer', 'store']) }))
      .min(1, '至少要有一个退款原因')
      .max(MAX_LOT_REFUND_REASONS, `退款原因最多 ${MAX_LOT_REFUND_REASONS} 个`)
      .refine((l) => new Set(l.map((r) => r.name)).size === l.length, '退款原因重复了'),
    coupons: z.enum(['void', 'keep']),
    invoice: z.enum(['hold', 'warn']),
    routeDays: z.partialRecord(z.enum(PAYMENT_METHODS), wholeDays('能原路退的天数').nullable()),
    clawbackDays: wholeDays('扣回折扣的天数').nullable(),
    approvalLimit: cents('审批界限'),
    approvalDays: wholeDays('累计天数'),
  },
  '退款设置不完整，请刷新页面后重试',
);

const SettingsInput = z
  .object({
    storeName: z.string().trim().min(1, '请填写门店名称').max(32, '门店名称最多 32 个字'),
    deductionRule: z.enum(DEDUCTION_RULES, '扣款规则不正确'),
    businessDayStartHour: z.number().int().min(0, '营业日切换时间需在 0–12 点之间').max(12, '营业日切换时间需在 0–12 点之间'),
    maxRechargeCents: z.number().int().positive('单笔充值上限必须大于 0').max(100_000_000, '单笔充值上限最多 100 万元'),
    maxConsumeCents: z.number().int().positive('单笔消费上限必须大于 0').max(100_000_000, '单笔消费上限最多 100 万元'),
    reversalWindowHours: z
      .number()
      .int('撤销时限按整小时填写')
      .min(1, '撤销时限至少 1 小时')
      .max(24 * 90, '撤销时限最多 90 天')
      .nullable(),
    businessHours: z
      .object({ open: z.string().regex(HHMM, '开门时间格式应为 HH:MM'), close: z.string().regex(HHMM, '打烊时间格式应为 HH:MM') })
      .refine((h) => h.open !== h.close, '开门与打烊时间不能相同；全天营业请选「全天 24 小时」')
      .nullable(),
    customBonusValidDays: z.number().int('赠金有效期按整天填写').min(1, '赠金有效期至少 1 天').max(3650, '赠金有效期最多 3650 天').nullable(),
    walletLotsFrom: dateSchema('启用日期').nullable(),
    walletRefundPolicy: RefundPolicyInput,
    requireOpenShift: z.boolean('请选择是否要求先开班'),
    hidePendingMarks: z.boolean('请选择是否隐藏「待确认」标记'),
    memberChannels: keyedList('渠道', MEMBER_CHANNEL_KEY, 12, MAX_MEMBER_CHANNELS),
    shiftMode: z.enum(SHIFT_MODES, '交班方式不正确'),
    rechargeSpendPct: z.number('充值当日的消费比例请填整数').int('充值当日的消费比例请填整数').min(1, '比例至少 1%').max(100, '比例最多 100%').nullable(),
    rechargeSpendBase: z.enum(RECHARGE_SPEND_BASES, '请选择当天充值按什么算'),
    countCardSales: z.boolean('请选择是否售次卡'),
    printMode: z.enum(PRINT_MODES, '打印方式不正确'),
    financeHidesMarketingCost: z.boolean('请选择财务账号能不能看营销成本'),
    supplierApprovedOnly: z.boolean('请选择没准入的供应商能不能下采购单'),
    acceptanceHoldsPayment: z.boolean('请选择验收不合格时挂不挂起付款'),
    wecomWeeklyPush: z.boolean('请选择是否推送到企业微信'),
    wecomDailySensitive: z.boolean('请选择是否每天推送敏感操作汇总'),
    dailySensitiveNotice: z.boolean('请选择是否每天给总经办发敏感操作日报'),
    consumptionPurposes: z
      .array(z.string().trim().min(1, '耗用用途不能为空').max(12, '每个耗用用途最多 12 个字'), '耗用用途要是一组文字')
      .min(1, '至少要有一个耗用用途')
      .max(MAX_CONSUMPTION_PURPOSES, `耗用用途最多 ${MAX_CONSUMPTION_PURPOSES} 个`)
      .refine((l) => new Set(l).size === l.length, '耗用用途重复了'),
    ...tunableInputs(),
    // 数据字典（8.0.21）：只改提交上来的那几份，没提交的保持原样
    dictionaries: z.partialRecord(
      z.enum(DICTIONARY_KEYS),
      z
        .array(z.string().trim().min(1, '原因不能为空').max(MAX_DICTIONARY_ITEM_LENGTH, `每条原因最多 ${MAX_DICTIONARY_ITEM_LENGTH} 个字`), '原因要是一组文字')
        .max(MAX_DICTIONARY_ITEMS, `每份最多 ${MAX_DICTIONARY_ITEMS} 条`)
        .refine((l) => new Set(l).size === l.length, '原因重复了'),
    ),
    // 建档表单与实体卡押金（8.1.15）：整份提交；不显示的字段不会是必填
    memberForm: z
      .object({
        cardDeposit: z
          .number('实体卡押金要填数字')
          .int('实体卡押金要精确到分')
          .min(0, '实体卡押金不能为负')
          .max(MAX_CARD_DEPOSIT, `实体卡押金最多 ${MAX_CARD_DEPOSIT / 100} 元`),
        fields: z.object(Object.fromEntries(MEMBER_FORM_FIELDS.map((k) => [k, MemberFormFieldInput])) as Record<(typeof MEMBER_FORM_FIELDS)[number], typeof MemberFormFieldInput>, FORM_INCOMPLETE),
      })
      .transform(normalizeMemberFormRules),
    cashDrawers: keyedList('钱箱', CASH_DRAWER_KEY, 16, MAX_CASH_DRAWERS),
  })
  // 只提交要修改的项（各设置卡片分别保存）；没有提交的项保持原值
  .partial();

/**
 * 渠道、钱箱的保存规则：已有的不能删除（只能停用），名称不重复；新加的按顺序分配编号（渠道 c1、c2…，钱箱 k1、k2…），保存后不变
 */
function normalizeKeyed(noun: '渠道' | '钱箱', prefix: 'c' | 'k', current: readonly KeyedItem[], input: z.infer<ReturnType<typeof keyedList>>): KeyedItem[] {
  const known = new Set(current.map((c) => c.key));
  const kept = new Set(input.map((c) => c.key).filter(Boolean));
  for (const c of current) {
    if (!kept.has(c.key)) throw badRequest(`${noun}「${c.label}」不能删除，只能停用（如果是其他人刚刚改过${noun}，请刷新后再改）`);
  }
  let next = Math.max(0, ...current.map((c) => Number(c.key.slice(1))));
  const labels = new Set<string>();
  return input.map((c) => {
    const label = c.label.trim();
    if (labels.has(label)) throw badRequest(`${noun}「${label}」重复`);
    labels.add(label);
    if (c.key) {
      if (!known.has(c.key)) throw badRequest(`有未知的${noun}，请刷新页面后重试`);
      return { key: c.key, label, active: c.active };
    }
    next += 1;
    return { key: `${prefix}${next}`, label, active: c.active };
  });
}

/**
 * 改启用日期（CZT12）：只有店主能改；只能填明天或以后；到了这一天（或已经有会员分好批）就不能再改、不能清空。
 * 「今天」按门店时区的自然日：各店营业日切换时间可以不同，自然日最早到，不会有哪家店已经启用了还能改
 */
async function assertWalletLotsFrom(tx: Db, current: string | null, next: string | null, isOwner: boolean, timezone: string) {
  if (!isOwner) throw forbidden('只有店主能改新扣款与退款规则的启用日期');
  const today = businessDateOf(new Date(), timezone, 0);
  const [split] = await tx<{ ok: boolean }[]>`SELECT EXISTS (SELECT 1 FROM members WHERE wallet_lots_at IS NOT NULL) AS ok`;
  if ((current !== null && current <= today) || split!.ok) {
    throw unprocessable('WALLET_LOTS_STARTED', `新扣款与退款规则已经启用${current ? `（${current} 起）` : ''}，不能再改日期或停用`, { walletLotsFrom: current });
  }
  if (next !== null && next <= today) throw unprocessable('WALLET_LOTS_DATE', '启用日期只能填明天或以后', { today });
}

export function registerSettingsRoutes(app: FastifyInstance, { sql, config }: Deps) {
  app.get('/api/settings', { preHandler: guard('settings.manage') }, async () => loadSettings(sql));

  app.put('/api/settings', { preHandler: guard('settings.manage') }, async (req) => {
    const parsed = parse(SettingsInput, req.body);
    await sql.begin(async (tx) => {
      // 同时保存规则时串行执行，避免新字段编号冲突或互相覆盖
      await lockSettings(tx);
      const before = await loadSettings(tx);
      if (parsed.walletLotsFrom !== undefined && parsed.walletLotsFrom !== before.walletLotsFrom) {
        await assertWalletLotsFrom(tx, before.walletLotsFrom, parsed.walletLotsFrom, req.actor.role === 'owner', config.timezone);
      }
      // 退款设置关系到退多少钱：只有店主能改；整份带着原值保存别的设置照常
      if (parsed.walletRefundPolicy && req.actor.role !== 'owner' && !sameJson(normalizeLotRefundPolicy(parsed.walletRefundPolicy), before.walletRefundPolicy)) {
        throw forbidden('只有店主能改退款设置');
      }
      const input: Partial<StoreSettings> = {
        ...parsed,
        ...(parsed.memberChannels ? { memberChannels: normalizeKeyed('渠道', 'c', before.memberChannels, parsed.memberChannels) } : {}),
        ...(parsed.cashDrawers ? { cashDrawers: normalizeKeyed('钱箱', 'k', before.cashDrawers, parsed.cashDrawers) } : {}),
        ...(parsed.dictionaries ? { dictionaries: { ...before.dictionaries, ...parsed.dictionaries } } : {}),
      } as Partial<StoreSettings>;
      // 按钱箱交班至少要有一个启用的钱箱（切换后新开的班按新做法，开着的班照旧到交班为止，所以切换不用等大家交班）
      const mode = input.shiftMode ?? before.shiftMode;
      const drawers = input.cashDrawers ?? before.cashDrawers;
      if (mode === 'drawer' && !drawers.some((d) => d.active)) throw badRequest('按钱箱交班至少要有一个启用的钱箱');
      // 验收照片下限不能超过每张收货单的附件上限（8.3.13 FR-07，Codex 审查 e25a252）：不然收货单永远确认不了；两项分开改也照合并后的值核对
      const photosMin = input.receiptPhotosMin ?? before.receiptPhotosMin;
      const attachmentsMax = input.receiptAttachmentsMax ?? before.receiptAttachmentsMax;
      if (photosMin > attachmentsMax) throw badRequest(`确认收货至少几张验收照片（${photosMin}）不能多于每张收货单最多几份附件（${attachmentsMax}）`);
      const storeId = currentStoreId();
      for (const [key, prop] of Object.entries(KEY_MAP)) {
        if (!(prop in input)) continue;
        const value = input[prop as keyof typeof input];
        // 门店名（8.0.22）：第二家店改的是它的门店档案；本店改设置的同时把门店档案的名称跟上
        if (key === 'store_name') {
          if (storeId !== DEFAULT_STORE_ID) {
            await tx`UPDATE stores SET name = ${String(value)}, version = version + 1, updated_at = now() WHERE id = ${storeId}`;
            continue;
          }
          await tx`UPDATE stores SET name = ${String(value).slice(0, 40)}, updated_at = now() WHERE id = ${DEFAULT_STORE_ID} AND name <> ${String(value).slice(0, 40)}`;
        }
        // 「不限」「全天营业」存为 JSON null（不是 SQL NULL）；按店的那几项在第二家店里存进 store_settings
        await upsertSetting(tx, key, value, req.actor.id);
      }
      await writeAudit(tx, {
        staffId: req.actor.id,
        action: 'settings_updated',
        targetType: 'settings',
        detail: { before, after: input },
        ip: req.ip,
      });
    });
    return loadSettings(sql);
  });
}

/**
 * 冲销、作废「只限当月」的「当月」（8.2.46，店主 2026-12-01「按营业日算」）：营业日所在的月份；
 * 凌晨营业日还没切换（例如 1 号 0–6 点，营业日还是上个月最后一天）时，日历上的新月份也算——按日历日记的单据
 * （库存单据等）在这几个小时里也能当场冲销。返回 'YYYY-MM' 的集合。
 */
export async function currentMonths(db: Db, timeZone: string, now = new Date()): Promise<ReadonlySet<string>> {
  const { businessDayStartHour } = await loadSettings(db);
  return new Set([businessDateOf(now, timeZone, businessDayStartHour).slice(0, 7), businessDateOf(now, timeZone, 0).slice(0, 7)]);
}
