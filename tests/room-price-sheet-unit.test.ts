// 店主 2026-12-15 第 2 批 2f（FJ25）：《房间与房价》的读法（@shared/room-price-sheet），不接数据库。
//   · 表头认法：有「房型」「房间号」、没有房型台账的「房间备注」；别名照认；房型台账、《房间列表》（第 4 批起不收）认出来写明改导这一张；
//   · 一行一个房型：房间号区间展开、几人间补给没写的那几间、收费四列照新写法、种类板块写错的是那一行的问题；
//   · 导出的两格（房间号、几人间）再读回来是同样的房号与几人间。

import { describe, expect, it } from 'vitest';
import { isRoomPriceHeader, parseDepartment, parseRoomKind, parseRoomPriceSheet, parseRoomSource, roomCellsOf } from '../src/shared/room-price-sheet';
import { retiredImportOf, spaceImportKindOf } from '../src/shared/space-import';

const HEADER = ['房型', '大类', '板块', '种类', '房间号', '几人间', '收费方式', '收费标准', '套餐', '能挂开瓶费', '备注'];
const rowsOf = (lines: string[][]) => lines.map((cells, i) => ({ row: i + 2, cells }));

describe('《房间与房价》的表头', () => {
  it('有房型、房间号的是这张；房型台账、《房间列表》第 4 批（FJ25）起不收、认出来写明改导这一张', () => {
    expect(isRoomPriceHeader(HEADER)).toBe(true);
    expect(isRoomPriceHeader(['房型名称', '房号', '收费方式'])).toBe(true);
    expect(spaceImportKindOf(HEADER)).toBe('prices');
    expect(retiredImportOf(HEADER)).toBeNull();
    // 拦的缺陷：去掉八列房型台账、《房间列表》以后，它们只报「认不出是哪一张表」，门店不知道改导哪一张
    for (const [header, name, use] of [
      [['房型', '总数', '区域', '房间备注', '房间号'], '房型台账', '房间与房价'],
      [['房型名称', '间数', '区域', '房间明细'], '房型台账', '房间与房价'],
      [['房型', '总数'], '房型台账', '房间与房价'],
      [['房号', '房间类型', '消费分区', '可容纳人数'], '房间列表', '房间列表（空间台账）'],
    ] as const) {
      expect(spaceImportKindOf(header), name).toBeNull();
      expect(retiredImportOf(header), name).toMatchObject({ name, use });
    }
    expect(isRoomPriceHeader(['房型', '总数'])).toBe(false);
  });
  it('种类、板块、几人间的写法', () => {
    expect(['技师服务房', '开房计时', '客房', '大厅', '虫洞位', '', '按摩'].map(parseRoomSource)).toEqual(['service', 'party', 'hotel', 'hall', 'wormhole', null, undefined]);
    expect(['康美养生', '休闲', '', '房态中心'].map(parseDepartment)).toEqual(['kangmei', 'leisure', null, undefined]);
    expect(['双人间', '3', '4人', '6人间', '', '大床房', '0'].map(parseRoomKind)).toEqual([
      { label: '双人间', capacity: 2 },
      { label: '三人间', capacity: 3 },
      { label: '四人间', capacity: 4 },
      { label: '六人间', capacity: 6 },
      null,
      undefined,
      undefined,
    ]);
  });
});

