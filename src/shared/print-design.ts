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
  custom: '固定文字',
  art: '矢量插图',
} as const;
export type PrintRole = keyof typeof printNames;
export interface VectorMark {
  box: [number, number, number, number];
  paths: { d: string; white: boolean; matrix: [number, number, number, number, number, number] }[];
}
export interface PrintBlock {
  id: string;
  role: PrintRole;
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
export type PaperData = Partial<Record<PrintRole, string | string[]>>;
export const isLabel = (type: PrintType) => type === 'compact' || type === 'portrait';
export const printWidth = (type: PrintType) => (type === 'compact' ? 40 : type === 'portrait' ? 50 : 72);
export const labelType = (width: number, height: number) => (width === 40 && height === 30 ? 'compact' : width === 50 && height === 70 ? 'portrait' : null);
export function block(role: PrintRole, x: number, y: number, w: number, h: number, size = 3, align: PrintBlock['align'] = 'left', value = ''): PrintBlock {
  return { id: role, role, x, y, w, h, size, bold: ['code', 'drink', 'seq', 'items', 'title', 'summary', 'brand'].includes(role), face: 'sans', align, invert: role === 'code', value };
}

const DEFAULT_TITLES: Record<Exclude<PrintType, 'compact' | 'portrait'>, { text: string; invert: boolean; withBrand: boolean; withPayments: boolean; withSummary: boolean }> = {
  water: { text: '制作单', invert: true, withBrand: false, withPayments: false, withSummary: true },
  fruit: { text: '制作单', invert: true, withBrand: false, withPayments: false, withSummary: true },
  kitchen: { text: '后厨出品单', invert: true, withBrand: false, withPayments: false, withSummary: true },
  kitchen_change: { text: '后厨变更单', invert: true, withBrand: false, withPayments: false, withSummary: true },
  checkout: { text: '结 账 单', invert: false, withBrand: true, withPayments: true, withSummary: true },
  prebill: { text: '预 结 单', invert: false, withBrand: true, withPayments: false, withSummary: true },
  refund: { text: '退 款 单', invert: true, withBrand: true, withPayments: true, withSummary: true },
  shift: { text: '交 班 表', invert: false, withBrand: true, withPayments: false, withSummary: true },
  room_open: { text: '康美开房单', invert: true, withBrand: true, withPayments: false, withSummary: true },
  room_usage: { text: '棋牌房开房单', invert: true, withBrand: true, withPayments: false, withSummary: false },
  room_wait: { text: '排队等房凭条', invert: false, withBrand: true, withPayments: false, withSummary: false },
  room_wait_held: { text: '排房到号 · 请领位', invert: true, withBrand: true, withPayments: false, withSummary: false },
  room_overnight: { text: '留夜确认单', invert: false, withBrand: true, withPayments: false, withSummary: false },
};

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
  const cfg = DEFAULT_TITLES[type];
  const isKitchenSlip = type === 'kitchen' || type === 'kitchen_change';
  const isSlipTicket = type === 'water' || type === 'fruit' || isKitchenSlip;
  const full = (role: PrintRole, size: number, align: PrintBlock['align'] = 'left', value = '') => block(role, 1, 1.4, 70, Math.ceil(size * 1.5), size, align, value);
  return {
    type,
    blocks: [
      ...(cfg.withBrand ? [block('logo', 31, 2, 10, 12.6), full('brand', 5, 'center')] : []),
      { ...full('title', 4.4, 'center', cfg.text), invert: cfg.invert },
      full('meta', isKitchenSlip ? 4.0 : 3.3),
      block('line', 1, 2, 70, 0.4),
      full('items', isKitchenSlip ? 4.6 : isSlipTicket ? 4.4 : 3.5),
      block('dash', 1, 2, 70, 0.25),
      ...(cfg.withSummary ? [full('summary', type === 'checkout' || type === 'refund' ? 4.8 : isKitchenSlip ? 4.2 : 3.7)] : []),
      ...(cfg.withPayments ? [full('payments', 3.4)] : []),
      full('footer', 3, 'center', ''),
    ],
  };
}
export function layoutIssue(layout: PrintLayout) {
  const label = isLabel(layout.type);
  const standard = originalLayout(layout.type);
  if (new Set(layout.blocks.map((entry) => entry.id)).size !== layout.blocks.length) return '图层编号重复';
  for (const required of standard.blocks)
    if (!['line', 'dash', 'logo', 'footer'].includes(required.role) && layout.blocks.filter((entry) => entry.role === required.role).length !== 1) return '请保留一个' + printNames[required.role];
  for (const entry of layout.blocks) {
    const title = printNames[entry.role];
    if (!standard.blocks.some((original) => original.role === entry.role) && !['custom', 'art', 'line', 'dash', 'logo'].includes(entry.role)) return '不支持的字段';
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
        meta: ['小天使水吧\t12:30', code + '  手牌 B505'],
        items: ['□ 老椰清补凉\t× 1', '少冰 · 三分糖', '□ 冰美式\t× 1', '去冰 · 无糖'],
        summary: ['整单备注\t两份一起出', 'CD0001\t共 2 杯'],
        footer: '测试样张 · 请勿制作',
      };
    case 'fruit':
      return {
        meta: ['果吧\t12:30', code + '  手牌 B505'],
        items: ['□ 时令鲜果拼盘\t× 1', '不放芒果', '□ 西瓜切盘\t× 1', '去籽'],
        summary: ['整单备注\t两份一起出', 'CD0001\t共 2 份'],
        footer: '测试样张 · 请勿制作',
      };
    case 'kitchen':
      return {
        meta: ['02 中厨 · 分单', '桌 V10\t14:15'],
        items: ['宫保虾球\t×1', '备注：不加辣椒', '蒜蓉粉丝蒸扇贝\t×2', '备注：少油 · 多蒜蓉'],
        summary: ['整单备注：不要放香菜', 'CD20261230-0009\t共 2 道 3 份', '下单 14:15 · 店主'],
        footer: '测试样张 · 请勿制作',
      };
    case 'kitchen_change':
      return {
        meta: ['02 中厨 · 退菜单', '桌 V10\t14:22', '退菜原因：客人临时换菜'],
        items: ['宫保虾球\t-1', '备注：已停做'],
        summary: ['CD20261230-0009\t共 1 道 1 份', '经办 14:22 · 店主'],
        footer: '测试样张 · 请勿制作',
      };
    case 'checkout':
      return {
        brand: '汤崎',
        meta: ['手牌 B505\t12:30', '结账单号\tJZ0001'],
        items: ['品名 / 数量\t金额（元）', '老椰清补凉 × 1\t28.00', '冰美式 × 1\t22.00'],
        summary: ['消费合计\t50.00', '本次实付\t45.00'],
        payments: ['整单优惠\t-5.00', '微信支付\t45.00'],
        footer: '测试样张 · 非收款凭证',
      };
    case 'prebill':
      return {
        brand: '汤崎宝安',
        meta: ['手牌 A8111\t共 1 张手牌', '计价时刻\t2026-12-30 16:07', '收银\t店主'],
        items: ['【赠】畅玩券 × 1\t¥0.00', '门票 · 24小时纯浴票\t¥698.00', '服务费 10%\t¥69.80'],
        summary: ['消费合计\t¥797.00', '预估应付\t¥767.00'],
        footer: '预结单 · 不是结账单，未收款',
      };
    case 'refund':
      return {
        brand: '汤崎宝安',
        meta: ['退款单号\tTK20261230-001', '原结账单\tJZ20261230-018', '手牌 A8111\t经办 店主'],
        items: ['泰式古法按摩（只退钱）\t¥100.00'],
        summary: ['退款合计\t-¥100.00'],
        payments: ['现金退回\t¥100.00', '原因：客人调整项目'],
        footer: '客人签字 / 经办签字',
      };
    case 'shift':
      return {
        brand: '汤崎宝安',
        meta: ['班次\tJB20261230-01', '营业日\t2026-12-30', '交班人\t林岚'],
        items: ['备用金\t¥1,000.00', '前台结账 18 张\t¥12,680.00', '会员充值 4 笔\t¥20,000.00'],
        summary: ['应有现金\t¥2,450.00', '实点现金\t¥2,450.00', '核对结论\t账实相符'],
        footer: '交班人签字 / 接班人签字',
      };
    case 'room_open':
      return {
        brand: '汤崎宝安',
        meta: ['房间号 V302\t开房 15:41', '3F · 双人按摩房 · 1 位', '开单员\t李娜'],
        items: ['手牌 A8111 · 张先生', '泰式古法按摩（优选）\t×1', '点钟 · 技师 088 · 待核牌计时'],
        summary: ['项目挂账参考合计\t¥498.00', '备注：力度偏轻'],
        footer: '领位 / 房间核对 · KM20261230-008',
      };
    case 'room_usage':
      return {
        brand: '汤崎宝安',
        meta: ['房间号 E301\t主账手牌 C8567', 'L3F · 棋牌房 · 1 人', '开房时刻 15:41\t标准 ¥136.00'],
        items: ['开单经办\t店主', '备注：加一壶普洱'],
        footer: '客人开房确认 · SY20261230-0001',
      };
    case 'room_wait':
      return {
        brand: '汤崎宝安',
        meta: ['当前排位 第 03 位\t手牌 A8111', '双人按摩房 · 队列共 5 位', '取号 16:12\t编号 #W018'],
        items: ['目标房型\t双人按摩房', '意向项目\t泰式古法按摩（优选）', '排队队列\tVIP 2:1 优先'],
        footer: '房间空出系统自动留房 · 康美接待台',
      };
    case 'room_wait_held':
      return {
        brand: '汤崎宝安',
        meta: ['已留房间 V302\t手牌 A8111', '3F · 双人按摩房 · 仅限本手牌', '取号 16:12\t留房 16:30'],
        items: ['预约项目\t泰式古法按摩（优选）', '已等时长\t18 分钟', '请礼宾尽快领位进房'],
        footer: '领位员签收 · 排队单 #W018',
      };
    case 'room_overnight':
      return {
        brand: '汤崎宝安',
        meta: ['过夜房间 V302\t手牌 A8111', '3F · 双人按摩房 · 登记 2026-12-30', '开房 23:20\t开单员 李娜'],
        items: ['已开项目\t泰式古法按摩 ×1', '1. 请出示本人有效身份证件核验', '2. 贵重物品请寄存前台保险箱'],
        footer: '客人本人签字 / 联系手机',
      };
  }
}
