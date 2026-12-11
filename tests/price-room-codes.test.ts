// 房间价格模版的房号（店主 2026-12-11：备注里的房间号就是这个房型的房间，切换生效按它建；docs/CRM_ROOM_FLOW.md 第 27 节）。
// 拦的缺陷：区间里尾号 4 的房号在门店不设时被当成房间建出来（SL3 按「总数」判断）；明写的尾号 4 被误删；
// 「2楼：V999、V888」这类按楼层写的房号导入后楼层丢了（存进说明）、按模板导出再导回又丢了。
// 用合成的小表，不放门店的原表。不要数据库。

import { describe, expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { floorHintsOf, parsePriceCatalog, roomCodesOf } from '../src/server/modules/price-catalog/parse';
import { priceSheet as exportSheet } from '../src/server/modules/price-catalog/sheet-io';
import { businessTypeOfName } from '../src/shared/room-types';
import { priceSheet, type Row } from './price-workbook';

const HEAD: Row = ['房型', '总数', '收费参考', null, '备注', null];
const parse = (rows: Row[], merges: string[] = []) => parsePriceCatalog(readXlsx(buildWorkbook([priceSheet('房间价格', [HEAD, ...rows], merges)])), { only: 'room' });
const ROWS: Row[] = [
  ['spa房', '35间', '399/2H起开', '超时199/H\n999封顶过夜', 'S301-S339，共计35间房，共计60位\nSPA房:S301-S339\n头疗:S328—S336（8间）', null],
  ['按摩房', '30间', '299/2H起开', '超时199/H\n499封顶过夜', 'M301-M329，共计30间房，56位', null],
  ['足浴情侣房', '6间', '299/2H起开', '超时199/H\n599封顶过夜', 'F301-307', null],
  ['棋牌房', '4间', '299/2H起开', '超时199/H\n999封顶', 'Q301 Q302 Q303 Q304', null],
  ['客房', '7间', '小房间 599/晚\n大房间 699/晚', '399/3小时\n499/3小时', 'R01-R08 ', null],
  ['轰趴房', '9间', '6小时：999\n12小时 ：1599', null, '  70平（H203-209) 4人位', '开瓶费另算'],
  [null, null, '6小时：899\n12小时 ：1299', null, '40平（H210)', null],
  [null, null, '6小时：2399\n12小时 ：2000', '包天：5000', '100平（H202) 5人位', null],
  [null, null, '6小时：2999\n12小时 ：2599', '包天：6000', '150平（H201) 5人位', null],
  ['餐饮包房', '5间', '688元/位（只限餐饮）\n低销：6888元起', '或者套餐低消', '2楼：V999、V888 4楼：V777、V666、V555', '开瓶费另算'],
];
const MERGES = ['A7:A10', 'B7:B10', 'F7:F10'];

describe('房号的读法', () => {
  it('区间展开出来的记下来（尾号 4 只去区间里的）；按楼层写的房号认出第几层', () => {
    const r = roomCodesOf('S301-S305 Q304');
    expect(r.codes).toEqual(['S301', 'S302', 'S303', 'S304', 'S305', 'Q304']);
    expect([...r.fromRange]).toEqual(['S301', 'S302', 'S303', 'S304', 'S305']);
    const f = floorHintsOf('2楼：V999、V888 4楼：V777、V666、V555');
    expect(Object.fromEntries(f)).toEqual({ V999: 2, V888: 2, V777: 4, V666: 4, V555: 4 });
    expect(floorHintsOf('3楼餐厅旁 S301-S303').size).toBe(0);
    expect(Object.fromEntries(floorHintsOf('开瓶费另算；3层：R01-R02'))).toEqual({ R01: 3, R02: 3 });
  });

  it('新房间的业态：房型名里含常用业态的用它，不含的用房型名', () => {
    expect(['spa房', '按摩房', '足浴情侣房', '客房', '棋牌房', '餐饮包房'].map(businessTypeOfName)).toEqual(['SPA', '按摩', '足浴', '客房', '棋牌房', '餐饮包房']);
  });
});

describe('房间价格模版', () => {
  const p = parse(ROWS, MERGES);
  const by = (n: string) => p.entries.find((e) => e.name === n)!;

  it('总数与区间对不上、去掉区间里尾号 4 的正好对上：按不设尾号 4 算，写一条提示', () => {
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(by('spa房').roomNumbers).toHaveLength(35);
    expect(by('spa房').roomNumbers.filter((c) => c.endsWith('4'))).toEqual([]);
    expect(by('足浴情侣房').roomNumbers).toEqual(['F301', 'F302', 'F303', 'F305', 'F306', 'F307']);
    expect(by('客房').roomNumbers).toEqual(['R01', 'R02', 'R03', 'R05', 'R06', 'R07', 'R08']);
    const spaTip = p.issues.find((i) => i.row === 2)!;
    expect(spaTip).toMatchObject({ level: 'warning', field: '备注' });
    expect(spaTip.message).toContain('S304、S314、S324、S334 不算');
    // 轰趴房按整个房型的总数算：H203-209 里的 H204 不算，70平那一档 6 间
    const party = by('轰趴房');
    expect(party.roomNumbers).toHaveLength(9);
    expect(party.roomNumbers).not.toContain('H204');
    expect(party.variants.find((v) => v.label === '70平 6小时')!.roomNumbers).toHaveLength(6);
  });

  it('去掉尾号 4 也对不上的照原样、提醒核对；明写的尾号 4 照算', () => {
    expect(by('按摩房').roomNumbers).toHaveLength(29);
    expect(p.issues.find((i) => i.row === 3)!.message).toContain('总数写 30 间，房号清单算出来是 29 个');
    expect(by('棋牌房').roomNumbers).toEqual(['Q301', 'Q302', 'Q303', 'Q304']);
    expect(p.issues.some((i) => i.row === 5)).toBe(false);
  });

  it('按楼层写的房号存进说明（切换生效按它放楼层）；按模板导出再导回，房号、楼层、说明都不丢', () => {
    const dining = by('餐饮包房');
    expect(dining.roomNumbers).toEqual(['V999', 'V888', 'V777', 'V666', 'V555']);
    expect(dining.note).toContain('2楼：V999、V888 4楼：V777、V666、V555');
    expect(floorHintsOf(dining.note).get('V777')).toBe(4);

    const back = parsePriceCatalog(readXlsx(buildWorkbook([exportSheet('room', p.entries, '合成门店')])), { only: 'room' });
    expect(back.issues.filter((i) => i.level === 'error')).toEqual([]);
    for (const e of p.entries) {
      const again = back.entries.find((x) => x.name === e.name)!;
      expect(again.roomNumbers, e.name).toEqual(e.roomNumbers);
      expect(again.note, e.name).toBe(e.note);
    }
    // 导出的房号已经去掉了尾号 4，导回来总数对得上，不再提示
    expect(back.issues.filter((i) => i.message.includes('尾号 4'))).toEqual([]);
  });
});
