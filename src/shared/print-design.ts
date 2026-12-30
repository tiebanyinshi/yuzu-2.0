import { clockTextOf } from './business-date';
import type { CupLabels } from './dining';
import { cupDestination } from './touchill-print';

export const printTypes = {
  // 饮品与杯贴
  compact: '杯贴 · 40 × 30',
  portrait: '杯贴 · 50 × 70',
  water: '水吧制作单',
  fruit: '果吧制作单',
  // 后厨出品
  kitchen: '后厨出品单',
  kitchen_change: '后厨变更单',
  // 前厅收银
  checkout: '顾客结账单',
  prebill: '预结单',
  refund: '退款单',
  shift: '交班表',
  // 康美与包房
  room_open: '康美开房单',
  room_usage: '棋牌 / 包房开房单',
  room_wait: '排队等房凭条',
  room_wait_held: '排房到号领位单',
  room_overnight: '留夜确认单',
} as const;
export type PrintType = keyof typeof printTypes;
export const printKeys = Object.keys(printTypes) as PrintType[];

export const printGroups = [
  { id: 'drinks', label: '饮品与杯贴', types: ['compact', 'portrait', 'water', 'fruit'] as readonly PrintType[] },
  { id: 'kitchen', label: '后厨出品', types: ['kitchen', 'kitchen_change'] as readonly PrintType[] },
  { id: 'frontdesk', label: '前厅收银', types: ['checkout', 'prebill', 'refund', 'shift'] as readonly PrintType[] },
  { id: 'kangmei', label: '康美与包房', types: ['room_open', 'room_usage', 'room_wait', 'room_wait_held', 'room_overnight'] as readonly PrintType[] },
] as const;
export type PrintGroupId = (typeof printGroups)[number]['id'];

export function printGroupOf(type: PrintType): PrintGroupId {
  return printGroups.find((g) => g.types.includes(type))?.id ?? 'drinks';
}

export const printFaces = { sans: '黑体', serif: '宋体', round: '圆体', mono: '等宽数字' } as const;
export const printNames = {
  code: '大号',
  brand: '档口名称',
  time: '时间',
  logo: '品牌标志',
  line: '分隔线',
  drink: '饮品名',
  note: '做法与加料',
  dash: '虚线',
  where: '手牌或单号',
  seq: '杯序',
  qr: '饮品二维码',
  title: '单据标题',
  meta: '单据信息',
  items: '商品明细',
  summary: '合计',
  payments: '收款与优惠',
  footer: '底部文案',
  field: '单据字段',
  custom: '固定文字',
  art: '矢量插图',
} as const;
export type PrintRole = keyof typeof printNames;

export interface PrintFieldDef {
  key: string;
  label: string;
  /** item 表示重复明细行里的子条目（按实际菜品/客人/消费项逐条重复渲染） */
  scope?: 'single' | 'item';
  defaultPrefix?: string;
  defaultSplit?: boolean;
}

export type ReceiptPrintType = Exclude<PrintType, 'compact' | 'portrait'>;

