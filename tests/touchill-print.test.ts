import { describe, it, expect, vi } from 'vitest';
import { test } from './steps';
import { layoutIssue, originalLayout, printFieldsOf, printGroupOf, printGroups, printKeys, sampleFields } from '../src/shared/print-design';
import { formatFieldLines, rectangles } from '../src/shared/print-painter';
import { printRaster } from '../src/server/devices/print-raster';
import { encode } from 'uqr';
import { cupDestination, touchillCup, touchillMark, touchillMarkVector } from '../src/shared/touchill-print';
import { receiptPaid } from '../src/shared/print';
import { buildCupLabels, cupLabelOptionsOf } from '../src/server/devices/cup-labels';
import { buildKitchenTicket, type KitchenTicketDoc } from '../src/server/devices/kitchen-slip';
import { buildKitchenSlipV2Model, renderKitchenSlipV2Mono } from '../src/server/devices/kitchen-slip-raster';
import { decodePrintedText } from '../src/server/devices/escpos';
import { PRINT_PAYLOAD_MAX_BYTES } from '../src/shared/devices';

const zone = 'Asia/Shanghai';
const cup = { drinkUrl: 'https://tea.example/d/1-33-abcdefgh1234', seq: 1, name: '老椰清补凉', note: '少冰 · 三分糖' };
const order = { where: '手牌 B505', orderNo: 'CD20261213-0001', pickupNo: 1, createdAt: '2026-12-13T04:30:00Z', total: 2, labels: [cup, { seq: 2, name: '冰美式', note: '无糖' }] };
const opts = cupLabelOptionsOf({ touchill: true }, zone);

