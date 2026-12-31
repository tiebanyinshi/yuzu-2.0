// 券模板编辑器与服务端之间的转换。默认有效期从传入的营业日算起。
import { ISO_DATE } from '@shared/business-date';
import type { CouponKind, CouponScope, CouponTemplate, CouponValidity } from '@shared/coupons';
import { shiftDate } from '@shared/labels';
import { centsToInput, parseYuan } from '@shared/money';
import { minuteText } from '../../lib/rooms';

/** 对话框里的填写内容（金额按元、折扣按「几折」填） */
export interface Draft {
  name: string;
  kind: CouponKind;
  faceValue: string;
  rate: string;
  maxOff: string;
  threshold: string;
  scope: CouponScope;
  scopeCategories: string[];
  scopeCategoryIds: number[];
  scopeItems: number[];
  exchangeTarget: 'item' | 'ticket';
  /** 兑换券：兑换的项目；买一赠一：赠的项目（空 = 同买的项目） */
  exchangeItemId: number | null;
  exchangeTicketTypeId: number | null;
  /** 买一赠一（8.0.4）：买的项目；赠品出库（选了才出库）的物料、每份数量（按库存单位，最多三位小数）、仓 */
  buyItemId: number | null;
  giftOut: boolean;
  giftMaterialId: number | null;
  giftQty: string;
  giftWarehouseId: number | null;
  validity: CouponValidity;
  validFrom: string;
  validTo: string;
  validDays: string;
  levels: number[];
  note: string;
  active: boolean;
  /** 8.1.40 使用限制：哪几天（1–7）、几点到几点（HH:MM，都空为不限）、哪几家店、点钟券 */
  weekdays: number[];
  timeFrom: string;
  timeTo: string;
  storeIds: number[];
  designatedOnly: boolean;
  stackable: boolean;
}

/** 提交的模板内容（与服务端的字段一致） */
type TemplateBody = Pick<
  CouponTemplate,
  | 'name'
  | 'kind'
  | 'faceValue'
  | 'ratePercent'
  | 'maxOff'
  | 'threshold'
  | 'scope'
  | 'scopeCategories'
  | 'scopeCategoryIds'
  | 'scopeItems'
  | 'exchangeItemId'
  | 'exchangeTicketTypeId'
  | 'buyItemId'
  | 'giftMaterialId'
  | 'giftQtyMilli'
  | 'giftWarehouseId'
  | 'validity'
  | 'validFrom'
  | 'validTo'
  | 'validDays'
  | 'levels'
  | 'note'
  | 'active'
  | 'weekdays'
  | 'timeFrom'
  | 'timeTo'
  | 'storeIds'
  | 'designatedOnly'
  | 'stackable'
>;

export const MAX_NAME = 24;
/** 面额、最多减 / 最多抵：最多 1 万元；门槛最多 100 万元（与服务端一致） */
const MAX_OFF_CENTS = 1_000_000;
const MAX_THRESHOLD_CENTS = 100_000_000;

/** 88 → 「8.8」，90 → 「9」 */
const rateInput = (ratePercent: number) => String(Number((ratePercent / 10).toFixed(1)));
/** 赠品每份出库数量（库存单位，最多三位小数）→ 千分之一单位；不对返回 null */
function parseQtyMilli(text: string): number | null {
  const m = /^(\d{1,7})(?:\.(\d{1,3}))?$/.exec(text.trim());
  if (!m) return null;
  const milli = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'));
  return milli > 0 ? milli : null;
}

/** 「8.8」→ 88，「9」→ 90：1 折到 9.9 折、最多一位小数；不对返回 null */
function parseRate(text: string): number | null {
  const m = /^([1-9])(?:\.(\d))?$/.exec(text.trim());
  return m ? Number(m[1]) * 10 + Number(m[2] ?? 0) : null;
}