export const PRINT_FIELD_CATALOG: Record<ReceiptPrintType, readonly PrintFieldDef[]> = {
  water: [
    { key: 'station', label: '档口名称' },
    { key: 'pickup_no', label: '取餐号 / 桌房号' },
    { key: 'where', label: '手牌 / 位置', defaultPrefix: '手牌', defaultSplit: true },
    { key: 'ordered_at', label: '下单时刻', defaultPrefix: '下单时刻', defaultSplit: true },
    { key: 'order_no', label: '出品单号', defaultPrefix: '单号', defaultSplit: true },
    { key: 'item_name', label: '明细 · 饮品名与数量', scope: 'item' },
    { key: 'item_note', label: '明细 · 冰度糖度 / 备注', scope: 'item', defaultPrefix: '做法：' },
    { key: 'item_flags', label: '明细 · 加急 / 打包 / 赠饮', scope: 'item' },
    { key: 'order_note', label: '整单备注', defaultPrefix: '整单备注：' },
    { key: 'total_count', label: '杯数合计', defaultPrefix: '合计', defaultSplit: true },
  ],
  fruit: [
    { key: 'station', label: '档口名称' },
    { key: 'pickup_no', label: '桌房号 / 手牌' },
    { key: 'where', label: '手牌 / 位置', defaultPrefix: '手牌', defaultSplit: true },
    { key: 'ordered_at', label: '下单时刻', defaultPrefix: '下单时刻', defaultSplit: true },
    { key: 'order_no', label: '出品单号', defaultPrefix: '单号', defaultSplit: true },
    { key: 'item_name', label: '明细 · 果品名与数量', scope: 'item' },
    { key: 'item_note', label: '明细 · 做法与忌口备注', scope: 'item', defaultPrefix: '备注：' },
    { key: 'item_flags', label: '明细 · 加急 / 打包 / 赠品', scope: 'item' },
    { key: 'order_note', label: '整单备注', defaultPrefix: '整单备注：' },
    { key: 'total_count', label: '份数合计', defaultPrefix: '合计', defaultSplit: true },
  ],
  kitchen: [
    { key: 'station', label: '档口与联别' },
    { key: 'where', label: '桌台 / 房号' },
    { key: 'guest', label: '手牌 / 客人', defaultPrefix: '客人', defaultSplit: true },
    { key: 'ordered_at', label: '下单时刻', defaultPrefix: '下单时刻', defaultSplit: true },
    { key: 'posted_by', label: '点单经办', defaultPrefix: '点单员', defaultSplit: true },
    { key: 'order_no', label: '出品单号', defaultPrefix: '单号', defaultSplit: true },
    { key: 'item_name', label: '明细 · 菜品名与份数', scope: 'item' },
    { key: 'item_note', label: '明细 · 菜品备注 / 忌口', scope: 'item', defaultPrefix: '备注：' },
    { key: 'item_flags', label: '明细 · 加急 / 等叫 / 打包', scope: 'item' },
    { key: 'order_note', label: '整单备注', defaultPrefix: '整单备注：' },
    { key: 'total_count', label: '菜品合计', defaultPrefix: '合计', defaultSplit: true },
  ],
  kitchen_change: [
    { key: 'station', label: '档口与变更类型' },
    { key: 'where', label: '桌台 / 房号' },
    { key: 'change_note', label: '退菜 / 变更原因', defaultPrefix: '变更原因：' },
    { key: 'changed_at', label: '变更时刻', defaultPrefix: '变更时刻', defaultSplit: true },
    { key: 'posted_by', label: '经办人', defaultPrefix: '经办', defaultSplit: true },
    { key: 'order_no', label: '出品单号', defaultPrefix: '单号', defaultSplit: true },
    { key: 'item_name', label: '明细 · 变更菜品与份数', scope: 'item' },
    { key: 'item_note', label: '明细 · 菜品备注', scope: 'item', defaultPrefix: '备注：' },
    { key: 'total_count', label: '变更合计', defaultPrefix: '合计', defaultSplit: true },
  ],
  checkout: [
    { key: 'checkout_no', label: '结账单号', defaultPrefix: '结账单号', defaultSplit: true },
    { key: 'business_date', label: '营业日', defaultPrefix: '营业日', defaultSplit: true },
    { key: 'checkout_time', label: '结账时刻', defaultPrefix: '结账时间', defaultSplit: true },
    { key: 'operator', label: '收银员', defaultPrefix: '收银', defaultSplit: true },
    { key: 'guest_head', label: '手牌 / 桌台与客人' },
    { key: 'stay_info', label: '在店时长与门票说明' },
    { key: 'item_name', label: '明细 · 品名数量与金额', scope: 'item' },
    { key: 'item_detail', label: '明细 · 折扣 / 技师说明', scope: 'item' },
    { key: 'total_amount', label: '应收合计', defaultPrefix: '应收合计', defaultSplit: true },
    { key: 'perks_detail', label: '优惠与赠送明细' },
    { key: 'paid_amount', label: '本次实付', defaultPrefix: '本次实付', defaultSplit: true },
    { key: 'payments_list', label: '收款方式明细' },
    { key: 'wallet_balance', label: '储值扣后余额' },
    { key: 'checkout_note', label: '结账备注', defaultPrefix: '备注：' },
  ],
  prebill: [
    { key: 'tag_codes', label: '手牌号', defaultPrefix: '手牌 ' },
    { key: 'guest_count', label: '手牌张数与客人', defaultPrefix: '客位', defaultSplit: true },
    { key: 'priced_at', label: '计价时刻', defaultPrefix: '计价时刻', defaultSplit: true },
    { key: 'operator', label: '收银员', defaultPrefix: '收银', defaultSplit: true },
    { key: 'item_name', label: '明细 · 消费项与金额', scope: 'item' },
    { key: 'item_detail', label: '明细 · 折后 / 票档说明', scope: 'item' },
    { key: 'total_amount', label: '消费合计', defaultPrefix: '消费合计', defaultSplit: true },
    { key: 'discount_lines', label: '折扣与服务费明细' },
    { key: 'payable_amount', label: '预估应付', defaultPrefix: '预估应付', defaultSplit: true },
    { key: 'prebill_notice', label: '预结说明' },
  ],
  refund: [
    { key: 'refund_no', label: '退款单号', defaultPrefix: '退款单号', defaultSplit: true },
    { key: 'checkout_no', label: '原结账单号', defaultPrefix: '原结账单', defaultSplit: true },
    { key: 'target_code', label: '手牌 / 桌台', defaultPrefix: '手牌 / 桌台', defaultSplit: true },
    { key: 'refund_time', label: '退款时刻', defaultPrefix: '退款时间', defaultSplit: true },
    { key: 'operator', label: '经办人', defaultPrefix: '经办', defaultSplit: true },
    { key: 'item_name', label: '明细 · 退款项与金额', scope: 'item' },
    { key: 'item_detail', label: '明细 · 分类与份数说明', scope: 'item' },
    { key: 'refund_total', label: '退款合计', defaultPrefix: '退款合计', defaultSplit: true },
    { key: 'refund_payments', label: '退款方式' },
    { key: 'refund_reason', label: '退款原因', defaultPrefix: '原因：' },
  ],
  shift: [
    { key: 'shift_no', label: '班次单号', defaultPrefix: '班次', defaultSplit: true },
    { key: 'business_date', label: '营业日', defaultPrefix: '营业日', defaultSplit: true },
    { key: 'staff_or_drawer', label: '交班人 / 钱箱', defaultPrefix: '交班人', defaultSplit: true },
    { key: 'shift_period', label: '开班与交班时刻' },
    { key: 'opening_cash', label: '备用金', defaultPrefix: '备用金', defaultSplit: true },
    { key: 'checkout_summary', label: '前台结账汇总' },
    { key: 'recharge_summary', label: '会员充值汇总' },
    { key: 'deposit_summary', label: '押金与次卡汇总' },
    { key: 'wallet_summary', label: '储值消费汇总' },
    { key: 'cash_expected', label: '应有现金', defaultPrefix: '应有现金', defaultSplit: true },
    { key: 'cash_counted', label: '实点现金', defaultPrefix: '实点现金', defaultSplit: true },
    { key: 'cash_diff', label: '长短款核对结论', defaultPrefix: '核对结论', defaultSplit: true },
    { key: 'shift_note', label: '交班备注', defaultPrefix: '备注：' },
  ],
  room_open: [
    { key: 'room_code', label: '房间号', defaultPrefix: '房间号 ' },
    { key: 'room_spec', label: '楼层与房型人数' },
    { key: 'opened_at', label: '开房时刻', defaultPrefix: '开房时刻', defaultSplit: true },
    { key: 'seller', label: '开单员', defaultPrefix: '开单员', defaultSplit: true },
    { key: 'item_guest', label: '明细 · 客人手牌', scope: 'item' },
    { key: 'item_name', label: '明细 · 项目与数量', scope: 'item' },
    { key: 'item_tech', label: '明细 · 技师与状态', scope: 'item' },
    { key: 'item_price', label: '明细 · 单项参考价', scope: 'item', defaultPrefix: '参考价', defaultSplit: true },
    { key: 'total_amount', label: '项目挂账参考合计', defaultPrefix: '项目挂账参考合计', defaultSplit: true },
    { key: 'room_note', label: '客人偏好 / 备注', defaultPrefix: '备注：' },
    { key: 'overnight_tip', label: '过夜提示' },
    { key: 'doc_no', label: '单据编号与时间' },
  ],
  room_usage: [
    { key: 'room_code', label: '房间号', defaultPrefix: '房间号 ' },
    { key: 'tag_code', label: '主账手牌', defaultPrefix: '主账手牌', defaultSplit: true },
    { key: 'room_spec', label: '楼层与房型人数' },
    { key: 'opened_at', label: '开房时刻', defaultPrefix: '开房时刻', defaultSplit: true },
    { key: 'fee_label', label: '价格标准', defaultPrefix: '标准', defaultSplit: true },
    { key: 'planned_end', label: '预计截止', defaultPrefix: '预计截止', defaultSplit: true },
    { key: 'operator', label: '开单经办', defaultPrefix: '开单经办', defaultSplit: true },
    { key: 'room_note', label: '开房备注', defaultPrefix: '备注：' },
    { key: 'pricing_plan', label: '计费方案', defaultPrefix: '计费方案', defaultSplit: true },
    { key: 'co_tags', label: '同房手牌', defaultPrefix: '同房手牌', defaultSplit: true },
    { key: 'overtime_hint', label: '计费说明', defaultPrefix: '计费说明：' },
    { key: 'doc_no', label: '单据编号与时间' },
  ],
  room_wait: [
    { key: 'position', label: '当前排位', defaultPrefix: '当前排位 ' },
    { key: 'tag_code', label: '手牌号', defaultPrefix: '手牌号', defaultSplit: true },
    { key: 'guest_info', label: '客人与队列身份' },
    { key: 'target_category', label: '目标房型', defaultPrefix: '目标房型', defaultSplit: true },
    { key: 'queue_total', label: '队列人数', defaultPrefix: '当前队列', defaultSplit: true },
    { key: 'item_name', label: '意向项目', defaultPrefix: '意向项目', defaultSplit: true },
    { key: 'priority_label', label: '排队队列', defaultPrefix: '排队队列', defaultSplit: true },
    { key: 'created_at', label: '取号时刻', defaultPrefix: '取号时刻', defaultSplit: true },
    { key: 'wait_no', label: '排队编号', defaultPrefix: '排队编号', defaultSplit: true },
    { key: 'operator', label: '经办人', defaultPrefix: '经办', defaultSplit: true },
    { key: 'notice', label: '等房叫号须知' },
  ],
  room_wait_held: [
    { key: 'held_room', label: '已留房间号', defaultPrefix: '已留房间 ' },
    { key: 'room_spec', label: '楼层与房型' },
    { key: 'tag_code', label: '到号手牌号', defaultPrefix: '到号手牌', defaultSplit: true },
    { key: 'guest_info', label: '客人与队列身份' },
    { key: 'item_name', label: '预约项目', defaultPrefix: '预约项目', defaultSplit: true },
    { key: 'created_at', label: '取号时刻', defaultPrefix: '取号时刻', defaultSplit: true },
    { key: 'held_at', label: '留房时刻', defaultPrefix: '留房时刻', defaultSplit: true },
    { key: 'waited_minutes', label: '已等时长', defaultPrefix: '已等时长', defaultSplit: true },
    { key: 'wait_no', label: '排队单号', defaultPrefix: '排队单号', defaultSplit: true },
    { key: 'escort_tip', label: '领位指引' },
  ],
  room_overnight: [
    { key: 'room_code', label: '过夜房间号', defaultPrefix: '过夜房间 ' },
    { key: 'room_spec', label: '楼层与房型' },
    { key: 'tag_code', label: '手牌号', defaultPrefix: '手牌号', defaultSplit: true },
    { key: 'guest_info', label: '客人与会员' },
    { key: 'business_date', label: '登记日期', defaultPrefix: '登记日期', defaultSplit: true },
    { key: 'opened_at', label: '开房时刻', defaultPrefix: '开房时刻', defaultSplit: true },
    { key: 'item_summary', label: '已开项目', defaultPrefix: '已开项目', defaultSplit: true },
    { key: 'seller', label: '开单员', defaultPrefix: '开单员', defaultSplit: true },
    { key: 'terms', label: '过夜须知' },
    { key: 'doc_no', label: '单据编号' },
  ],
};

