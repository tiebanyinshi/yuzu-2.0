import { clockTextOf } from './business-date';
import type { CupLabels } from './dining';
import { cupDestination } from './touchill-print';
export const printTypes = { compact: '杯贴 · 40 × 30', portrait: '杯贴 · 50 × 70', water: '水吧制作单', fruit: '果吧制作单', checkout: '顾客结账单' } as const;
export type PrintType = keyof typeof printTypes;
export const printKeys = Object.keys(printTypes) as PrintType[];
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
  const bill = type === 'checkout';
  const full = (role: PrintRole, size: number, align: PrintBlock['align'] = 'left', value = '') => block(role, 1, 1.4, 70, Math.ceil(size * 1.5), size, align, value);
  return {
    type,
    blocks: [
      ...(bill ? [block('logo', 31, 2, 10, 12.6), full('brand', 5, 'center')] : []),
      { ...full('title', 4.4, 'center', bill ? '结 账 单' : '制作单'), invert: !bill },
      full('meta', 3.3),
      block('line', 1, 2, 70, 0.4),
      full('items', bill ? 3.5 : 4.4),
      block('dash', 1, 2, 70, 0.25),
      full('summary', bill ? 4.8 : 3.7),
      ...(bill ? [full('payments', 3.4)] : []),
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
  const fruit = type === 'fruit';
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
  if (type === 'checkout')
    return {
      brand: '汤崎',
      meta: ['手牌 B505\t12:30', '结账单号\tJZ0001'],
      items: ['品名 / 数量\t金额（元）', '老椰清补凉 × 1\t28.00', '冰美式 × 1\t22.00'],
      summary: ['消费合计\t50.00', '本次实付\t45.00'],
      payments: ['整单优惠\t-5.00', '微信支付\t45.00'],
      footer: '测试样张 · 非收款凭证',
    };
  return {
    meta: [(fruit ? '果吧' : '小天使水吧') + '\t12:30', code + '  手牌 B505'],
    items: fruit ? ['□ 时令鲜果拼盘\t× 1', '不放芒果', '□ 西瓜切盘\t× 1', '去籽'] : ['□ 老椰清补凉\t× 1', '少冰 · 三分糖', '□ 冰美式\t× 1', '去冰 · 无糖'],
    summary: ['整单备注\t两份一起出', 'CD0001\t共 2 ' + (fruit ? '份' : '杯')],
    footer: '测试样张 · 请勿制作',
  };
}
