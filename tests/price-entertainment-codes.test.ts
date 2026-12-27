// 娱乐价格新模版（店主 2026-12-11）：类型、数量、价格、备注、其他备注；「其他备注」写的设备号 / 房间号就是休闲娱乐的台位编码。
// 照店主给的模版写法：「设备号：PS01～PS03、P S05～P S13、PS15～PS19」（多打的空格）、「C501～503」（区间后半截省了字母）。
// 用合成的小表，不放门店的原表。不要数据库。

import { describe, expect, it } from 'vitest';
import { test } from './steps';
import { buildWorkbook } from '../src/server/lib/xlsx';
import { readXlsx } from '../src/server/lib/xlsx-read';
import { deviceCodesOf, parsePriceCatalog } from '../src/server/spreadsheets/price-catalog/parse';
import { priceSheet as exportSheet } from '../src/server/modules/price-catalog/sheet-io';
import { splitAppend } from '../src/shared/price-catalog';
import { priceSheet, type Row } from './price-workbook';

const HEAD: Row = ['类型', '数量', '价格', '备注', '其他备注'];
const parse = (rows: Row[]) => parsePriceCatalog(readXlsx(buildWorkbook([priceSheet('娱乐价格', [['合成门店'], HEAD, ...rows])])), { only: 'entertainment' });

describe('设备号的读法', () => {
  it('区间、省了字母的后半截、号里多打的空格；没写「设备号」这几个字的不猜', () => {
    expect(deviceCodesOf('设备号：PS01～PS03、P S05～P S13、PS15～PS19')).toEqual([
      'PS01',
      'PS02',
      'PS03',
      ...['05', '06', '07', '08', '09', '10', '11', '12', '13'].map((n) => `PS${n}`),
      'PS15',
      'PS16',
      'PS17',
      'PS18',
      'PS19',
    ]);
    const c = deviceCodesOf('设备号：C201、C202、C301～C303、C401～C403、C405～C409、C501～503、C505、C506')!;
    expect(c).toHaveLength(18);
    expect(c.slice(-5)).toEqual(['C501', 'C502', 'C503', 'C505', 'C506']);
    expect(deviceCodesOf('房间号: E301-E303。另有说明 X999')).toEqual(['E301', 'E302', 'E303']);
    expect(deviceCodesOf('加钟/19.9')).toBeNull();
    expect(deviceCodesOf('新生及娱乐')).toBeNull();
  });
});

test('娱乐价格新模版', async ({ step }) => {
  await step('「其他备注」的设备号记在这一行上；数量对不上提醒；没写设备号的照旧按数量；旧模版（没有其他备注）照样导', () => {
    const p = parse([
      ['畅玩卷', null, 99, '新生及娱乐', null],
      ['PS5游戏机', 17, '39/2h', '加钟/19.9', '设备号：PS01～PS03、P S05～P S13、PS15～PS19'],
      ['台球', 4, '39/2h', '加钟/19.9', null],
      ['大厅电竞', 19, '39/2h', '加钟/19.9', '设备号：C201、C202、C301～C303、C401～C403、C405～C409、C501～503、C505、C506'],
    ]);
    expect(p.issues.filter((i) => i.level === 'error')).toEqual([]);
    const by = (n: string) => p.entries.find((e) => e.name === n)!;
    expect(by('PS5游戏机')).toMatchObject({ unitsCount: 17, priceCents: 3900, durationMinutes: 120, extraPriceCents: 1990, note: '' });
    expect(by('PS5游戏机').roomNumbers).toHaveLength(17);
    expect(by('PS5游戏机').roomNumbers).not.toContain('PS04');
    expect(by('台球').roomNumbers).toEqual([]);
    expect(by('畅玩卷')).toMatchObject({ kind: 'play_pass', note: '新生及娱乐', roomNumbers: [] });
    // 数量写 19、设备号认出 18 个：提醒（台位按设备号建），不挡导入
    expect(p.issues.find((i) => i.level === 'warning' && i.row === 6)).toMatchObject({ field: '其他备注' });
    expect(p.issues.find((i) => i.row === 6)!.message).toContain('认出 18 个');

    const old = parsePriceCatalog(readXlsx(buildWorkbook([priceSheet('娱乐价格', [['合成门店'], ['类型', '数量', '价格', '备注'], ['台球', 4, '39/2h', '加钟/19.9']])])), { only: 'entertainment' });
    expect(old.issues).toEqual([]);
    expect(old.entries[0]).toMatchObject({ name: '台球', unitsCount: 4, roomNumbers: [] });
  });
  await step('设备号写在「备注」里也认；不像台位编码的、两种娱乐写了同一个号的报错', () => {
    const p = parse([['乒乓球', 2, '39/2h', '加钟/19.9 设备号：PP01、PP02', null]]);
    expect(p.issues).toEqual([]);
    expect(p.entries[0]).toMatchObject({ roomNumbers: ['PP01', 'PP02'], extraPriceCents: 1990, note: '' });

    const dupe = parse([
      ['乒乓球', 1, '39/2h', null, '设备号：PP01'],
      ['手动足球', 1, '39/2h', null, '设备号：PP01'],
    ]);
    expect(dupe.issues.find((i) => i.level === 'error')).toMatchObject({ row: 4, field: '其他备注' });
  });
  await step('按模板导出照《价目表 1119》四列（TZ1）：设备号写在备注最后，导回去一样', () => {
    const p = parse([['PS5游戏机', 17, '39/2h', '加钟/19.9', '设备号：PS01～PS03、P S05～P S13、PS15～PS19']]);
    const sheet = exportSheet('entertainment', p.entries, '合成门店');
    expect(sheet.rows[1]!.cells.map((c) => (c && typeof c === 'object' && 'v' in c ? c.v : c))).toEqual(['类型', '数量', '价格', '备注', '项目编码（系统生成）']);
    const back = parsePriceCatalog(readXlsx(buildWorkbook([sheet])), { only: 'entertainment' });
    expect(back.issues).toEqual([]);
    expect(back.entries[0]!.roomNumbers).toEqual(p.entries[0]!.roomNumbers);
  });
});

describe('只追加', () => {
  it('同一张表、同一个分类里同名的算原来就有（不分大小写、空格），别的追加', () => {
    const base = [
      { sheet: 'entertainment' as const, section: '', category: '', name: '台球' },
      { sheet: 'entertainment' as const, section: '', category: '', name: 'PS5 游戏机' },
    ];
    const incoming = [
      { sheet: 'entertainment' as const, section: '', category: '', name: 'ps5游戏机' },
      { sheet: 'entertainment' as const, section: '', category: '', name: '斯诺克' },
      { sheet: 'store' as const, section: '', category: '', name: '台球' },
    ];
    const r = splitAppend(base, incoming);
    expect(r.existing.map((e) => e.name)).toEqual(['ps5游戏机']);
    expect(r.added.map((e) => `${e.sheet}:${e.name}`)).toEqual(['entertainment:斯诺克', 'store:台球']);
  });
});