export function printFieldsOf(type: PrintType): readonly PrintFieldDef[] {
  return isLabel(type) ? [] : PRINT_FIELD_CATALOG[type];
}

export function printFieldDef(type: PrintType, fieldKey?: string): PrintFieldDef | undefined {
  if (!fieldKey || isLabel(type)) return undefined;
  return PRINT_FIELD_CATALOG[type].find((f) => f.key === fieldKey);
}

export function blockLabel(type: PrintType, entry: PrintBlock): string {
  if (entry.role === 'field') return printFieldDef(type, entry.field)?.label ?? entry.field ?? printNames.field;
  if (entry.role === 'custom') return entry.value || '固定文字';
  if (!isLabel(type) && entry.role === 'brand') return '门店名称';
  return printNames[entry.role];
}

export interface VectorMark {
  box: [number, number, number, number];
  paths: { d: string; white: boolean; matrix: [number, number, number, number, number, number] }[];
}
export interface PrintBlock {
  id: string;
  role: PrintRole;
  /** role === 'field' 时的细粒度字段标识 */
  field?: string;
  /** 隐藏该条目（不绘制、不打印，但在左侧清单保留以便随时开启） */
  hidden?: boolean;
  /** 前缀标签（value）是否采用左标签·右内容两端分列排版 */
  split?: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  size: number;
  bold: boolean;
  face: keyof typeof printFaces;
  align: 'left' | 'center' | 'right';
  invert: boolean;
  value: string;
  vector?: VectorMark;
}
export interface PrintLayout {
  type: PrintType;
  blocks: PrintBlock[];
}
export interface PrintRevision {
  version: number;
  draft: PrintLayout;
  published: PrintLayout | null;
  previous: PrintLayout | null;
}
export type PaperData = Partial<Record<PrintRole, string | string[]>> & {
  /** 非正式服水印提醒（系统自动置顶，不随用户增删字段丢失） */
  notice?: string;
  /** 细粒度单值字段字典 */
  fields?: Record<string, string | string[]>;
  /** 细粒度重复明细行（按顺序对连续 item 字段逐条重复绘制） */
  rows?: Array<Record<string, string | string[]>>;
};
export const isLabel = (type: PrintType) => type === 'compact' || type === 'portrait';
export const printWidth = (type: PrintType) => (type === 'compact' ? 40 : type === 'portrait' ? 50 : 72);
export const labelType = (width: number, height: number) => (width === 40 && height === 30 ? 'compact' : width === 50 && height === 70 ? 'portrait' : null);
export function block(role: PrintRole, x: number, y: number, w: number, h: number, size = 3, align: PrintBlock['align'] = 'left', value = ''): PrintBlock {
  return { id: role, role, x, y, w, h, size, bold: ['code', 'drink', 'seq', 'items', 'title', 'summary', 'brand'].includes(role), face: 'sans', align, invert: role === 'code', value };
}