export function draftOf(t: CouponTemplate | null, today: string, copy = false): Draft {
  if (!t) {
    return {
      name: '',
      kind: 'cash',
      faceValue: '',
      rate: '',
      maxOff: '',
      threshold: '',
      scope: 'all',
      scopeCategories: [],
      scopeCategoryIds: [],
      scopeItems: [],
      exchangeTarget: 'item',
      exchangeItemId: null,
      exchangeTicketTypeId: null,
      buyItemId: null,
      giftOut: false,
      giftMaterialId: null,
      giftQty: '',
      giftWarehouseId: null,
      validity: 'days',
      validFrom: today,
      validTo: shiftDate(today, 29),
      validDays: '30',
      levels: [],
      note: '',
      active: true,
      weekdays: [],
      timeFrom: '',
      timeTo: '',
      storeIds: [],
      designatedOnly: false,
      stackable: false,
    };
  }
  return {
    name: copy ? `${t.name}（新）`.slice(0, MAX_NAME) : t.name,
    kind: t.kind,
    faceValue: t.faceValue !== null ? centsToInput(t.faceValue) : '',
    rate: t.ratePercent !== null ? rateInput(t.ratePercent) : '',
    maxOff: t.maxOff !== null ? centsToInput(t.maxOff) : '',
    threshold: t.threshold ? centsToInput(t.threshold) : '',
    scope: t.scope,
    scopeCategories: [...t.scopeCategories],
    scopeCategoryIds: [...(t.scopeCategoryIds ?? [])],
    scopeItems: [...t.scopeItems],
    exchangeTarget: t.exchangeTicketTypeId !== null ? 'ticket' : 'item',
    // 买一赠一赠同一个项目时显示「同买的项目」
    exchangeItemId: t.kind === 'bogo' && t.exchangeItemId === t.buyItemId ? null : t.exchangeItemId,
    exchangeTicketTypeId: t.exchangeTicketTypeId,
    buyItemId: t.buyItemId,
    giftOut: t.giftMaterialId !== null,
    giftMaterialId: t.giftMaterialId,
    giftQty: t.giftQtyMilli !== null ? String(t.giftQtyMilli / 1000) : '',
    giftWarehouseId: t.giftWarehouseId,
    validity: t.validity,
    validFrom: t.validFrom ?? today,
    validTo: t.validTo ?? shiftDate(today, 29),
    validDays: t.validDays !== null ? String(t.validDays) : '30',
    levels: [...t.levels],
    note: t.note,
    active: copy ? true : t.active,
    weekdays: [...(t.weekdays ?? [])],
    timeFrom: t.timeFrom != null ? minuteText(t.timeFrom) : '',
    timeTo: t.timeTo != null ? minuteText(t.timeTo) : '',
    storeIds: [...(t.storeIds ?? [])],
    designatedOnly: t.designatedOnly ?? false,
    stackable: t.stackable ?? false,
  };
}

