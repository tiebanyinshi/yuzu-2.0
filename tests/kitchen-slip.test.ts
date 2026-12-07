// 餐厅第 1 批（店主 2026-12-06，docs/DINING_BUFFET_ROOM.md 第 4 节）：厨房单的版式。不要数据库。
import { describe, expect, it } from 'vitest';
import { buildKitchenTicket, kitchenWhere, type KitchenTicketDoc } from '../src/server/devices/kitchen-slip';
import { decodePrintedText } from '../src/server/devices/escpos';
import { KITCHEN_REPRINT_TITLES } from '../src/shared/kitchen-print';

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

describe('厨房单版式', () => {
  it('断网补单（第 3b 批）：单头写「断网补单 · 平板 12:03 下的」；当场下的单不写', () => {
    expect(text(doc({ offlineAt: new Date('2026-12-06T11:41:00+08:00') }))).toContain('【断网补单 · 平板 11:41 下的】');
    expect(text(doc())).not.toContain('断网补单');
    expect(text(doc({ offlineAt: null }))).not.toContain('断网补单');
  });

  it('档口、送到哪、单号与下单时间、一道道菜（×份数）、加急等叫打包、套餐含什么、合计', () => {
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

  it('不是正式服的单写明；正式服不写', () => {
    expect(text(doc())).toContain('演示库 · 不是正式服');
    expect(text(doc(), { production: true, instanceLabel: '正式服' })).not.toContain('不是正式服');
  });

  it('补打的单头写为什么补（缺纸的写可能重复），不写「厨 房 单」', () => {
    for (const reason of ['paper_out', 'interrupted', 'manual'] as const) {
      const t = text(doc({ reason }));
      expect(t).toContain(KITCHEN_REPRINT_TITLES[reason]);
      expect(t).not.toContain('厨 房 单');
    }
    expect(KITCHEN_REPRINT_TITLES.paper_out).toContain('可能重复');
  });

  it('整单备注、套餐在别的档口单独出的一样写是哪个套餐的', () => {
    const t = text(doc({ orderNote: '都要打包', lines: [{ name: '柠檬茶', quantity: 1, note: '', urgent: false, hold: false, takeaway: false, parts: [], comboOf: '双人套餐' }] }));
    expect(t).toContain('整单备注：都要打包');
    expect(t).toContain('（双人套餐）柠檬茶');
    expect(t).toContain('共 1 道 1 份');
  });

  it('58 毫米纸：菜名长的折行，份数照样打出来', () => {
    const long = '秘制香辣小龙虾配手工面加蒜蓉粉丝';
    const t = text(doc({ lines: [{ name: long, quantity: 12, note: '', urgent: false, hold: false, takeaway: false, parts: [] }] }), { paperWidth: 58 });
    expect(t.replace(/\s/g, '')).toContain(long);
    expect(t).toContain('×12');
  });

  it('送到哪：桌号 > 房号 > 手牌 > 送到 > 散客', () => {
    expect(kitchenWhere({ tableName: 'A08', tagCode: 'A8060', deliverRoom: 'W301', deliverTo: '' })).toBe('桌 A08');
    expect(kitchenWhere({ tableName: null, tagCode: 'A8060', deliverRoom: 'W301', deliverTo: '' })).toBe('房 W301');
    expect(kitchenWhere({ tableName: null, tagCode: 'A8060', deliverRoom: '', deliverTo: '' })).toBe('手牌 A8060');
    expect(kitchenWhere({ tableName: null, tagCode: null, deliverRoom: '', deliverTo: '客房 8012' })).toBe('客房 8012');
    expect(kitchenWhere({ tableName: null, tagCode: null, deliverRoom: '', deliverTo: '' })).toBe('散客');
  });
});