export function fieldBlock(
  type: ReceiptPrintType,
  fieldKey: string,
  opts: { size?: number; bold?: boolean; align?: PrintBlock['align']; invert?: boolean; y?: number; h?: number; value?: string; split?: boolean; hidden?: boolean; face?: PrintBlock['face'] } = {},
): PrintBlock {
  const def = PRINT_FIELD_CATALOG[type].find((f) => f.key === fieldKey);
  const size = opts.size ?? 3.4;
  return {
    id: 'f-' + fieldKey.replaceAll('_', '-'),
    role: 'field',
    field: fieldKey,
    ...(opts.hidden ? { hidden: true } : {}),
    ...((opts.split ?? def?.defaultSplit) ? { split: true } : {}),
    x: 1,
    y: opts.y ?? 1.2,
    w: 70,
    h: opts.h ?? Math.ceil(size * 1.45),
    size,
    bold: opts.bold ?? false,
    face: opts.face ?? 'sans',
    align: opts.align ?? 'left',
    invert: opts.invert ?? false,
    value: opts.value ?? def?.defaultPrefix ?? '',
  };
}

const full = (role: PrintRole, size: number, align: PrintBlock['align'] = 'left', value = '', extra: Partial<PrintBlock> = {}): PrintBlock => ({
  ...block(role, 1, 1.4, 70, Math.ceil(size * 1.5), size, align, value),
  ...extra,
});
const divider = (id: string, role: 'line' | 'dash', y = 1.8): PrintBlock => ({
  ...block(role, 1, y, 70, role === 'line' ? 0.4 : 0.25),
  id,
});

