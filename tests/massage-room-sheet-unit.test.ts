import { expect, it } from 'vitest';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { priceSheet as exportSheet } from '../src/server/modules/price-catalog/sheet-io';
import { parsePriceCatalog } from '../src/server/spreadsheets/price-catalog/parse';
import { massageWorkbook as workbook, priceSheet } from './price-workbook';

const parse = (buf: Buffer) => parsePriceCatalog(readXlsx(buf), { only: 'massage' });

it('MC2：旧表「支持房型」列不再阻断导入，跳过并温和提示，不写入 massageRoomTypes', () => {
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
  expect(old.entries[0]?.massageRoomTypes).toBeUndefined();
  expect(old.entries[1]?.massageRoomTypes).toBeUndefined();

  // 带旧版「支持房型」列时温和提示并忽略该列（房间可用性统一改在「房间 → 项目与房间」矩阵配置）
  const legacy = parse(
    workbook([
      ['加项', '房间', '头疗房、客房'],
      ['加项', '房间', '未知房'],
      ['助浴', '浴区', 'SPA房'],
      ['助浴', '浴区', '大堂'],
    ]),
  );
  expect(legacy.issues.filter((i) => i.level === 'error')).toEqual([]);
  expect(legacy.issues.some((i) => i.level === 'warning' && i.field === '支持房型')).toBe(true);
  expect(legacy.entries.every((e) => e.massageRoomTypes === undefined)).toBe(true);

  const entry = parse(workbook([['加项', '头疗房', '按摩房、踩背房/按摩房']])).entries[0]!;
  expect(entry.massageRoomTypes).toBeUndefined();
  const exported = exportSheet('massage', [entry], '合成');
  const headLabels = (exported.rows[0]?.cells ?? []).map((c) => (c && typeof c === 'object' ? c.v : c));
  expect(headLabels).not.toContain('支持房型');
  expect(parse(buildWorkbook([exported])).entries[0]?.massageRoomTypes).toBeUndefined();
});

it('按店主新全品类价目表识别 9 大新分类、双价、时长与尾部空编号跳过，导出再导回无「支持房型」且零错误', () => {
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
  expect(parsed.issues.some((i) => i.level === 'warning' && i.field === '支持房型')).toBe(true);
  expect(parsed.entries).toHaveLength(15);

  const byName = (name: string) => parsed.entries.find((e) => e.name === name)!;
  expect(byName('瑜伽泰式')).toMatchObject({ section: '康美', code: '2', durationMinutes: 60, priceCents: 38000 });
  expect(byName('法尔曼清透亮白身体护理')).toMatchObject({ durationMinutes: 100, priceCents: 130000, price2Cents: 140000 });
  expect(byName('经络搓背')).toMatchObject({ section: '助浴', code: '51', durationMinutes: 45, priceCents: 30000 });
  expect(parsed.entries.every((e) => e.massageRoomTypes === undefined)).toBe(true);

  // 导出不再带「支持房型」列，再导回保持名称/分类/编号/价格完全一致且无支持房型警告
  const exported = buildWorkbook([exportSheet('massage', parsed.entries, '汤崎')]);
  const reparsed = parse(exported);
  expect(reparsed.issues.filter((i) => i.level === 'error')).toEqual([]);
  expect(reparsed.issues.filter((i) => i.field === '支持房型')).toEqual([]);
  expect(reparsed.entries.map((e) => [e.code, e.section, e.name, e.priceCents, e.price2Cents])).toEqual(parsed.entries.map((e) => [e.code, e.section, e.name, e.priceCents, e.price2Cents]));
});
