// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房单的版式。不要数据库。
import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { buildKitchenTicket, kitchenWhere, type KitchenTicketDoc } from '../src/server/devices/kitchen-slip';
import { buildKitchenSlipV2Model, renderKitchenSlipV2Mono } from '../src/server/devices/kitchen-slip-raster';
import { decodePrintedText } from '../src/server/devices/escpos';
import { finishSlip } from '../src/server/devices/slips';
import { PRINT_PAYLOAD_MAX_BYTES } from '../src/shared/devices';
import { KITCHEN_REPRINT_TITLES } from '../src/shared/kitchen-print';
import { originalLayout } from '../src/shared/print-design';

const meta = { instanceLabel: '演示库', production: false, timeZone: 'Asia/Shanghai' };
const doc = (p: Partial<KitchenTicketDoc> = {}): KitchenTicketDoc => ({
  stationName: '中厨',
  title: '厨房单',
  where: '桌 A08',
  guest: '手牌 A8060',
  orderNo: 'CD20261206-0012',
  orderedAt: new Date('2026-12-06T12:03:00+08:00'),
  postedBy: '小王',
  orderNote: '',
  reason: 'first',
  lines: [
    { name: '宫保鸡丁', quantity: 3, note: '少辣', urgent: false, hold: false, takeaway: false, parts: [] },
    { name: '双人套餐', quantity: 1, note: '', urgent: true, hold: true, takeaway: true, parts: [{ name: '米饭', quantity: 2 }] },
  ],
  ...p,
});
const text = (d: KitchenTicketDoc, m: Partial<typeof meta & { production: boolean; paperWidth: 58 | 80 }> = {}) => decodePrintedText(buildKitchenTicket(d, { ...meta, ...m }));

test('厨房单版式', async ({ step }) => {
  await step('断网补单（第 3b 批）：单头写「断网补单 · 平板 12:03 下的」；当场下的单不写', () => {
    expect(text(doc({ offlineAt: new Date('2026-12-06T11:41:00+08:00') }))).toContain('【断网补单 · 平板 11:41 下的】');
    expect(text(doc())).not.toContain('断网补单');
    expect(text(doc({ offlineAt: null }))).not.toContain('断网补单');
  });
  await step('档口、送到哪、单号与下单时间、一道道菜（×份数）、加急等叫打包、套餐含什么、合计', () => {
    const t = text(doc());
    for (const s of [
      '中厨',
      '厨 房 单',
      '桌 A08',
      '手牌 A8060',
      '单号 CD20261206-0012',
      '下单 12:03',
      '小王',
      '宫保鸡丁',
      '×3',
      '少辣',
      '【加急】',
      '双人套餐',
      '【等叫：服务员起菜后再做】',
      '【打包】',
      '含：米饭 ×2',
      '共 2 道 4 份',
    ]) {
      expect(t, s).toContain(s);
    }
    // 先档口、再桌号、再菜
    expect(t.indexOf('中厨')).toBeLessThan(t.indexOf('桌 A08'));
    expect(t.indexOf('桌 A08')).toBeLessThan(t.indexOf('宫保鸡丁'));
  });
  await step('不是正式服的单写明；正式服不写', () => {
    expect(text(doc())).toContain('演示库 · 不是正式服');
    expect(text(doc(), { production: true, instanceLabel: '正式服' })).not.toContain('不是正式服');
  });
  await step('补打的单头写为什么补（缺纸的写可能重复），不写「厨 房 单」', () => {
    for (const reason of ['paper_out', 'interrupted', 'manual'] as const) {
      const t = text(doc({ reason }));
      expect(t).toContain(KITCHEN_REPRINT_TITLES[reason]);
      expect(t).not.toContain('厨 房 单');
    }
    expect(KITCHEN_REPRINT_TITLES.paper_out).toContain('可能重复');
  });
  await step('整单备注（显示在最下面一行）、套餐在别的档口单独出的一样写是哪个套餐的', () => {
    const t = text(doc({ orderNote: '都要打包', lines: [{ name: '柠檬茶', quantity: 1, note: '', urgent: false, hold: false, takeaway: false, parts: [], comboOf: '双人套餐' }] }));
    expect(t).toContain('整单备注：都要打包');
    expect(t).toContain('（双人套餐）柠檬茶');
    expect(t).toContain('共 1 道 1 份');
    // 店主 2026-12-31：整单备注在最下面一行（晚于合计行）
    expect(t.indexOf('共 1 道 1 份')).toBeLessThan(t.indexOf('整单备注：都要打包'));
  });
  await step('58 毫米纸：菜名长的折行，份数照样打出来', () => {
    const long = '秘制香辣小龙虾配手工面加蒜蓉粉丝';
    const t = text(doc({ lines: [{ name: long, quantity: 12, note: '', urgent: false, hold: false, takeaway: false, parts: [] }] }), { paperWidth: 58 });
    expect(t.replace(/\s/g, '')).toContain(long);
    expect(t).toContain('×12');
  });
  await step('送到哪：桌号 > 房号 > 手牌 > 送到 > 散客', () => {
    expect(kitchenWhere({ tableName: 'A08', tagCode: 'A8060', deliverRoom: 'W301', deliverTo: '' })).toBe('桌 A08');
    expect(kitchenWhere({ tableName: null, tagCode: 'A8060', deliverRoom: 'W301', deliverTo: '' })).toBe('房 W301');
    expect(kitchenWhere({ tableName: null, tagCode: 'A8060', deliverRoom: '', deliverTo: '' })).toBe('手牌 A8060');
    // 平板刷手牌下单（送到哪张桌也记着）：桌号和手牌都写
    expect(kitchenWhere({ tableName: null, tagCode: 'A8060', deliverRoom: '', deliverTo: 'P1' })).toBe('P1 桌 · 手牌 A8060');
    expect(kitchenWhere({ tableName: null, tagCode: null, deliverRoom: '', deliverTo: '客房 8012' })).toBe('客房 8012');
    expect(kitchenWhere({ tableName: null, tagCode: null, deliverRoom: '', deliverTo: '' })).toBe('散客');
  });
});

