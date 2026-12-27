import { expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { priceSheet as exportSheet } from '../src/server/modules/price-catalog/sheet-io';
import { parsePriceCatalog } from '../src/server/spreadsheets/price-catalog/parse';
import { isLobbyMassageScope, massageFits, massageScopeLabel } from '../src/shared/massage-rooms';
import { massageWorkbook as workbook, priceSheet } from './price-workbook';

const parse = (buf: Buffer) => parsePriceCatalog(readXlsx(buf), { only: 'massage' });

it('旧表类型与新表支持房型，多种写法去重，未知、客房和浴区冲突要定位行列', () => {
  const old = parse(
    workbook(
      [
        ['加项', 'sPa 房/头疗房'],
        ['SPA', '房间'],
      ],
      true,
    ),
  );
  expect(old.issues.filter((i) => i.level === 'error')).toEqual([]);
  expect(old.entries[0]?.massageRoomTypes).toEqual(['SPA', '头疗']);
  expect(old.entries[1]?.massageRoomTypes).toBeUndefined();

  // 店主 2026-12-19 新表：SPA 板块可按表写「SPA 按摩 头疗房间」「头疗房间」「按摩房」；客房、未知房、浴区指定房间/大堂须拦截
  const wrong = parse(
    workbook([
      ['加项', '房间', '头疗房、客房'],
      ['加项', '房间', '未知房'],
      ['助浴', '浴区', 'SPA房'],
      ['助浴', '浴区', '大堂'],
    ]),
  );
  expect(wrong.issues.filter((i) => i.level === 'error').map((i) => [i.row, i.field])).toEqual([2, 3, 4, 5].map((n) => [n, '支持房型']));

  const entry = parse(workbook([['加项', '头疗房', '按摩房、踩背房/按摩房']])).entries[0]!;
  expect(entry.massageRoomTypes).toEqual(['按摩', '踩背']);
  expect(parse(buildWorkbook([exportSheet('massage', [entry], '合成')])).entries[0]?.massageRoomTypes).toEqual(entry.massageRoomTypes);
});

it('按店主新全品类价目表识别 9 大新板块、支持房型、大堂全非客房通用、中医房及尾部空编号跳过', () => {
  const sheet = priceSheet(
    'Sheet1',
    [
      ['板块分类', '编号', '项目名称', '类型', '时长', '专业价', '资深价', '核心针对人群', '服务操作内容', '项目亮点', '核心定位', '思路', '支持房型'],
      ['康养', 1, '古法中式', 'SPA 按摩 头疗房间', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['康美', 2, '瑜伽泰式', 'SPA 按摩 头疗房间', '60min', 380, '', '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['SPA', 4, '瑞典舒压全身按摩', 'SPA 按摩 头疗房间', '70min', 680, 780, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      [null, 10, '头疗入静.SPA归心套餐', '头疗房间', '120', 1280, 1480, '', '', '', '', '', '头疗房间'],
      [null, 11, '法尔曼清透亮白身体护理', 'SPA 按摩 头疗房间', '100.00', '1,300.00', 1400, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['中医', 13, '十二经络疏通调理', 'SPA 按摩 头疗房间', '90min', 780, 880, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['面护', 19, '法尔曼清洁护理', 'SPA 按摩 头疗房间', '50min', 780, 980, '', '', '', '', '', 'SPA 按摩 头疗房间'],
      ['头疗', 34, '卡诗双重洗护', '头疗房间', '40min', 300, 400, '', '', '', '', '', '头疗房间'],
      ['足疗', 39, '足部疗愈', '大堂/足浴房间', '40min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
      [null, 40, '伊索足浴（房间）', '足浴房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
      ['采耳', 42, '匠心采耳', '大堂/足浴房间', '45min', 300, 380, '', '', '', '', '', '大堂/足浴房间'],
      [null, 43, '耳道奢养疗愈', '足浴房间', '60min', 500, 580, '', '', '', '', '', '足浴房间'],
      ['小项', 49, '拔罐/刮痧', '按摩房间', '30min', 300, 400, '', '', '', '', '', '按摩房间'],
      [null, 50, '古法艾灸', '中医房间', '30min', 300, 400, '', '', '', '', '', '中医房间'],
      ['助浴', 51, '经络搓背', '浴区', '45min', 300, '男/女', '', '', '', '', '', '浴区'],
      [null, 70, '', '', '', '', '', '', '', '', '', '', ''],
    ],
    ['A4:A6', 'A10:A11', 'A12:A13', 'A14:A15'],
  );
  const parsed = parse(buildWorkbook([sheet]));
  expect(parsed.issues.filter((i) => i.level === 'error')).toEqual([]);
  expect(parsed.issues.some((i) => i.level === 'warning' && i.row === 17 && i.message.includes('70'))).toBe(true);
  expect(parsed.entries).toHaveLength(15);

  const byName = (name: string) => parsed.entries.find((e) => e.name === name)!;
  expect(byName('古法中式').massageRoomTypes).toEqual(['SPA', '按摩', '头疗']);
  expect(byName('瑜伽泰式')).toMatchObject({ section: '康美', massageRoomTypes: ['SPA', '按摩', '头疗'] });
  expect(massageScopeLabel('康美', null)).toBe('SPA房、按摩房、头疗房');
  expect(byName('瑞典舒压全身按摩').massageRoomTypes).toEqual(['SPA', '按摩', '头疗']);
  expect(byName('头疗入静.SPA归心套餐').massageRoomTypes).toEqual(['头疗']);
  expect(byName('法尔曼清透亮白身体护理')).toMatchObject({ durationMinutes: 100, priceCents: 130000, price2Cents: 140000, massageRoomTypes: ['SPA', '按摩', '头疗'] });
  expect(byName('卡诗双重洗护').massageRoomTypes).toEqual(['头疗']);
  expect(byName('足部疗愈').massageRoomTypes).toEqual(['大堂', '足浴']);
  expect(isLobbyMassageScope('足疗', byName('足部疗愈').massageRoomTypes)).toBe(true);
  expect(massageScopeLabel('足疗', byName('足部疗愈').massageRoomTypes)).toContain('不含客房');
  expect(byName('伊索足浴（房间）').massageRoomTypes).toEqual(['足浴']);
  expect(byName('匠心采耳').massageRoomTypes).toEqual(['大堂', '足浴']);
  expect(byName('拔罐/刮痧').massageRoomTypes).toEqual(['按摩']);
  expect(byName('古法艾灸').massageRoomTypes).toEqual(['中医']);
  expect(byName('经络搓背').massageRoomTypes).toBeUndefined();

  // 导出再导回保持完全一致（含「大堂、足浴房」与「中医房」）
  const exported = buildWorkbook([exportSheet('massage', parsed.entries, '汤崎')]);
  const reparsed = parse(exported);
  expect(reparsed.issues.filter((i) => i.level === 'error')).toEqual([]);
  expect(reparsed.entries.map((e) => [e.name, e.massageRoomTypes])).toEqual(parsed.entries.map((e) => [e.name, e.massageRoomTypes]));

  // 大堂项目支持全部非客房房间（含中医、SPA、按摩、头疗、足浴、休息大厅、轰趴房），客房永远不支持
  const lobbyItem = {
    category: '足疗',
    catalogCategory: { code: 'massage.13', name: '足疗' },
    massageRoomTypes: byName('足部疗愈').massageRoomTypes,
    technicianRequired: true,
  };
  for (const okType of ['SPA', '按摩', '踩背', '头疗', '足浴', '投影足浴', '中医', '休息大厅', '轰趴房']) {
    expect(massageFits(lobbyItem, okType), okType).toBe(true);
  }
  expect(massageFits(lobbyItem, '客房')).toBe(false);
});
