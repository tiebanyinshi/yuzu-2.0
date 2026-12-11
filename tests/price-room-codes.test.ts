// 房间价格模版的房号（店主 2026-12-11：备注里的房间号就是这个房型的房间，切换生效按它建；docs/CRM_ROOM_FLOW.md 第 27 节）。
// 拦的缺陷：区间里尾号 4 的房号被当成房间建出来（店主 2026-12-11：门店房号不含尾号 4，一律不算）；明写的尾号 4 被误删；
// 「2楼：V999、V888」这类按楼层写的房号导入后楼层丢了（存进说明）、按模板导出再导回又丢了；
// 备注里「头疗:S328—S336」「单人间：…」认不出来（SPA 房这一类里分头疗房、给房间记几人间）；「2楼：」里的「楼」被当成名字；
// 「大厅电竞」被当成休息大厅的床位、不能设台位（v8.4.90 演示库店主导入娱乐价格，只有它没建出台位）。
// 用合成的小表，不放门店的原表。不要数据库。

import { describe, expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { floorHintsOf, parsePriceCatalog, roomCodesNoFour, roomCodesOf, roomLabelsOf } from '../src/server/modules/price-catalog/parse';
import { priceSheet as exportSheet } from '../src/server/modules/price-catalog/sheet-io';
import { isLobbyBusinessType } from '../src/shared/room-center';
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

  it('尾号 4：区间里的不算，明写的照算；设备号那种百位是 4 的照算', () => {
    expect(roomCodesNoFour('M301-M315 Q304')).toEqual(['M301', 'M302', 'M303', 'M305', 'M306', 'M307', 'M308', 'M309', 'M310', 'M311', 'M312', 'M313', 'M315', 'Q304']);
    expect(roomCodesNoFour('C401-C406')).toEqual(['C401', 'C402', 'C403', 'C405', 'C406']);
  });

  it('备注里「名字：房号」：分房型、记几人间；楼层不算名字', () => {
    expect(roomLabelsOf('SPA房:S301-S339；头疗:S328—S336（8间）')).toEqual([
      { label: 'SPA房', codes: roomCodesNoFour('S301-S339') },
      { label: '头疗', codes: ['S328', 'S329', 'S330', 'S331', 'S332', 'S333', 'S335', 'S336'] },
    ]);
    expect(roomLabelsOf('按摩中式房：M301-M303\n按摩泰式房：M305、M306')).toEqual([
      { label: '按摩中式房', codes: ['M301', 'M302', 'M303'] },
      { label: '按摩泰式房', codes: ['M305', 'M306'] },
    ]);
    expect(roomLabelsOf('单人间：S301-S302 双人间：S303')).toEqual([
      { label: '单人间', codes: ['S301', 'S302'] },
      { label: '双人间', codes: ['S303'] },
    ]);
    // 楼层、没有房号的说明、一个字的都不算；名字后面接着楼层的到楼层为止
    expect(roomLabelsOf('2楼：V999、V888 4楼：V777')).toEqual([]);
    expect(roomLabelsOf('开瓶费：白酒800元/支(500ml)；房:S301')).toEqual([]);
    expect(roomLabelsOf('头疗:S328-S329 2楼:V999')).toEqual([{ label: '头疗', codes: ['S328', 'S329'] }]);
  });

  it('「大厅电竞」这类放在大厅里的娱乐不是休息大厅的床位（能设台位）；休息大厅、大堂照旧是', () => {
    expect(['大厅电竞', '大厅台球', '大堂网咖', '大厅棋牌'].filter(isLobbyBusinessType)).toEqual([]);
    expect(['休息大厅', '大厅', '大堂休息区', '休息厅', '男宾大堂'].every(isLobbyBusinessType)).toBe(true);
  });

  it('新房间的业态：房型名里含常用业态的用它，不含的用房型名', () => {
    expect(['spa房', '按摩房', '足浴情侣房', '客房', '棋牌房', '餐饮包房'].map(businessTypeOfName)).toEqual(['SPA', '按摩', '足浴', '客房', '棋牌房', '餐饮包房']);
  });
});