export function originalLayout(type: PrintType): PrintLayout {
  const compact = type === 'compact';
  if (isLabel(type))
    return {
      type,
      blocks: compact
        ? [
            block('code', 1.5, 1.3, 16, 6.5, 5, 'center'),
            block('brand', 18.2, 1.3, 14.6, 3.4, 2.7, 'left', '小天使水吧'),
            block('time', 18.2, 4.8, 14.5, 3.2, 2.9),
            block('logo', 33.4, 1.3, 5, 6.4),
            block('line', 1.5, 8.7, 37, 0.35),
            block('drink', 1.7, 9.5, 36.5, 6.3, 5.2),
            block('note', 1.7, 16, 25, 6.4, 2.9),
            block('dash', 1.7, 23.1, 24.7, 0.25),
            block('where', 1.7, 24, 15.3, 4.5, 2.8),
            block('seq', 17.3, 24, 9.4, 4.5, 3.2, 'right'),
            block('qr', 27, 17, 12, 12),
          ]
        : [
            block('code', 3, 5.5, 30, 10.8, 7.8, 'center'),
            block('logo', 37, 5, 10, 12.5),
            block('brand', 3, 18.2, 30, 5.5, 3.6, 'left', '小天使水吧'),
            block('time', 34, 18.2, 13, 5.5, 3.6, 'right'),
            block('line', 3, 25, 44, 0.4),
            block('drink', 3, 26.4, 44, 10, 6),
            block('note', 3, 36.8, 44, 9.3, 4),
            block('dash', 3, 48, 44, 0.25),
            block('where', 3, 51, 25, 6, 3.35),
            block('seq', 3, 58, 25, 7, 4.8),
            block('qr', 30, 49, 17, 17),
          ],
    };

  const brandHead = () => [block('logo', 31, 2, 10, 12.6), full('brand', 5, 'center')];

  switch (type) {
    case 'water':
      return {
        type,
        blocks: [
          full('title', 4.4, 'center', '水吧制作单', { invert: true }),
          fieldBlock(type, 'station', { size: 4.2, bold: true, align: 'center' }),
          fieldBlock(type, 'pickup_no', { size: 6.0, bold: true, align: 'center', y: 1.4 }),
          fieldBlock(type, 'where', { size: 3.3 }),
          fieldBlock(type, 'ordered_at', { size: 3.2 }),
          fieldBlock(type, 'order_no', { size: 3.0 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 4.6, bold: true, y: 1.6 }),
          fieldBlock(type, 'item_note', { size: 4.2, bold: true, y: 0.6 }),
          fieldBlock(type, 'item_flags', { size: 3.2, bold: true, y: 0.6 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'order_note', { size: 4.2, bold: true }),
          fieldBlock(type, 'total_count', { size: 3.6, bold: true }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'fruit':
      return {
        type,
        blocks: [
          full('title', 4.4, 'center', '果吧制作单', { invert: true }),
          fieldBlock(type, 'station', { size: 4.2, bold: true, align: 'center' }),
          fieldBlock(type, 'pickup_no', { size: 5.5, bold: true, align: 'center', y: 1.4 }),
          fieldBlock(type, 'where', { size: 3.3 }),
          fieldBlock(type, 'ordered_at', { size: 3.2 }),
          fieldBlock(type, 'order_no', { size: 3.0 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 4.6, bold: true, y: 1.6 }),
          fieldBlock(type, 'item_note', { size: 4.2, bold: true, y: 0.6 }),
          fieldBlock(type, 'item_flags', { size: 3.2, bold: true, y: 0.6 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'order_note', { size: 4.2, bold: true }),
          fieldBlock(type, 'total_count', { size: 3.6, bold: true }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'kitchen':
      return {
        type,
        blocks: [
          full('title', 4.4, 'center', '后厨出品单', { invert: true }),
          fieldBlock(type, 'station', { size: 4.8, bold: true, align: 'center' }),
          fieldBlock(type, 'where', { size: 6.0, bold: true, y: 1.4 }),
          fieldBlock(type, 'guest', { size: 3.3 }),
          fieldBlock(type, 'ordered_at', { size: 3.2 }),
          fieldBlock(type, 'posted_by', { size: 3.2 }),
          fieldBlock(type, 'order_no', { size: 3.0 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 5.0, bold: true, y: 1.8 }),
          fieldBlock(type, 'item_note', { size: 4.8, bold: true, y: 0.8 }),
          fieldBlock(type, 'item_flags', { size: 3.6, bold: true, y: 0.6 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'order_note', { size: 4.8, bold: true }),
          fieldBlock(type, 'total_count', { size: 3.8, bold: true }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'kitchen_change':
      return {
        type,
        blocks: [
          full('title', 4.6, 'center', '退 菜 · 变 更 单', { invert: true }),
          fieldBlock(type, 'station', { size: 4.6, bold: true, align: 'center' }),
          fieldBlock(type, 'where', { size: 6.0, bold: true, y: 1.4 }),
          fieldBlock(type, 'change_note', { size: 4.8, bold: true }),
          fieldBlock(type, 'changed_at', { size: 3.2 }),
          fieldBlock(type, 'posted_by', { size: 3.2 }),
          fieldBlock(type, 'order_no', { size: 3.0 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 5.0, bold: true, y: 1.8 }),
          fieldBlock(type, 'item_note', { size: 4.8, bold: true, y: 0.8 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'total_count', { size: 3.8, bold: true }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'checkout':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '结 账 单', { invert: false }),
          fieldBlock(type, 'checkout_no', { size: 3.2 }),
          fieldBlock(type, 'business_date', { size: 3.1 }),
          fieldBlock(type, 'checkout_time', { size: 3.1 }),
          fieldBlock(type, 'operator', { size: 3.1 }),
          fieldBlock(type, 'guest_head', { size: 3.6, bold: true }),
          fieldBlock(type, 'stay_info', { size: 3.0 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 3.5, bold: true, y: 1.2 }),
          fieldBlock(type, 'item_detail', { size: 2.9, y: 0.4 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'total_amount', { size: 4.0, bold: true }),
          fieldBlock(type, 'perks_detail', { size: 3.1 }),
          fieldBlock(type, 'paid_amount', { size: 5.0, bold: true }),
          fieldBlock(type, 'payments_list', { size: 3.3 }),
          fieldBlock(type, 'wallet_balance', { size: 3.1 }),
          fieldBlock(type, 'checkout_note', { size: 3.2 }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'prebill':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '预 结 单', { invert: false }),
          fieldBlock(type, 'tag_codes', { size: 4.6, bold: true }),
          fieldBlock(type, 'guest_count', { size: 3.2 }),
          fieldBlock(type, 'priced_at', { size: 3.1 }),
          fieldBlock(type, 'operator', { size: 3.1 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 3.5, bold: true, y: 1.2 }),
          fieldBlock(type, 'item_detail', { size: 2.9, y: 0.4 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'total_amount', { size: 3.6, bold: true }),
          fieldBlock(type, 'discount_lines', { size: 3.1 }),
          fieldBlock(type, 'payable_amount', { size: 5.0, bold: true }),
          fieldBlock(type, 'prebill_notice', { size: 2.8 }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'refund':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '退 款 单', { invert: true }),
          fieldBlock(type, 'refund_no', { size: 3.2 }),
          fieldBlock(type, 'checkout_no', { size: 3.1 }),
          fieldBlock(type, 'target_code', { size: 3.5, bold: true }),
          fieldBlock(type, 'refund_time', { size: 3.1 }),
          fieldBlock(type, 'operator', { size: 3.1 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 3.6, bold: true, y: 1.2 }),
          fieldBlock(type, 'item_detail', { size: 3.0, y: 0.4 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'refund_total', { size: 4.8, bold: true }),
          fieldBlock(type, 'refund_payments', { size: 3.3 }),
          fieldBlock(type, 'refund_reason', { size: 3.4, bold: true }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'shift':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '交 班 表', { invert: false }),
          fieldBlock(type, 'shift_no', { size: 3.2 }),
          fieldBlock(type, 'business_date', { size: 3.1 }),
          fieldBlock(type, 'staff_or_drawer', { size: 3.2 }),
          fieldBlock(type, 'shift_period', { size: 3.0 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'opening_cash', { size: 3.4, bold: true }),
          fieldBlock(type, 'checkout_summary', { size: 3.2 }),
          fieldBlock(type, 'recharge_summary', { size: 3.2 }),
          fieldBlock(type, 'deposit_summary', { size: 3.0 }),
          fieldBlock(type, 'wallet_summary', { size: 3.0 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'cash_expected', { size: 3.8, bold: true }),
          fieldBlock(type, 'cash_counted', { size: 3.8, bold: true }),
          fieldBlock(type, 'cash_diff', { size: 4.4, bold: true }),
          fieldBlock(type, 'shift_note', { size: 3.2 }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'room_open':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '康美开房单', { invert: true }),
          fieldBlock(type, 'room_code', { size: 5.6, bold: true, y: 1.6 }),
          fieldBlock(type, 'room_spec', { size: 3.3 }),
          fieldBlock(type, 'opened_at', { size: 3.3 }),
          fieldBlock(type, 'seller', { size: 3.3 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_guest', { size: 3.8, bold: true, y: 1.6 }),
          fieldBlock(type, 'item_name', { size: 4.0, bold: true, y: 0.6 }),
          fieldBlock(type, 'item_tech', { size: 3.3, y: 0.5 }),
          fieldBlock(type, 'item_price', { size: 3.2, y: 0.4, hidden: true }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'total_amount', { size: 4.0, bold: true }),
          fieldBlock(type, 'room_note', { size: 4.0, bold: true }),
          fieldBlock(type, 'overnight_tip', { size: 3.2, bold: true }),
          fieldBlock(type, 'doc_no', { size: 2.9 }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'room_usage':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '棋牌房开房单', { invert: true }),
          fieldBlock(type, 'room_code', { size: 5.6, bold: true, y: 1.6 }),
          fieldBlock(type, 'tag_code', { size: 4.2, bold: true }),
          fieldBlock(type, 'room_spec', { size: 3.3 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'opened_at', { size: 3.4 }),
          fieldBlock(type, 'fee_label', { size: 3.4 }),
          fieldBlock(type, 'planned_end', { size: 3.3 }),
          fieldBlock(type, 'operator', { size: 3.3 }),
          fieldBlock(type, 'room_note', { size: 3.8, bold: true }),
          fieldBlock(type, 'pricing_plan', { size: 3.2, hidden: true }),
          fieldBlock(type, 'co_tags', { size: 3.2, hidden: true }),
          fieldBlock(type, 'overtime_hint', { size: 3.0, hidden: true }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'doc_no', { size: 2.9 }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'room_wait':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '排队等房凭条', { invert: false }),
          fieldBlock(type, 'position', { size: 5.6, bold: true, align: 'center', y: 1.6 }),
          fieldBlock(type, 'tag_code', { size: 4.2, bold: true }),
          fieldBlock(type, 'guest_info', { size: 3.3 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'target_category', { size: 3.5, bold: true }),
          fieldBlock(type, 'queue_total', { size: 3.2 }),
          fieldBlock(type, 'item_name', { size: 3.5, bold: true }),
          fieldBlock(type, 'priority_label', { size: 3.3 }),
          fieldBlock(type, 'created_at', { size: 3.2 }),
          fieldBlock(type, 'wait_no', { size: 3.0 }),
          fieldBlock(type, 'operator', { size: 3.0 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'notice', { size: 2.9 }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'room_wait_held':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.6, 'center', '排房到号 · 请领位', { invert: true }),
          fieldBlock(type, 'held_room', { size: 5.8, bold: true, align: 'center', y: 1.6 }),
          fieldBlock(type, 'room_spec', { size: 3.3, align: 'center' }),
          fieldBlock(type, 'tag_code', { size: 4.2, bold: true }),
          fieldBlock(type, 'guest_info', { size: 3.3 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'item_name', { size: 3.6, bold: true }),
          fieldBlock(type, 'created_at', { size: 3.2 }),
          fieldBlock(type, 'held_at', { size: 3.2 }),
          fieldBlock(type, 'waited_minutes', { size: 3.2 }),
          fieldBlock(type, 'wait_no', { size: 3.0 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'escort_tip', { size: 3.2, bold: true }),
          full('footer', 3, 'center', ''),
        ],
      };
    case 'room_overnight':
      return {
        type,
        blocks: [
          ...brandHead(),
          full('title', 4.4, 'center', '留夜确认单', { invert: false }),
          fieldBlock(type, 'room_code', { size: 5.4, bold: true, y: 1.6 }),
          fieldBlock(type, 'room_spec', { size: 3.3 }),
          fieldBlock(type, 'tag_code', { size: 4.2, bold: true }),
          fieldBlock(type, 'guest_info', { size: 3.3 }),
          divider('line-1', 'line'),
          fieldBlock(type, 'business_date', { size: 3.2 }),
          fieldBlock(type, 'opened_at', { size: 3.2 }),
          fieldBlock(type, 'item_summary', { size: 3.5, bold: true }),
          fieldBlock(type, 'seller', { size: 3.2 }),
          divider('dash-1', 'dash'),
          fieldBlock(type, 'terms', { size: 3.0 }),
          fieldBlock(type, 'doc_no', { size: 2.9 }),
          full('footer', 3, 'center', ''),
        ],
      };
  }
}

const LEGACY_RECEIPT_ROLES = new Set<PrintRole>(['logo', 'brand', 'title', 'meta', 'items', 'summary', 'payments', 'footer', 'field', 'custom', 'art', 'line', 'dash']);

export function layoutIssue(layout: PrintLayout) {
  const label = isLabel(layout.type);
  const standard = originalLayout(layout.type);
  if (new Set(layout.blocks.map((entry) => entry.id)).size !== layout.blocks.length) return '图层编号重复';
  if (label) {
    for (const required of standard.blocks)
      if (!['line', 'dash', 'logo', 'footer'].includes(required.role) && layout.blocks.filter((entry) => entry.role === required.role).length !== 1) return '请保留一个' + printNames[required.role];
  } else {
    const visibleContent = layout.blocks.filter((b) => !b.hidden && !['line', 'dash'].includes(b.role));
    if (visibleContent.length === 0) return '请至少保留一个显示的打印条目';
  }
  const seenFields = new Set<string>();
  const validFields = new Set(printFieldsOf(layout.type).map((f) => f.key));
  for (const entry of layout.blocks) {
    const title = blockLabel(layout.type, entry);
    if (label) {
      if (!standard.blocks.some((original) => original.role === entry.role) && !['custom', 'art', 'line', 'dash', 'logo'].includes(entry.role)) return '不支持的字段';
    } else {
      if (!LEGACY_RECEIPT_ROLES.has(entry.role)) return '不支持的字段';
      if (entry.role === 'field') {
        if (!entry.field || !validFields.has(entry.field)) return '不支持的单据字段';
        if (seenFields.has(entry.field)) return title + '重复添加';
        seenFields.add(entry.field);
      }
    }
    const edge = layout.type === 'portrait' ? 1 : 0;
    if (entry.x < edge || entry.x + entry.w > printWidth(layout.type) - edge + 0.001 || (label && entry.y + entry.h > (layout.type === 'compact' ? 30 : 70) + 0.001)) return title + '超出打印范围';
    if (entry.role === 'qr' && (entry.w < 12 || entry.h !== entry.w)) return '二维码需为至少 12 毫米的正方形';
    if (entry.role === 'art' && !entry.vector) return '请先导入矢量图';
    if ((entry.role === 'title' || (label && entry.role === 'brand')) && !entry.value.trim()) return '请填写' + title;
    if (entry.role === 'custom' && !entry.value.trim()) return '请填写固定文字';
    if (!['line', 'dash', 'art', 'logo', 'qr'].includes(entry.role) && (entry.h < entry.size || entry.w < entry.size * 1.5)) return title + '空间过小';
    if (label)
      for (const other of layout.blocks) {
        if (other === entry) continue;
        if (Math.min(entry.x + entry.w, other.x + other.w) - Math.max(entry.x, other.x) > 0.02 && Math.min(entry.y + entry.h, other.y + other.h) - Math.max(entry.y, other.y) > 0.02)
          return title + '与' + printNames[other.role] + '重叠';
      }
  }
  return '';
}

export function cupFields(data: CupLabels, item: CupLabels['labels'][number], zone: string, type: PrintType): PaperData {
  const { head, place } = cupDestination(data);
  return {
    code: head,
    where: place,
    time: clockTextOf(data.createdAt, zone),
    drink: item.name,
    note: item.note,
    seq: (type === 'portrait' ? '杯序  ' : '') + item.seq + ' / ' + data.total,
    qr: item.drinkUrl,
  };
}

export function sampleFields(type: PrintType, scene: '桌台' | '房间' | '现场' = '现场'): PaperData {
  const code = { 桌台: 'D1004', 房间: 'W301', 现场: 'A001' }[scene];
  if (isLabel(type))
    return {
      code,
      time: '12:30',
      drink: '老椰清补凉',
      note: '少冰 · 三分糖',
      where: scene === '桌台' ? '单号 0001' : '手牌 B505',
      seq: type === 'portrait' ? '杯序  1 / 2' : '1 / 2',
      qr: '汤崎 · 试排样张',
    };
  switch (type) {
    case 'water':
      return {
        fields: {
          station: '小天使水吧',
          pickup_no: code,
          where: 'B505',
          ordered_at: '12:30',
          order_no: 'CD0001',
          order_note: '两份一起出',
          total_count: '共 2 杯',
        },
        rows: [
          { item_name: '□ 老椰清补凉\t×1', item_note: '少冰 · 三分糖', item_flags: '【加急】' },
          { item_name: '□ 冰美式\t×1', item_note: '去冰 · 无糖', item_flags: '' },
        ],
        meta: ['小天使水吧\t12:30', code + '  手牌 B505'],
        items: ['□ 老椰清补凉\t× 1', '少冰 · 三分糖', '□ 冰美式\t× 1', '去冰 · 无糖'],
        summary: ['整单备注\t两份一起出', 'CD0001\t共 2 杯'],
        footer: '测试样张 · 请勿制作',
      };
    case 'fruit':
      return {
        fields: {
          station: '果吧',
          pickup_no: code,
          where: 'B505',
          ordered_at: '12:30',
          order_no: 'CD0001',
          order_note: '两份一起出',
          total_count: '共 2 份',
        },
        rows: [
          { item_name: '□ 时令鲜果拼盘\t×1', item_note: '不放芒果', item_flags: '【打包】' },
          { item_name: '□ 西瓜切盘\t×1', item_note: '去籽', item_flags: '' },
        ],
        meta: ['果吧\t12:30', code + '  手牌 B505'],
        items: ['□ 时令鲜果拼盘\t× 1', '不放芒果', '□ 西瓜切盘\t× 1', '去籽'],
        summary: ['整单备注\t两份一起出', 'CD0001\t共 2 份'],
        footer: '测试样张 · 请勿制作',
      };
    case 'kitchen':
      return {
        fields: {
          station: '02 中厨 · 分单',
          where: '桌 V10',
          guest: '手牌 A8111',
          ordered_at: '14:15',
          posted_by: '店主',
          order_no: 'CD20261230-0009',
          order_note: '不要放香菜',
          total_count: '共 2 道 3 份',
        },
        rows: [
          { item_name: '宫保虾球\t×1', item_note: '不加辣椒', item_flags: '【加急】' },
          { item_name: '蒜蓉粉丝蒸扇贝\t×2', item_note: '少油 · 多蒜蓉', item_flags: '【打包】' },
        ],
        meta: ['02 中厨 · 分单', '桌 V10\t14:15'],
        items: ['宫保虾球\t×1', '备注：不加辣椒', '蒜蓉粉丝蒸扇贝\t×2', '备注：少油 · 多蒜蓉'],
        summary: ['整单备注：不要放香菜', 'CD20261230-0009\t共 2 道 3 份', '下单 14:15 · 店主'],
        footer: '测试样张 · 请勿制作',
      };
    case 'kitchen_change':
      return {
        fields: {
          station: '02 中厨 · 退菜单',
          where: '桌 V10',
          change_note: '客人临时换菜',
          changed_at: '14:22',
          posted_by: '店主',
          order_no: 'CD20261230-0009',
          total_count: '共 1 道 1 份',
        },
        rows: [{ item_name: '宫保虾球\t-1', item_note: '已停做' }],
        meta: ['02 中厨 · 退菜单', '桌 V10\t14:22', '退菜原因：客人临时换菜'],
        items: ['宫保虾球\t-1', '备注：已停做'],
        summary: ['CD20261230-0009\t共 1 道 1 份', '经办 14:22 · 店主'],
        footer: '测试样张 · 请勿制作',
      };
    case 'checkout':
      return {
        brand: '汤崎宝安',
        fields: {
          checkout_no: 'JZ20261230-001',
          business_date: '2026-12-30',
          checkout_time: '2026-12-30 12:30',
          operator: '店主',
          guest_head: '手牌 B505\t会员 张先生',
          stay_info: '在店 4 小时 20 分',
          total_amount: '¥50.00',
          perks_detail: ['整单优惠\t-¥5.00'],
          paid_amount: '¥45.00',
          payments_list: ['微信支付\t¥45.00'],
          wallet_balance: '扣后 本金 ¥800.00 / 赠金 ¥120.00',
          checkout_note: '开票已核对',
        },
        rows: [
          { item_name: '老椰清补凉 ×1\t¥28.00', item_detail: '原价 ¥28.00' },
          { item_name: '冰美式 ×1\t¥22.00', item_detail: '技师 088' },
        ],
        meta: ['手牌 B505\t12:30', '结账单号\tJZ0001'],
        items: ['品名 / 数量\t金额（元）', '老椰清补凉 × 1\t28.00', '冰美式 × 1\t22.00'],
        summary: ['消费合计\t50.00', '本次实付\t45.00'],
        payments: ['整单优惠\t-5.00', '微信支付\t45.00'],
        footer: '测试样张 · 非收款凭证',
      };
    case 'prebill':
      return {
        brand: '汤崎宝安',
        fields: {
          tag_codes: 'A8111',
          guest_count: '共 1 张手牌 · 散客',
          priced_at: '2026-12-30 16:07',
          operator: '店主',
          total_amount: '¥797.00',
          discount_lines: ['单项打折\t-¥99.00', '服务费 10%\t¥69.80'],
          payable_amount: '¥767.00',
          prebill_notice: '预结单不是结账单，实际金额以结账为准',
        },
        rows: [
          { item_name: '【赠】畅玩券 ×1\t¥0.00', item_detail: '原价 ¥99.00 · 实收 ¥0.00' },
          { item_name: '门票 · 24小时纯浴票\t¥698.00', item_detail: '24 小时档' },
        ],
        meta: ['手牌 A8111\t共 1 张手牌', '计价时刻\t2026-12-30 16:07', '收银\t店主'],
        items: ['【赠】畅玩券 × 1\t¥0.00', '门票 · 24小时纯浴票\t¥698.00', '服务费 10%\t¥69.80'],
        summary: ['消费合计\t¥797.00', '预估应付\t¥767.00'],
        footer: '预结单 · 不是结账单，未收款',
      };
    case 'refund':
      return {
        brand: '汤崎宝安',
        fields: {
          refund_no: 'TK20261230-001',
          checkout_no: 'JZ20261230-018',
          target_code: 'A8111',
          refund_time: '2026-12-30 16:20',
          operator: '店主',
          refund_total: '-¥100.00',
          refund_payments: ['现金退回\t¥100.00'],
          refund_reason: '客人调整项目',
        },
        rows: [{ item_name: '泰式古法按摩\t¥100.00', item_detail: '康美 · 只退钱、不退份数' }],
        meta: ['退款单号\tTK20261230-001', '原结账单\tJZ20261230-018', '手牌 A8111\t经办 店主'],
        items: ['泰式古法按摩（只退钱）\t¥100.00'],
        summary: ['退款合计\t-¥100.00'],
        payments: ['现金退回\t¥100.00', '原因：客人调整项目'],
        footer: '客人签字 / 经办签字',
      };
    case 'shift':
      return {
        brand: '汤崎宝安',
        fields: {
          shift_no: 'JB20261230-01',
          business_date: '2026-12-30',
          staff_or_drawer: '林岚',
          shift_period: '09:00 – 18:00',
          opening_cash: '¥1,000.00',
          checkout_summary: ['前台结账 18 张\t¥12,680.00', '  微信 12 笔\t¥8,200.00'],
          recharge_summary: ['会员充值 4 笔\t¥20,000.00'],
          deposit_summary: ['押金现金净额\t¥200.00'],
          wallet_summary: ['储值消费 6 笔\t¥3,450.00'],
          cash_expected: '¥2,450.00',
          cash_counted: '¥2,450.00',
          cash_diff: '账实相符',
          shift_note: '钱箱已清点核对',
        },
        meta: ['班次\tJB20261230-01', '营业日\t2026-12-30', '交班人\t林岚'],
        items: ['备用金\t¥1,000.00', '前台结账 18 张\t¥12,680.00', '会员充值 4 笔\t¥20,000.00'],
        summary: ['应有现金\t¥2,450.00', '实点现金\t¥2,450.00', '核对结论\t账实相符'],
        footer: '交班人签字 / 接班人签字',
      };
    case 'room_open':
      return {
        brand: '汤崎宝安',
        fields: {
          room_code: 'V302',
          room_spec: '3F · 双人按摩房 · 1 位',
          opened_at: '15:41',
          seller: '李娜',
          total_amount: '¥498.00',
          room_note: '力度偏轻',
          overnight_tip: '本房含过夜客人，请签署留夜确认单',
          doc_no: 'KM20261230-008\t2026-12-30 15:41',
        },
        rows: [
          {
            item_guest: '手牌 A8111 · 张先生',
            item_name: '泰式古法按摩（优选）\t×1',
            item_tech: '点钟 · 技师 088 · 待核牌计时',
            item_price: '¥498.00',
          },
        ],
        meta: ['房间号 V302\t开房 15:41', '3F · 双人按摩房 · 1 位', '开单员\t李娜'],
        items: ['手牌 A8111 · 张先生', '泰式古法按摩（优选）\t×1', '点钟 · 技师 088 · 待核牌计时'],
        summary: ['项目挂账参考合计\t¥498.00', '备注：力度偏轻'],
        footer: '领位 / 房间核对',
      };
    case 'room_usage':
      return {
        brand: '汤崎宝安',
        fields: {
          room_code: 'E301',
          tag_code: 'C8567',
          room_spec: 'L3F · 棋牌房 · 1 人',
          opened_at: '15:41',
          fee_label: '¥136.00',
          planned_end: '17:41',
          operator: '店主',
          room_note: '加一壶普洱',
          pricing_plan: '按房间价格表计费',
          co_tags: 'C8567',
          overtime_hint: '起开 2 小时 ¥136',
          doc_no: 'SY20261230-0001\t2026-12-30 15:41',
        },
        meta: ['房间号 E301\t主账手牌 C8567', 'L3F · 棋牌房 · 1 人', '开房时刻 15:41\t标准 ¥136.00'],
        items: ['开单经办\t店主', '备注：加一壶普洱'],
        footer: '客人开房确认',
      };
    case 'room_wait':
      return {
        brand: '汤崎宝安',
        fields: {
          position: '第 03 位',
          tag_code: 'A8111',
          guest_info: 'VIP 优先 · 张先生',
          target_category: '双人按摩房',
          queue_total: '队列共 5 位',
          item_name: '泰式古法按摩（优选）',
          priority_label: 'VIP 2:1 优先',
          created_at: '16:12',
          wait_no: '#W018',
          operator: '李娜',
          notice: '空房查房完成后系统自动为您留房',
        },
        meta: ['当前排位 第 03 位\t手牌 A8111', '双人按摩房 · 队列共 5 位', '取号 16:12\t编号 #W018'],
        items: ['目标房型\t双人按摩房', '意向项目\t泰式古法按摩（优选）', '排队队列\tVIP 2:1 优先'],
        footer: '康美接待台',
      };
    case 'room_wait_held':
      return {
        brand: '汤崎宝安',
        fields: {
          held_room: 'V302',
          room_spec: '3F · 双人按摩房 · 仅限本手牌',
          tag_code: 'A8111',
          guest_info: 'VIP 优先 · 张先生',
          item_name: '泰式古法按摩（优选）',
          created_at: '16:12',
          held_at: '16:30',
          waited_minutes: '18 分钟',
          wait_no: '#W018',
          escort_tip: '请礼宾尽快通知客人并引导进房',
        },
        meta: ['已留房间 V302\t手牌 A8111', '3F · 双人按摩房 · 仅限本手牌', '取号 16:12\t留房 16:30'],
        items: ['预约项目\t泰式古法按摩（优选）', '已等时长\t18 分钟', '请礼宾尽快通知客人并引导进房'],
        footer: '领位员签收 · 康美接待台',
      };
    case 'room_overnight':
      return {
        brand: '汤崎宝安',
        fields: {
          room_code: 'V302',
          room_spec: '3F · 双人按摩房',
          tag_code: 'A8111',
          guest_info: '张先生 · 金卡会员',
          business_date: '2026-12-30',
          opened_at: '23:20',
          item_summary: '泰式古法按摩 ×1',
          seller: '李娜',
          terms: ['1. 请出示本人有效身份证件核验', '2. 贵重物品请寄存前台保险箱', '3. 离房结账请交还手牌'],
          doc_no: 'KM20261230-008',
        },
        meta: ['过夜房间 V302\t手牌 A8111', '3F · 双人按摩房 · 登记 2026-12-30', '开房 23:20\t开单员 李娜'],
        items: ['已开项目\t泰式古法按摩 ×1', '1. 请出示本人有效身份证件核验', '2. 贵重物品请寄存前台保险箱'],
        footer: '客人本人签字 / 联系手机',
      };
  }
}