describe('汤崎 C 款', () => {
  it('无系统字体时，已发布的 40×30 杯贴在发给打印机的位图里逐字印出中文', () => {
    // 模拟精简运行镜像。只检查整张图非空会漏掉只剩数字、分隔线和商标的情况。
    vi.stubEnv('DISABLE_SYSTEM_FONTS_LOAD', '1');
    try {
      const compact = originalLayout('compact');
      const name = '手打米麻薯水牛奶';
      const data = { ...order, pickupNo: 4, total: 1, prints: { compact }, labels: [{ name, seq: 1, note: '少冰' }] };
      const payload = buildCupLabels(data, { ...opts, labelWidthMm: 40, labelHeightMm: 30 });
      const header = 'BITMAP 0,0,40,240,0,';
      expect(payload.includes(header)).toBe(true);
      const bitmap = payload.subarray(payload.indexOf(header) + header.length);
      // TSPL 位图中 0 是黑点。按实际版式框截取，避免把附近的横线当作字。
      for (const [role, text] of [
        ['brand', '小天使水吧'],
        ['drink', name],
        ['note', '少冰'],
        ['where', '手牌'],
      ] as const) {
        const block = compact.blocks.find((b) => b.role === role)!;
        const left = Math.round(block.x * 8);
        const top = Math.round(block.y * 8);
        const advance = Math.min(Math.round(block.size * 8), Math.floor(Math.round(block.w * 8) / text.length));
        for (let i = 0; i < text.length; i++) {
          let ink = 0;
          for (let y = top; y < top + Math.round(block.h * 8); y++)
            for (let x = left + i * advance + 2; x < left + (i + 1) * advance - 2; x++) if (!(bitmap[y * 40 + (x >> 3)]! & (128 >> (x % 8)))) ink++;
          expect(ink, role + ' ' + text[i]).toBeGreaterThan(8);
        }
      }
      // 同步核对 V2 极简高定厨房/水吧光栅单在无系统字体镜像下也能清晰落墨中文（顶栏、桌号、菜名与底部）
      for (const sample of [
        { ...ticket, stationName: '01 中厨总单', title: '总单', where: '桌 A08', pickupNo: undefined },
        { ...ticket, stationName: '09 海鲜', title: '退菜单', change: { kind: 'void' as const, note: '客人换菜' } },
        { ...ticket, stationName: '小天使水吧', title: '厨房单' },
      ]) {
        const mono = renderKitchenSlipV2Mono(sample, meta)!;
        expect(mono).not.toBeNull();
        expect(mono.width).toBe(576);
        // 整张单应有充足像素墨量（不仅剩分隔线与数字），且切分成 ESC/POS 指令不超上限
        let totalInk = 0;
        for (const b of mono.bytes) {
          let v = b;
          while (v) {
            totalInk += v & 1;
            v >>= 1;
          }
        }
        expect(totalInk, sample.stationName).toBeGreaterThan(6000);
        const esc = buildKitchenTicket(sample, meta);
        expect(esc.includes(Buffer.from([0x1d, 0x76, 0x30])), sample.stationName).toBe(true);
        expect(esc.length, sample.stationName).toBeLessThanOrEqual(PRINT_PAYLOAD_MAX_BYTES - 2048);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('桌号、房号、现场取餐号，没发号时显示完整出品单号', () => {
    expect(cupDestination({ ...order, where: '桌 D1004' })).toEqual({ head: 'D1004', kind: '桌台', place: '单号 0001' });
    expect(cupDestination({ ...order, deliverRoom: 'W301' })).toEqual({ head: 'W301', kind: '房间', place: '手牌 B505' });
    expect(cupDestination(order)).toEqual({ head: 'A001', kind: '取餐', place: '手牌 B505' });
    expect(cupDestination({ ...order, pickupNo: null }).head).toBe(order.orderNo);
  });
  for (const paper of [
    { widthMm: 40, heightMm: 30 },
    { widthMm: 50, heightMm: 70 },
  ]) {
    it('版面、二维码与打印指令 ' + paper.widthMm, () => {
      for (const sample of [order, { ...order, where: '桌 D1004' }, { ...order, deliverRoom: 'W301' }, { ...order, pickupNo: null }]) {
        const layout = touchillCup(sample, cup, paper, zone)!;
        const words = layout.parts.filter((part) => part.kind === 'text');
        expect(
          words
            .filter((word) => word.white)
            .map((word) => word.content)
            .join(''),
        ).toBe(cupDestination(sample).head);
        expect(words.map((word) => word.content)).toEqual(expect.arrayContaining(['12:30', '1/2', cup.name, cup.note]));
        expect(words.map((word) => word.content)).not.toContain(cupDestination(sample).kind);
        for (const part of layout.parts) {
          const shape = part.kind === 'image' ? part.image : part;
          expect(part.left).toBeGreaterThanOrEqual(0);
          expect(part.left + shape.width).toBeLessThanOrEqual(layout.width);
          expect(part.top + shape.height).toBeLessThanOrEqual(layout.height);
        }
        const qr = layout.parts.filter((part) => part.kind === 'image').at(-1)!.image;
        const blank = touchillCup(sample, { ...cup, drinkUrl: undefined }, paper, zone)!;
        expect(blank.parts.filter((part) => part.kind === 'image')).toHaveLength(1);
        const expected = encode(cup.drinkUrl, { ecc: 'M', border: 0 });
        const scale = qr.height / expected.size;
        const pixels = Array.from({ length: expected.size }, (_, row) =>
          Array.from({ length: expected.size }, (_, col) => Boolean(qr.bytes[scale * row * (qr.width / 8) + ((scale * col) >> 3)]! & (128 >> ((scale * col) % 8)))),
        );
        expect(pixels).toEqual(expected.data);
        const packed = buildCupLabels(sample, { ...opts, labelWidthMm: paper.widthMm, labelHeightMm: paper.heightMm });
        expect(packed.includes(Buffer.from(qr.bytes.map((value) => 255 - value)))).toBe(true);
        expect(packed.toString('latin1').match(/PRINT 1,1/g)).toHaveLength(2);
        expect(packed.toString('latin1').match(/REVERSE /g)).toHaveLength(2);
      }
    });
  }
  it('未开启时不加码，超长备注回到通用排版并保留送达房号', () => {
    expect(buildCupLabels(order, { ...opts, touchill: false }).includes('BITMAP')).toBe(false);
    const bytes = buildCupLabels({ ...order, deliverRoom: 'W301', labels: [{ ...cup, note: '少冰'.repeat(40) }] }, opts);
    expect(bytes.includes('BITMAP')).toBe(false);
    expect(bytes.includes('W301')).toBe(true);
  });
});

const meta = { production: false, instanceLabel: '测试', timeZone: zone, touchill: true };
const ticket: KitchenTicketDoc = {
  stationName: '水吧',
  title: '厨房单',
  where: order.where,
  guest: null,
  orderNo: order.orderNo,
  orderedAt: new Date(order.createdAt),
  postedBy: '小林',
  orderNote: '分开装',
  reason: 'first',
  pickupNo: 1,
  lines: [{ ...cup, quantity: 1, urgent: true, hold: true, takeaway: true, parts: [] }],
};
test('汤崎 80 毫米单据', async ({ step }) => {
  await step('全部 15 套分类模板可输出，长票据不截断', () => {
    const grouped = printGroups.flatMap((g) => g.types);
    expect(grouped).toHaveLength(printKeys.length);
    expect(new Set(grouped).size).toBe(printKeys.length);
    for (const g of printGroups) {
      for (const k of g.types) expect(printGroupOf(k)).toBe(g.id);
    }
    for (const type of printKeys) {
      const layout = originalLayout(type);
      expect(layoutIssue(layout)).toBe('');
      const image = printRaster(layout, sampleFields(type));
      expect(image?.bytes.some(Boolean), type).toBe(true);
      expect(image?.width).toBe(type === 'portrait' ? 384 : type === 'compact' ? 320 : 576);
    }
    // 细粒度字段编辑：逐条隐藏、前缀修改、明细子字段按行独立渲染且空值自动折叠
    expect(printFieldsOf('room_open').map((f) => f.key)).toEqual(expect.arrayContaining(['room_code', 'seller', 'item_guest', 'item_name', 'item_tech', 'total_amount', 'room_note']));
    expect(formatFieldLines('V302', '房号：', false)).toEqual(['房号：V302']);
    expect(formatFieldLines('李娜', '开单员', true)).toEqual(['开单员\t李娜']);
    expect(formatFieldLines('', '备注：', false)).toEqual([]);
    const roomOpenLayout = originalLayout('room_open');
    const twoGuests = {
      ...sampleFields('room_open'),
      rows: [
        { item_guest: '手牌 A8111 · 张先生', item_name: '泰式古法按摩\t×1', item_tech: '点钟 · 技师 088' },
        { item_guest: '手牌 A8112 · 李女士', item_name: '足底舒缓\t×1', item_tech: '轮钟 · 技师 066' },
      ],
    };
    const fullFrame = rectangles(roomOpenLayout, twoGuests);
    expect(fullFrame.boxes.filter((b) => b.entry.field === 'item_guest')).toHaveLength(2);
    expect(fullFrame.boxes.filter((b) => b.entry.field === 'item_tech')).toHaveLength(2);
    const hideTech = { ...roomOpenLayout, blocks: roomOpenLayout.blocks.map((b) => (b.field === 'item_tech' ? { ...b, hidden: true } : b)) };
    expect(layoutIssue(hideTech)).toBe('');
    const hiddenFrame = rectangles(hideTech, twoGuests);
    expect(hiddenFrame.boxes.filter((b) => b.entry.field === 'item_tech')).toHaveLength(0);
    expect(hiddenFrame.height).toBeLessThan(fullFrame.height);
    // 棋牌 / 包房开房单默认隐藏计费方案、同房手牌、计费说明，但随时可在设计页一键开启
    const usageLayout = originalLayout('room_usage');
    for (const key of ['pricing_plan', 'co_tags', 'overtime_hint']) {
      expect(usageLayout.blocks.find((b) => b.field === key)?.hidden).toBe(true);
    }
    const layout = originalLayout('water');
    expect(buildKitchenTicket(ticket, { ...meta, layout }).includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
    const long = { ...ticket, lines: Array(90).fill(ticket.lines[0]) };
    expect(buildKitchenTicket(long, { ...meta, layout })).toEqual(buildKitchenTicket(long, meta));
  });
  await step('制作单保留档口、补充说明与做法，果吧不冒用水吧叫号', () => {
    for (const stationName of ['小天使水吧', '果吧']) {
      const sample = { ...ticket, stationName };
      // 80mm 汤崎样式默认走 V2 光栅版
      const v2 = buildKitchenTicket(sample, meta);
      expect(v2.includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
      const model = buildKitchenSlipV2Model(sample, meta);
      expect(model.header).toEqual({ kind: 'pill', pillText: '制作单', pillStyle: 'dark', stationName });
      expect(model.hero.code === 'A001').toBe(stationName === '小天使水吧');
      expect(model.nonProdBanner).toContain('不是正式服');
      // 回退原生文本版同样保留全部信息，果吧不冒用水吧叫号
      const text = decodePrintedText(buildKitchenTicket(sample, { ...meta, plainText: true }));
      for (const term of ['制作单', stationName, '手牌 B505', '加急', '等叫', '打包', '分开装', cup.note, order.orderNo, '不是正式服']) expect(text).toContain(term);
      expect(text.includes('A001')).toBe(stationName === '小天使水吧');
    }
  });
  await step('保留退菜单、非吧台和窄纸样式', () => {
    const kitchenSample = { ...ticket, stationName: '中厨' };
    const voidSample = { ...ticket, change: { kind: 'void' as const, note: '退菜' } };
    expect(buildKitchenSlipV2Model(kitchenSample, meta).header).toEqual({ kind: 'pill', pillText: '厨房单', pillStyle: 'dark', stationName: '中厨' });
    expect(buildKitchenSlipV2Model(voidSample, meta).header).toEqual({ kind: 'change', barTitle: '退 菜 · 停 做', stationName: '水吧' });
    for (const sample of [kitchenSample, voidSample]) {
      expect(buildKitchenTicket(sample, meta).includes(Buffer.from([0x1d, 0x76, 0x30]))).toBe(true);
      expect(decodePrintedText(buildKitchenTicket(sample, { ...meta, plainText: true }))).not.toContain('制作单');
    }
    expect(buildKitchenTicket(ticket, { ...meta, paperWidth: 58 })).toEqual(buildKitchenTicket(ticket, { ...meta, touchill: false, paperWidth: 58 }));
  });
  await step('实付沿用收款方式口径，挂账、抵扣和作废不能算进来', () => {
    const payments = [
      { method: 'on_account' as const, amount: 2000 },
      { method: 'discount' as const, amount: 500 },
      { method: 'wechat' as const, amount: 4500 },
    ];
    expect(receiptPaid({ status: 'completed', payments })).toBe(4500);
    expect(receiptPaid({ status: 'voided', payments })).toBeNull();
    expect(receiptPaid({ status: 'completed', payments: payments.slice(0, 2) })).toBeNull();
  });
  await step('新版汤崎 TANGQI 标志矢量与热敏点阵在杯贴与结账单均可正常渲染', () => {
    expect(touchillMarkVector.paths.length).toBeGreaterThan(8);
    expect(touchillMarkVector.box[2]).toBeGreaterThan(0);
    expect(touchillMarkVector.box[3]).toBeGreaterThan(touchillMarkVector.box[2]);
    expect(touchillMark.width).toBe(72);
    expect(touchillMark.height).toBe(91);
    const hasInk = (img: { width: number; bytes: Uint8Array }, y0: number, y1: number) => {
      const stride = img.width / 8;
      for (let r = y0; r < y1; r++) if (img.bytes.subarray(r * stride, (r + 1) * stride).some(Boolean)) return true;
      return false;
    };
    expect(hasInk(touchillMark, 0, 70)).toBe(true);
    expect(hasInk(touchillMark, 78, 91)).toBe(true);
    for (const type of ['compact', 'portrait', 'checkout'] as const) {
      const layout = originalLayout(type);
      const logo = layout.blocks.find((b) => b.role === 'logo')!;
      const img = printRaster(layout, sampleFields(type))!;
      const trim = type === 'portrait' ? 8 : 0;
      const stride = img.width / 8;
      let ink = 0;
      const top = Math.round((type === 'checkout' ? logo.y + 1.5 : logo.y) * 8);
      const bottom = top + Math.round(logo.h * 8);
      const left = Math.round(logo.x * 8) - trim;
      const right = left + Math.round(logo.w * 8);
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) if (img.bytes[y * stride + (x >> 3)]! & (128 >> (x % 8))) ink++;
      expect(ink, type + ' logo ink').toBeGreaterThan(100);
    }
  });
});