describe('房间价格模版', () => {
  const p = parse(ROWS, MERGES);
  const by = (n: string) => p.entries.find((e) => e.name === n)!;

  it('区间里尾号 4 的一律不算（门店房号不含尾号 4）；去掉以后与总数对得上的不提示', () => {
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(by('spa房').roomNumbers).toHaveLength(35);
    expect(by('spa房').roomNumbers.filter((c) => c.endsWith('4'))).toEqual([]);
    expect(by('足浴情侣房').roomNumbers).toEqual(['F301', 'F302', 'F303', 'F305', 'F306', 'F307']);
    expect(by('客房').roomNumbers).toEqual(['R01', 'R02', 'R03', 'R05', 'R06', 'R07', 'R08']);
    expect(p.issues.filter((i) => i.row !== null && [2, 4, 6, 7].includes(i.row))).toEqual([]);
    // 轰趴房：H203-209 里的 H204 不算，70平那一档 6 间
    const party = by('轰趴房');
    expect(party.roomNumbers).toHaveLength(9);
    expect(party.roomNumbers).not.toContain('H204');
    expect(party.variants.find((v) => v.label === '70平 6小时')!.roomNumbers).toHaveLength(6);
  });

  it('去掉尾号 4 以后与总数对不上的照备注、提醒核对；明写的尾号 4 照算', () => {
    // 按摩房（按摩中式房与按摩泰式房的合计）：M301-M329 去掉 M304、M314、M324 是 26 间，总数写 30
    expect(by('按摩房').roomNumbers).toHaveLength(26);
    expect(by('按摩房').roomNumbers).not.toContain('M314');
    expect(p.issues.find((i) => i.row === 3)!.message).toContain('总数写 30 间，房号清单算出来是 26 个');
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

// 店主 2026-12-11 的新模版（房型台账的八列：区域、CRM模块、房间备注、其他备注；v8.4.93 演示库导入报「表头少了『备注』」）。
// 合成的小表，照着那份表的写法（一行一个房型、「单人间：」「大房间：」、F312、313、「不收费」的休息大厅）
const LEDGER_HEAD: Row = ['房型', '总数', '收费参考', '费用备注', '区域', 'CRM模块', '房间备注', '其他备注'];
const LEDGER: Row[] = [
  ['spa房', '3间', '399/2H起开', '超时199/H\n999封顶过夜', 'SPA', '房态中心', '单人间：S301，S302（2间）\n双人间：S303（1间）\n', '无'],
  ['头疗房', '2间', '399/2H起开', '超时199/H\n999封顶过夜', 'SPA', '房态中心', '单人间：S310—S311（2间）', '无'],
  ['足浴棋牌房', '5间', '299/2H起开', '超时199/H', '足浴区', '房态中心', '三人间：F308-311（4间）\n四人间：F312、313（2间）', '无'],
  ['棋牌房', '3间', '299/2H起开', '超时199/H\n999封顶', '足浴区', '房态中心', 'E301 E302 E303', '无'],
  ['休息大厅', '8间', '不收费', '不收费', '休息大厅', '房态中心', '共2排（每排无尾号为4编号）\nL101～L105（4张）\nL201～L205（4张）', '无'],
  ['客房', '3间', '小房间 599/晚  \n大房间 699/晚 ', '399/3小时 \n499/3小时 ', '客房', '房态中心', '大房间：G301\n小房间：G302-G303', '无'],
  ['轰趴房', '2间', '6小时：999\n12小时 ：1599', null, '轰趴房', '休闲娱乐', '  70平（P203) 4人位', '开瓶费另算'],
  [null, null, '6小时：899\n12小时 ：1299', null, null, '休闲娱乐', '40平（P210)', null],
  ['餐饮包房', '2间', '688元/位（只限餐饮）\n低销：6888元起', '或者套餐低消', '餐饮包房', '房态中心', '2楼：V999 4楼：V777（均12位）', '开瓶费另算'],
];
const LEDGER_MERGES = ['A8:A9', 'B8:B9', 'E8:E9', 'H8:H9'];

describe('房间价格新模版（八列：区域、CRM模块、房间备注、其他备注）', () => {
  const p = parsePriceCatalog(readXlsx(buildWorkbook([priceSheet('房间价格', [LEDGER_HEAD, ...LEDGER], LEDGER_MERGES)])), { only: 'room' });
  const by = (n: string) => p.entries.find((e) => e.name === n)!;

  it('认得这份表头（没有「备注」一列不报错）；房号从「房间备注」里每一行读，区域、CRM模块、房间备注原样记下', () => {
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(p.entries.map((e) => e.name)).toEqual(['spa房', '头疗房', '足浴棋牌房', '棋牌房', '休息大厅', '客房', '轰趴房', '餐饮包房']);
    expect(by('spa房').roomNumbers).toEqual(['S301', 'S302', 'S303']);
    expect(by('spa房')).toMatchObject({ roomArea: 'SPA', roomModule: '房态中心', roomNote: '单人间：S301，S302（2间）\n双人间：S303（1间）' });
    expect(by('头疗房').roomNumbers).toEqual(['S310', 'S311']);
    expect(by('轰趴房').roomModule).toBe('休闲娱乐');
    // 「其他备注」写「无」的当没写
    expect(by('spa房').note).toBe('');
    expect(by('餐饮包房').note).toContain('开瓶费另算');
  });

  it('「F312、313」后面省了字母的接着前一个算；只写房号的不另存原文', () => {
    expect(by('足浴棋牌房').roomNumbers).toEqual(['F308', 'F309', 'F310', 'F311', 'F312', 'F313']);
    expect(p.issues.find((i) => i.row === 4)!.message).toContain('总数写 5 间，房号清单算出来是 6 个');
    expect(by('棋牌房').roomNumbers).toEqual(['E301', 'E302', 'E303']);
    expect(by('棋牌房').roomNote).toBe('');
    // 单写的数字不是房号（「（4间）」「12位」）
    expect(roomCodesOf('三人间：F308-311（4间）').codes).toEqual(['F308', 'F309', 'F310', 'F311']);
    expect(roomCodesOf('V999、V888（均12位）').codes).toEqual(['V999', 'V888']);
  });

  it('休息大厅「不收费」不报错，床位号从每一排读（区间里尾号 4 的不算）', () => {
    const hall = by('休息大厅');
    expect(hall.roomNumbers).toEqual(['L101', 'L102', 'L103', 'L105', 'L201', 'L202', 'L203', 'L205']);
    expect(hall.priceCents).toBeNull();
    expect(p.issues.filter((i) => i.row === 6)).toEqual([]);
  });

  it('客房、轰趴房、餐饮包房照原来的读法：客房的大房间、小房间，轰趴房的档位，餐饮包房的楼层', () => {
    expect(by('客房').roomNumbers).toEqual(['G301', 'G302', 'G303']);
    expect(by('客房').roomNote).toBe('大房间：G301\n小房间：G302-G303');
    expect(by('轰趴房').roomNumbers).toEqual(['P203', 'P210']);
    expect(by('餐饮包房').roomNumbers).toEqual(['V999', 'V777']);
    expect(floorHintsOf(by('餐饮包房').roomNote ?? '').get('V777')).toBe(4);
  });

  it('导出、下载模版就是这八列（再加项目编码）；导出再导回，房号、区域、CRM模块、房间备注都不丢', () => {
    const sheet = readXlsx(buildWorkbook([exportSheet('room', p.entries, '合成门店')]));
    const back = parsePriceCatalog(sheet, { only: 'room' });
    expect(back.issues.filter((i) => i.level === 'error')).toEqual([]);
    for (const e of p.entries) {
      const again = back.entries.find((x) => x.name === e.name)!;
      expect(again.roomNumbers, e.name).toEqual(e.roomNumbers);
      expect(again.roomArea, e.name).toBe(e.roomArea);
      expect(again.roomModule, e.name).toBe(e.roomModule);
      expect(again.roomNote, e.name).toBe(e.roomNote);
    }
  });
});