/** 填写内容 → 提交的模板与第一个问题（null = 可以保存）；只留这个种类用得到的条件 */
export function buildBody(d: Draft, lockedTemplate: CouponTemplate | null = null): { body: TemplateBody; problem: string | null } {
  const exchange = d.kind === 'exchange';
  const bogo = d.kind === 'bogo';
  /** 兑换券、买一赠一按项目抵，没有门槛与适用范围 */
  const itemBound = exchange || bogo;
  const offLabel = itemBound ? '最多抵' : '最多减';
  const faceValue = d.kind === 'cash' ? parseYuan(d.faceValue) : null;
  const ratePercent = d.kind === 'discount' ? parseRate(d.rate) : null;
  const maxOff = d.kind !== 'cash' && d.maxOff.trim() ? parseYuan(d.maxOff) : null;
  const threshold = itemBound || !d.threshold.trim() ? 0 : parseYuan(d.threshold);
  const giftOut = bogo && d.giftOut;
  const giftQtyMilli = giftOut ? parseQtyMilli(d.giftQty) : null;
  const days = Number(d.validDays);
  const body: TemplateBody = {
    name: d.name.trim(),
    kind: d.kind,
    faceValue,
    ratePercent,
    maxOff,
    threshold: threshold ?? 0,
    scope: itemBound ? 'all' : d.scope,
    scopeCategories: !itemBound && d.scope === 'categories' ? d.scopeCategories : [],
    scopeCategoryIds: !itemBound && d.scope === 'categories' ? d.scopeCategoryIds : [],
    scopeItems: !itemBound && d.scope === 'items' ? d.scopeItems : [],
    exchangeItemId: (exchange && d.exchangeTarget === 'item') || bogo ? d.exchangeItemId : null,
    exchangeTicketTypeId: exchange && d.exchangeTarget === 'ticket' ? d.exchangeTicketTypeId : null,
    buyItemId: bogo ? d.buyItemId : null,
    giftMaterialId: giftOut ? d.giftMaterialId : null,
    giftQtyMilli,
    giftWarehouseId: giftOut ? d.giftWarehouseId : null,
    validity: d.validity,
    validFrom: d.validity === 'fixed' ? d.validFrom : null,
    validTo: d.validity === 'fixed' ? d.validTo : null,
    validDays: d.validity === 'days' ? days : null,
    levels: d.levels,
    note: d.note.trim(),
    active: d.active,
    weekdays: d.weekdays,
    timeFrom: d.timeFrom ? textMinute(d.timeFrom) : null,
    timeTo: d.timeTo ? textMinute(d.timeTo) : null,
    storeIds: d.storeIds,
    designatedOnly: (d.kind === 'cash' || d.kind === 'discount') && d.designatedOnly,
    stackable: d.stackable,
  };
  // 按顺序找第一个问题（都是比较，前面的不成立时后面的也不会出错）
  const checks: [boolean, string][] = [
    [!body.name, '请填写券的名称'],
    [d.kind === 'cash' && (faceValue === null || faceValue <= 0), '请填写面额（最多两位小数）'],
    [d.kind === 'cash' && faceValue !== null && faceValue > MAX_OFF_CENTS, '面额最多 10,000 元'],
    [d.kind === 'discount' && ratePercent === null, '几折请填 1 到 9.9（最多一位小数），例如 8.8'],
    [d.kind !== 'cash' && !!d.maxOff.trim() && (maxOff === null || maxOff <= 0), `「${offLabel}」的金额不正确`],
    [maxOff !== null && maxOff > MAX_OFF_CENTS, `「${offLabel}」最多 10,000 元`],
    [threshold === null, '门槛金额不正确（最多两位小数）'],
    [threshold !== null && threshold > MAX_THRESHOLD_CENTS, '门槛过大'],
    [exchange && d.exchangeTarget === 'item' && d.exchangeItemId === null, '请选择兑换的项目'],
    [exchange && d.exchangeTarget === 'ticket' && d.exchangeTicketTypeId === null, '请选择兑换的票种'],
    [bogo && d.buyItemId === null, '请选择买的项目'],
    [giftOut && d.giftMaterialId === null, '请选择赠品出库的物料'],
    [giftOut && giftQtyMilli === null, '每份出库数量请填大于 0 的数（最多三位小数）'],
    [giftOut && d.giftWarehouseId === null, '请选择赠品从哪个仓出库'],
    [!itemBound && d.scope === 'categories' && d.scopeCategories.length === 0 && d.scopeCategoryIds.length === 0, '请选择适用的部门或项目分类'],
    [!itemBound && d.scope === 'categories' && d.scopeCategories.length + d.scopeCategoryIds.length > 30, '指定部门与项目分类最多选 30 个'],
    [!itemBound && d.scope === 'items' && d.scopeItems.length === 0, '请选择适用的项目'],
    [!itemBound && d.scope === 'items' && d.scopeItems.length > 100, '指定项目最多选 100 个'],
    [d.validity === 'fixed' && (!ISO_DATE.test(d.validFrom) || !ISO_DATE.test(d.validTo)), '请填写有效期的起止日期'],
    [d.validity === 'fixed' && d.validFrom > d.validTo, '结束日期不能早于开始日期'],
    [d.validity === 'days' && (!Number.isInteger(days) || days < 1 || days > 3650), '有效天数请填 1 到 3650'],
  ];
  const problem = checks.find(([bad]) => bad)?.[1] ?? null;
  return { body: lockedTemplate ? lockedBody(lockedTemplate, body) : body, problem };
}

/**
 * 发过券的模板：钱和兑换什么、有效期、档级原样带回（服务端比对，一项不同就拒绝）；
 * 名称、备注、停用与使用条件（门槛、范围、星期、时段、门店、点钟，8.1.44）按页面上填的
 */
const lockedBody = (t: CouponTemplate, built: TemplateBody): TemplateBody => ({
  ...built,
  kind: t.kind,
  faceValue: t.faceValue,
  ratePercent: t.ratePercent,
  maxOff: t.maxOff,
  exchangeItemId: t.exchangeItemId,
  exchangeTicketTypeId: t.exchangeTicketTypeId,
  buyItemId: t.buyItemId,
  giftMaterialId: t.giftMaterialId,
  giftQtyMilli: t.giftQtyMilli,
  giftWarehouseId: t.giftWarehouseId,
  validity: t.validity,
  validFrom: t.validFrom,
  validTo: t.validTo,
  validDays: t.validDays,
  levels: t.levels,
});

/** 8.1.40：「HH:MM」→ 分钟 */
const textMinute = (t: string) => {
  const [h, m] = t.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