describe('汤崎极简高定版 V2（80mm 光栅）', () => {
  const v2Meta = { instanceLabel: '正式服', production: true, timeZone: 'Asia/Shanghai', paperWidth: 80 as const, touchill: true };
  const GS_V0 = Buffer.from([0x1d, 0x76, 0x30]);
  const TOP_FEED = Buffer.from([0x1b, 0x4a, 64]);

  it('覆盖全套 5 类单据：模型字段、顶部夹单留白、位图输出与字节上限', () => {
    const cases: { label: string; d: KitchenTicketDoc; m?: typeof v2Meta & { printedAt?: Date } }[] = [
      {
        label: '总单',
        d: doc({
          stationName: '01 中厨总单',
          title: '总单',
          guest: '陈女士',
          orderNote: '客人对花生过敏',
          lines: [
            { name: '清蒸东星斑', quantity: 1, note: '少油 · 葱姜分开', urgent: true, hold: false, takeaway: false, parts: [] },
            { name: '蒜蓉粉丝蒸扇贝', quantity: 2, note: '', urgent: false, hold: true, takeaway: false, parts: [] },
            { name: '波士顿龙虾', quantity: 1, note: '上汤芝士焗', urgent: false, hold: false, takeaway: false, parts: [], comboOf: '海鲜双人套餐' },
          ],
        }),
      },
      {
        label: '分单',
        d: doc({
          stationName: '09 海鲜',
          title: '分单',
          lines: [{ name: '清蒸东星斑', quantity: 2, note: '少油', urgent: false, hold: false, takeaway: false, parts: [], copy: { task: '切片', main: '01 中厨总单' } }],
        }),
      },
      {
        label: '退菜单',
        d: doc({
          stationName: '09 海鲜',
          title: '退菜单',
          change: { kind: 'void', note: '客人临时换菜' },
          changedAt: new Date('2026-12-06T12:08:00+08:00'),
          lines: [{ name: '蒜蓉粉丝蒸扇贝', quantity: 2, note: '', urgent: false, hold: false, takeaway: false, parts: [] }],
        }),
      },
      {
        label: '缺纸补打单',
        d: doc({
          stationName: '09 海鲜',
          title: '分单',
          where: '桌 B12',
          reason: 'paper_out',
          lines: [{ name: '避风塘炒蟹', quantity: 1, note: '微辣', urgent: false, hold: false, takeaway: false, parts: [] }],
        }),
        m: { ...v2Meta, printedAt: new Date('2026-12-06T12:07:00+08:00') },
      },
      {
        label: '水吧制作单',
        d: doc({
          stationName: '小天使水吧',
          title: '厨房单',
          where: '手牌 8060',
          pickupNo: 18,
          lines: [
            { name: '杨枝甘露', quantity: 1, note: '少冰 · 三分糖', urgent: false, hold: false, takeaway: false, parts: [], gift: { amount: 4800, finalAmount: 0 } },
            { name: '鲜榨西瓜汁', quantity: 2, note: '去冰', urgent: false, hold: false, takeaway: false, parts: [] },
          ],
        }),
      },
    ];

    for (const c of cases) {
      const curMeta = c.m ?? v2Meta;
      const payload = buildKitchenTicket(c.d, curMeta);
      expect(payload.includes(GS_V0), c.label).toBe(true);
      expect(payload.includes(TOP_FEED), c.label).toBe(true);
      expect(payload.length, c.label).toBeLessThanOrEqual(PRINT_PAYLOAD_MAX_BYTES - 2048);
      const finished = finishSlip(payload, { waitedSince: new Date('2026-12-06T12:04:00+08:00'), now: new Date('2026-12-06T12:10:00+08:00'), timeZone: 'Asia/Shanghai' });
      expect(decodePrintedText(finished), c.label).toContain('打印机恢复后补打');
    }

    // 精确核对模型细节：总单实心胶囊与勾框、分单描边胶囊无勾框、退菜黑顶横幅与负数份数、补打斜纹延迟、水吧叫号与赠饮
    const master = buildKitchenSlipV2Model(cases[0]!.d, v2Meta);
    expect(master.header).toEqual({ kind: 'pill', pillText: '总单', pillStyle: 'dark', stationName: '01 中厨总单' });
    expect(master.hero).toMatchObject({ kicker: '桌台 · TABLE', code: 'A08', clock: '12:03', summary: '3道 · 共4份' });
    // 店主 2026-12-31：整单备注挪到最下面一行说明，不占顶部 callouts
    expect(master.callouts).toEqual([]);
    expect(master.orderNote).toBe('客人对花生过敏');
    expect(master.lines[0]).toMatchObject({ showCheckbox: true, chips: ['加急'], qtyText: '×1', qtyStyle: 'normal' });
    expect(master.lines[1]).toMatchObject({ showCheckbox: true, qtyText: '×2', qtyStyle: 'hi', hold: true });
    expect(master.lines[2]!.subLines).toEqual(['海鲜双人套餐 · 上汤芝士焗']);

    const split = buildKitchenSlipV2Model(cases[1]!.d, v2Meta);
    expect(split.header).toEqual({ kind: 'pill', pillText: '分单', pillStyle: 'outline', stationName: '09 海鲜' });
    expect(split.lines[0]).toMatchObject({ showCheckbox: false, name: '清蒸东星斑 · 切片', qtyText: '×2', qtyStyle: 'hi' });
    expect(split.lines[0]!.subLines).toContain('同时出单 · 主档口 01 中厨总单');

    const voided = buildKitchenSlipV2Model(cases[2]!.d, v2Meta);
    expect(voided.header).toEqual({ kind: 'change', barTitle: '退 菜 · 停 做', stationName: '09 海鲜' });
    expect(voided.hero).toMatchObject({ clock: '12:08', summary: '原单 12:03' });
    expect(voided.callouts).toEqual([{ kicker: '退菜原因 · 请停止制作', body: '客人临时换菜' }]);
    expect(voided.lines[0]).toMatchObject({ showCheckbox: false, qtyText: '-2', qtyStyle: 'void' });

    const reprint = buildKitchenSlipV2Model(cases[3]!.d, cases[3]!.m!);
    expect(reprint.alertStrip).toEqual({ primary: '缺纸自动补打 · 请核对是否已做', secondary: null, delayLabel: '晚 4 分钟' });
    expect(reprint.hero).toMatchObject({ code: 'B12', clock: '12:03', summary: '补打 12:07' });

    const bar = buildKitchenSlipV2Model(cases[4]!.d, v2Meta);
    expect(bar.header).toEqual({ kind: 'pill', pillText: '制作单', pillStyle: 'dark', stationName: '小天使水吧' });
    expect(bar.hero).toMatchObject({ kicker: '取餐号 · PICKUP', code: 'A018', summary: '共 3 杯 · 手牌 8060' });
    expect(bar.lines[0]).toMatchObject({ chips: ['赠'], giftLine: '原价 ¥48.00 · 实收 ¥0.00' });
    expect(bar.lines[1]).toMatchObject({ chips: [], qtyText: '×2', qtyStyle: 'hi', giftLine: null });
  });

  it('演示库水印、断网补单延迟、58mm 与超长单据自动回退原生 ESC/POS', () => {
    const prodImg = renderKitchenSlipV2Mono(doc(), v2Meta)!;
    const demoImg = renderKitchenSlipV2Mono(doc(), { ...v2Meta, production: false, instanceLabel: '演示库' })!;
    expect(demoImg.height).toBeGreaterThan(prodImg.height);

    const offline = buildKitchenSlipV2Model(doc({ offlineAt: new Date('2026-12-06T11:41:00+08:00') }), v2Meta);
    expect(offline.alertStrip).toEqual({ primary: '断网补单 · 平板 11:41 下的', secondary: null, delayLabel: '晚 22 分钟' });

    // 58mm 与显式 plainText 回退原生文本
    const narrow = buildKitchenTicket(doc(), { ...v2Meta, paperWidth: 58 });
    expect(narrow.includes(GS_V0)).toBe(false);
    expect(decodePrintedText(narrow)).toContain('宫保鸡丁');
    const plain = buildKitchenTicket(doc(), { ...v2Meta, plainText: true });
    expect(plain.includes(GS_V0)).toBe(false);
    expect(decodePrintedText(plain)).toContain('宫保鸡丁');

    // 超长单据（> 4096 dots）平滑回退原生文本不截断、不抛错
    const huge = doc({ lines: Array.from({ length: 80 }, (_, i) => ({ name: `热菜第${i + 1}道`, quantity: 1, note: '少盐', urgent: false, hold: false, takeaway: false, parts: [] })) });
    const fallback = buildKitchenTicket(huge, v2Meta);
    expect(fallback.includes(GS_V0)).toBe(false);
    expect(decodePrintedText(fallback)).toContain('热菜第80道');
  });

  it('原生 ESC/POS 菜品备注、整单备注与退菜原因放大加粗，且支持后厨自定义版式光栅输出', () => {
    const BOLD_TALL = Buffer.from([0x1b, 0x45, 0x01, 0x1d, 0x21, 0x01]);
    const native = buildKitchenTicket(
      doc({
        orderNote: '不要放香菜',
        lines: [{ name: '宫保虾球', quantity: 1, note: '不加辣椒', urgent: false, hold: false, takeaway: false, parts: [] }],
      }),
      { ...meta, paperWidth: 80 },
    );
    expect(native.includes(BOLD_TALL)).toBe(true);
    const decoded = decodePrintedText(native);
    expect(decoded).toContain('不加辣椒');
    expect(decoded).toContain('整单备注：不要放香菜');
    // 菜品备注与整单备注前均切到加粗倍高（至少两次 BOLD_TALL）
    let count = 0;
    let pos = 0;
    while ((pos = native.indexOf(BOLD_TALL, pos)) !== -1) {
      count += 1;
      pos += BOLD_TALL.length;
    }
    expect(count).toBeGreaterThanOrEqual(2);

    const voidNative = buildKitchenTicket(
      doc({
        title: '退菜单',
        change: { kind: 'void', note: '客人临时换菜' },
        lines: [{ name: '宫保虾球', quantity: 1, note: '', urgent: false, hold: false, takeaway: false, parts: [] }],
      }),
      { ...meta, paperWidth: 80 },
    );
    expect(voidNative.includes(BOLD_TALL)).toBe(true);
    expect(decodePrintedText(voidNative)).toContain('客人临时换菜');

    // 后厨出品单与后厨变更单在「标签与票据」发布自定义版式后，即使未开 touchill 也按 576 点宽位图输出
    const kitchenCustom = buildKitchenTicket(doc(), { ...meta, paperWidth: 80, layout: originalLayout('kitchen') });
    expect(kitchenCustom.includes(GS_V0)).toBe(true);
    const changeCustom = buildKitchenTicket(doc({ title: '退菜单', change: { kind: 'void', note: '换菜' } }), { ...meta, paperWidth: 80, layout: originalLayout('kitchen_change') });
    expect(changeCustom.includes(GS_V0)).toBe(true);
  });
});