describe('一行一个房型', () => {
  it('房间号区间展开，几人间补给没写的；收费照新写法；空着的种类、板块不改', () => {
    const { rows, issues } = parseRoomPriceSheet(
      HEADER,
      rowsOf([
        ['双人足浴房', '足浴区', '康美养生', '技师服务房', 'F301—F303、F305', '双人间', '按小时', '88/1H/2H起开', '699/12H', '', '靠窗'],
        ['四人足浴棋牌房', '足浴区', '', '', '四人间：F312、F313（2间）\n五人间：F315', '双人间', '', '', '', '', ''],
      ]),
    );
    expect(issues).toEqual([]);
    expect(rows[0]).toMatchObject({
      name: '双人足浴房',
      total: 4,
      otherNote: '靠窗',
      module: '康美养生',
      groups: [{ label: '双人间', capacity: 2, rooms: ['F301', 'F302', 'F303', 'F305'], skipped: [] }],
      fee: { mode: 'hourly', hourPrice: 8800, minHours: 2, packages: [{ hours: 12, price: 69900 }] },
      price: { group: '足浴区', department: 'kangmei', source: 'service', note: '靠窗' },
    });
    // 房间号里写了几人间的照写的，「几人间」那一列只补没写的
    expect(rows[1]!.groups.map((g) => [g.label, g.rooms])).toEqual([
      ['四人间', ['F312', 'F313']],
      ['五人间', ['F315']],
    ]);
    expect(rows[1]).toMatchObject({ fee: null, module: '', price: { group: '足浴区', department: null, source: null, note: '' } });
  });

  it('没有大类、备注两列的：这两样不改', () => {
    const { rows } = parseRoomPriceSheet(['房型', '房间号'], rowsOf([['按摩房', 'M301']]));
    expect(rows[0]!.price).toEqual({ group: undefined, department: null, source: null, note: undefined });
  });

  it('写错的是那一行的问题；表头缺列整份拦', () => {
    const { issues } = parseRoomPriceSheet(
      HEADER,
      rowsOf([
        ['双人足浴房', '', '康美', '按摩', 'F301', '两个人', '只卖', '', '', '', ''],
        ['双人足浴房', '', '', '', 'F301、F301', '', '', '', '', '', ''],
        ['', '', '', '', 'F399—F300', '', '', '', '', '', ''],
      ]),
    );
    expect(issues.map((i) => [i.row, i.message])).toEqual([
      [2, '种类「按摩」看不懂：写技师服务房、开房计时房、客房、休息大厅、虫洞之一，空着不改'],
      [2, '几人间「两个人」看不懂：写「双人间」「3人间」或人数'],
      [2, '收费方式「只卖」看不懂，写不收房费、按小时、只卖套餐或过夜 + 钟点'],
      [3, '房型「双人足浴房」与第 2 行重复'],
      [3, '房号 F301 与第 2 行（双人足浴房）重复'],
      [3, '房号 F301 在这一行写了两次'],
      [4, '房型没填'],
      [4, '房间号：区间「F399—F300」后面的房号比前面的小'],
    ]);
    expect(parseRoomPriceSheet(['房型', '收费方式'], []).issues).toEqual([
      { row: 1, message: '表头缺少「房间号」列（《房间与房价》的列：房型、大类、板块、种类、房间号、几人间、收费方式、收费标准、套餐、能挂开瓶费、备注）' },
    ]);
  });
});

describe('导出的房间号、几人间', () => {
  const back = (cells: { rooms: string; kind: string }) => parseRoomPriceSheet(['房型', '房间号', '几人间'], rowsOf([['甲', cells.rooms, cells.kind]])).rows[0]!.groups.map((g) => [g.label, g.rooms]);
  it('几人间都一样的写一串、写在几人间那一列；不一样的一种一行', () => {
    const one = roomCellsOf([{ label: '双人间', rooms: ['F301', 'F302', 'F303', 'F305'] }]);
    expect(one).toEqual({ rooms: 'F301—F303、F305', kind: '双人间' });
    expect(back(one)).toEqual([['双人间', ['F301', 'F302', 'F303', 'F305']]]);
    const mixed = roomCellsOf([
      { label: '四人间', rooms: ['F312', 'F313'] },
      { label: '', rooms: ['F315'] },
    ]);
    expect(mixed).toEqual({ rooms: '四人间：F312、F313（2间）\nF315（1间）', kind: '' });
    expect(back(mixed)).toEqual([
      ['四人间', ['F312', 'F313']],
      ['', ['F315']],
    ]);
  });
  it('不是几人间的名字（大床房）、「3人间」这种写法照原样写在房间号里', () => {
    for (const label of ['大床房', '3人间']) {
      const cells = roomCellsOf([{ label, rooms: ['R301', 'R302'] }]);
      expect(cells.kind).toBe('');
      expect(back(cells)).toEqual([[label, ['R301', 'R302']]]);
    }
    expect(roomCellsOf([])).toEqual({ rooms: '', kind: '' });
  });
});
