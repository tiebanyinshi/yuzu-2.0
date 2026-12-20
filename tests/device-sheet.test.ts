// 设备按表格导入的识别与规划（店主 2026-12-16，@shared/device-sheet）：不连数据库。
//   · 认型号：RC300、小闪2、TM-T83III（写成 TM-T83lll、M352A 也认）、M378A 按 TM-L100、GE231、商米 V3 / L3 / D3 Pro / FT2；
//     认不出型号的按名称（出单机、标签机、刷卡器）；电视、电脑、手机、办公打印机跳过；
//   · 台数、部门 → 区域、合计行、未到货；
//   · 一个部门一张表按工作表名分部门，只有一张表按「使用部门」；编号接着已有的最大序号、序号记进备注；
//   · 已登记的（同区域、同种类、同型号的启用设备）不重复登记，按表里的先后算；停用的不算、编号不重用。
// 全部是合成数据。

import { describe, expect, it } from 'vitest';
import {
  defaultAreaFor,
  isDeviceSheetHeader,
  planDeviceSheet,
  recognizeDevice,
  sheetQuantity,
  type DeviceSheetInputSheet,
  type ExistingDevice,
  type RecognizedDevice,
} from '../src/shared/device-sheet';

const HEAD = ['序号', '设备名称', '设备类别', '品牌', '型号', '台数', '用途', '使用部门', '存放位置', '备注'];
const sheet = (name: string, lines: (string | number)[][], head = HEAD): DeviceSheetInputSheet => ({
  name,
  header: head,
  rows: lines.map((cells, i) => ({ row: i + 3, cells: cells.map(String) })),
});
const hit = (name: string, brand: string, model: string, category = '') => recognizeDevice({ name, category, brand, model }) as RecognizedDevice;
const skipped = (name: string, brand = '', model = '', category = '') => 'skip' in recognizeDevice({ name, category, brand, model });

describe('认设备', () => {
  it('按型号认：读卡器、扫码盒、小票机、标签机、商米终端', () => {
    expect(hit('手牌感应器', '', 'RC300')).toMatchObject({ kind: 'card_reader', brand: '普瑞迪', model: 'RC300', connection: 'keyboard', catalogKey: 'rc300' });
    expect(hit('刷卡器', '', 'ic读卡器 RC300')).toMatchObject({ kind: 'card_reader', catalogKey: 'rc300' });
    expect(hit('扫码支付盒', '商米', '小闪2')).toMatchObject({ kind: 'scanner', model: '小闪2', connection: 'keyboard', catalogKey: 'flash2' });
    expect(hit('爱普生打印机', '爱普生', 'TM-T83lll')).toMatchObject({ kind: 'printer', model: 'TM-T83III', connection: 'network', options: { paperWidth: 80 }, catalogKey: 'tmt83' });
    expect(hit('小票打印机', '爱普生', 'TM-T83Ⅲ')).toMatchObject({ kind: 'printer', model: 'TM-T83III' });
    const m352 = hit('出单机', '', '爱普生-M352A\n');
    expect(m352).toMatchObject({ kind: 'printer', model: 'TM-T83III', catalogKey: 'tmt83' });
    expect(m352.note).toContain('M352A');
    const m378 = hit('标签机', '', '爱普生 M378A');
    expect(m378).toMatchObject({ kind: 'label_printer', model: 'TM-L100', options: { labelLanguage: 'escpos' }, catalogKey: 'tml100' });
    expect(m378.note).toBe('表里型号写 M378A，按 TM-L100 登记'); // 店主 2026-12-18 定照此登记，不再提示待核
    expect(hit('标签机', '', '得力-GE231')).toMatchObject({ kind: 'label_printer', brand: '得力', model: 'GE231', connection: 'print_server', catalogKey: null });
    expect(hit('V3', '商米', 'V3 NFC版')).toMatchObject({ kind: 'terminal', model: 'V3 NFC 版', connection: 'none', catalogKey: 'v3' });
    expect(hit('智能挂壁终端', '商米', 'V3NFC版')).toMatchObject({ kind: 'terminal', catalogKey: 'v3' });
    expect(hit('智能移动终端', '商米', 'L3NFC版')).toMatchObject({ kind: 'terminal', model: 'L3 NFC 版', catalogKey: null });
    expect(hit('D3 PRO 智能台式终端', '商米', 'F3510')).toMatchObject({ kind: 'terminal', model: 'D3 Pro 单屏', catalogKey: 'd3pro' });
    expect(hit('点单机', '商米', 'SUNMI D3 PRO')).toMatchObject({ catalogKey: 'd3pro' });
    expect(hit('收银显示屏', '商米', 'D3')).toMatchObject({ kind: 'terminal', model: 'D3', catalogKey: null });
    expect(hit('智能交互终端', '商米', 'FT2')).toMatchObject({ kind: 'terminal', model: 'FT2', catalogKey: 'ft2' });
    expect(hit('打印服务器', '华科', 'G4')).toMatchObject({ kind: 'print_server', catalogKey: 'g4' });
  });

  it('认不出型号的按名称；系统不连的跳过', () => {
    expect(hit('厨房出单机', '某牌', 'X-1')).toMatchObject({ kind: 'printer', model: 'X-1', connection: 'network', catalogKey: null });
    expect(hit('标签机', '某牌', 'L-9')).toMatchObject({ kind: 'label_printer', options: { labelLanguage: 'tspl', labelWidthMm: 40, labelHeightMm: 30 } });
    expect(hit('IC刷卡器', '', '')).toMatchObject({ kind: 'card_reader', connection: 'keyboard' });
    expect(hit('扫码枪', '', '')).toMatchObject({ kind: 'scanner' });
    expect(hit('收银机', '某牌', 'P1')).toMatchObject({ kind: 'terminal' });
    for (const [name, brand, model, category] of [
      ['电视', '小米', 'A Pro 70', '电视'],
      ['台式电脑', '苹果', '', '电脑'],
      ['笔记本电脑', '', 'MateBookPro', '笔记本'],
      ['手机', '华为荣耀', '', '手机'],
      ['打印机', '惠普', 'M30W', '打印机'],
      ['广告机', '康佳', 'SW32MSZ', '电脑'],
      ['情侣包房投影', '坚果', 'J10S', ''],
      ['电子显示屏', '', '', '其他'],
    ]) {
      expect(skipped(name!, brand!, model!, category!), name).toBe(true);
    }
  });

  it('台数、表头、部门 → 区域', () => {
    expect(sheetQuantity('')).toBe(1);
    expect(sheetQuantity('6')).toBe(6);
    expect(sheetQuantity('6.0')).toBe(6);
    expect(sheetQuantity('６台')).toBe(6);
    expect(sheetQuantity('0')).toBe(0);
    expect(sheetQuantity('2.5')).toBeNull();
    expect(sheetQuantity('-1')).toBeNull();
    expect(sheetQuantity('201')).toBeNull();
    expect(sheetQuantity('几台')).toBeNull();
    expect(isDeviceSheetHeader(HEAD)).toBe(true);
    expect(isDeviceSheetHeader(['电子设备统计表'])).toBe(false);
    expect(isDeviceSheetHeader(['名称', '数量'])).toBe(true);
    expect(defaultAreaFor('前厅部')).toBe('收银');
    expect(defaultAreaFor('接待处')).toBe('接待');
    expect(defaultAreaFor('康美部')).toBe('按摩');
    expect(defaultAreaFor('男宾部')).toBe('助浴');
    expect(defaultAreaFor('女宾部')).toBe('助浴');
    expect(defaultAreaFor('餐饮部')).toBe('餐厅');
    expect(defaultAreaFor('娱乐部')).toBe('娱乐');
    expect(defaultAreaFor('出品部')).toBe('后厨');
    expect(defaultAreaFor('工程部')).toBeNull();
  });
});

describe('算一遍', () => {
  const book = () => [
    sheet('前厅部', [
      [1, '台式电脑', '电脑', '苹果', '', 4, '收银结账', '前厅部', '收银台', ''],
      [2, '手牌感应器', '', '', 'RC300', 3, '刷手牌', '前厅部', '收银台', ''],
      [3, '爱普生打印机', '打印机', '爱普生', 'TM-T83lll', 2, '账单打印', '前厅部', '收银台', ''],
      [4, 'V3', '', '商米', 'V3 NFC版', 1, '接待', '前厅部', '接待台', ''],
      ['合计', '', '', '', '', 10, '', '', '', ''],
    ]),
    sheet('康美部', [
      [1, '休息大厅电视', '', '某牌', 'A1000', 100, '', '', '休息大厅', ''],
      [2, '智能移动终端', '', '商米', 'L3NFC版', 2, '', '', '', ''],
      [3, '电脑【台式】', '', '', '', 3, '输单', '', '', '未到货'],
      [4, '小票打印机', '', '爱普生', 'TM-T83III', 1, '', '', '', '未到货'],
    ]),
    { name: '说明', header: ['填写说明'], rows: [{ row: 2, cells: ['一个部门一张表'] }] },
  ];

  it('多张表按工作表名分部门；跳过的写原因；编号按区域排、序号记进备注', () => {
    const plan = planDeviceSheet({ fileName: '电子设备统计表.xlsx', sheets: book(), existing: [], areas: {} });
    expect(plan.issues).toEqual([]);
    expect(plan.sheets.map((s) => [s.name, s.read])).toEqual([
      ['前厅部', true],
      ['康美部', true],
      ['说明', false],
    ]);
    expect(plan.departments).toEqual([
      { name: '前厅部', area: '收银', guessed: true, units: 6 },
      { name: '康美部', area: '按摩', guessed: true, units: 2 },
    ]);
    expect(plan.createCount).toBe(8);
    expect(plan.skippedUnits).toBe(4 + 100 + 3 + 1);
    const codes = plan.rows.flatMap((r) => r.create.map((c) => c.code));
    expect(codes).toEqual(['RDR-SY-01', 'RDR-SY-02', 'RDR-SY-03', 'PRN-SY-01', 'PRN-SY-02', 'TRM-SY-01', 'TRM-AM-01', 'TRM-AM-02']);
    const rc = plan.rows.find((r) => r.model === 'RC300')!;
    expect(rc.create[0]).toMatchObject({ name: '前厅部 · 手牌感应器 1', kind: 'card_reader', area: '收银', brand: '普瑞迪', catalogKey: 'rc300' });
    expect(rc.create[0]!.note).toBe('按表格导入：电子设备统计表.xlsx · 前厅部 第 4 行（序号 2）；用途 刷手牌；位置 收银台');
    const tv = plan.rows.find((r) => r.name === '休息大厅电视')!;
    expect(tv).toMatchObject({ action: 'skip', quantity: 100 });
    expect(tv.skipReason).toContain('资产与易耗');
    expect(plan.rows.find((r) => r.name === '小票打印机')!.skipReason).toContain('未到货');
    expect(plan.rows.some((r) => r.name === '合计' || r.name === '')).toBe(false);
  });

  it('选了区域照选的；认不出区域的部门要选', () => {
    const sheets = [sheet('工程部', [[1, '扫码枪', '', '', '', 1, '', '', '', '']]), ...book()];
    const blocked = planDeviceSheet({ fileName: 'x.xlsx', sheets, existing: [], areas: {} });
    expect(blocked.issues.map((i) => i.message)).toEqual(['部门「工程部」认不出登记到哪个区域：请在上面给它选一个区域']);
    expect(blocked.createCount).toBe(0);
    const ok = planDeviceSheet({ fileName: 'x.xlsx', sheets, existing: [], areas: { 工程部: '后厨', 前厅部: '接待', 康美部: '不存在的区域' } });
    expect(ok.issues).toEqual([]);
    expect(ok.departments.map((d) => [d.name, d.area, d.guessed])).toEqual([
      ['工程部', '后厨', false],
      ['前厅部', '接待', false],
      ['康美部', '按摩', true],
    ]);
    expect(ok.rows.find((r) => r.name === '扫码枪')!.create.map((c) => c.code)).toEqual(['SCN-HC-01']);
    expect(ok.rows.find((r) => r.model === 'RC300')!.create.map((c) => c.code)).toEqual(['RDR-JD-01', 'RDR-JD-02', 'RDR-JD-03']);
  });

  it('已登记的不重复：同区域同种类同型号的启用设备按表里的先后算；停用的不算、编号不重用', () => {
    const existing: ExistingDevice[] = [
      // 以前按采购清单导入的两台读卡器（同型号）、一台停用的读卡器、一台别的区域的小票机
      { code: 'RDR-SY-01', kind: 'card_reader', model: 'RC300', area: '收银', enabled: true },
      { code: 'RDR-SY-02', kind: 'card_reader', model: 'RC300', area: '收银', enabled: true },
      { code: 'RDR-SY-07', kind: 'card_reader', model: 'RC300', area: '收银', enabled: false },
      { code: 'PRN-JD-01', kind: 'printer', model: 'TM-T83III', area: '接待', enabled: true },
    ];
    const plan = planDeviceSheet({ fileName: 'x.xlsx', sheets: book(), existing, areas: {} });
    const rc = plan.rows.find((r) => r.model === 'RC300')!;
    expect(rc.registered).toBe(2);
    expect(rc.create.map((c) => c.code)).toEqual(['RDR-SY-08']);
    expect(plan.rows.find((r) => r.model === 'TM-T83III')!.registered).toBe(0);
    expect(plan.registeredCount).toBe(2);
    expect(plan.createCount).toBe(6);

    // 全部登记过：再算一遍什么都不建
    const all = plan.rows.flatMap((r) => r.create.map((c): ExistingDevice => ({ code: c.code, kind: c.kind, model: c.model, area: c.area, enabled: true })));
    const again = planDeviceSheet({ fileName: 'x.xlsx', sheets: book(), existing: [...existing, ...all], areas: {} });
    expect(again.createCount).toBe(0);
    expect(again.registeredCount).toBe(8);
  });

  it('只有一张表（或 CSV）时按「使用部门」分部门；没写的记「未填部门」', () => {
    const one = sheet('Sheet1', [
      [1, '扫码支付盒', '', '商米', '小闪2', 2, '', '前厅部', '', ''],
      [2, '点单机', '', '商米', 'D3 PRO', 1, '', '娱乐部', '', ''],
      [3, '刷卡器', '', '', 'RC300', 1, '', '', '', ''],
    ]);
    const plan = planDeviceSheet({ fileName: 'x.csv', sheets: [one], existing: [], areas: { 未填部门: '休息' } });
    expect(plan.departments.map((d) => [d.name, d.area])).toEqual([
      ['前厅部', '收银'],
      ['娱乐部', '娱乐'],
      ['未填部门', '休息'],
    ]);
    expect(plan.rows.flatMap((r) => r.create.map((c) => c.code))).toEqual(['SCN-SY-01', 'SCN-SY-02', 'TRM-YL-01', 'RDR-XX-01']);
  });

  it('台数不对报问题；一次最多 300 台', () => {
    const bad = planDeviceSheet({ fileName: 'x.xlsx', sheets: [sheet('前厅部', [[1, '刷卡器', '', '', 'RC300', '两台', '', '', '', '']])], existing: [], areas: {} });
    expect(bad.issues).toEqual([{ sheet: '前厅部', row: 3, message: '「刷卡器」的台数「两台」不对：写 0–200 的整数，空着按 1 台' }]);
    const many = planDeviceSheet({
      fileName: 'x.xlsx',
      sheets: [
        sheet('前厅部', [
          [1, '刷卡器', '', '', 'RC300', 200, '', '', '', ''],
          [2, '扫码盒', '', '商米', '小闪2', 101, '', '', '', ''],
        ]),
      ],
      existing: [],
      areas: {},
    });
    expect(many.createCount).toBe(301);
    expect(many.issues.map((i) => i.message)).toEqual(['一次最多登记 300 台，这份要登记 301 台：请分成几份导入']);
  });
});

describe('全表设备与旧版按表导入衔接', () => {
  const tables = [
    sheet('男宾部', [[1, '读卡器', '', '', 'RC300', 2, '核验', '接待组', '一区', '']]),
    sheet('女宾部', [
      [1, '读卡器', '', '', 'RC300', 2, '核验', '接待组', '二区', ''],
      [2, '电视', '大屏', '甲', 'T', 3, '展示', '', '二区', '未定'],
    ]),
  ];
  const file = { fileName: '登记.xlsx', sheets: tables, areas: {}, existing: [] };
  it('旧版只导过同区一个部门，另一个部门照台数导入，手工同型号不抵扣', () => {
    const older = planDeviceSheet(file).rows[0]!.create.map((d) => ({ ...d, enabled: true }));
    const manual = { code: 'RDR-ZY-08', area: '助浴', kind: 'card_reader' as const, model: 'RC300', enabled: true };
    const p = planDeviceSheet({ ...file, existing: [...older, manual], allDevices: true });
    expect(p.rows.map((r) => [r.registered, r.create.length])).toEqual([
      [2, 0],
      [0, 2],
      [0, 3],
    ]);
    expect(p.rows[1]!.create.map((d) => d.code)).toEqual(['RDR-ZY-09', 'RDR-ZY-10']);
    expect(p.rows[2]!.create[2]!.options.registry).toMatchObject({ only: true, pending: '未定', department: '女宾部', source: { unit: 3, quantity: 3, sequence: '2' } });
  });
  it('同款拆行、不同使用部门各自对数，某行增量只补该行', () => {
    const groups = (n: number) => [
      sheet('前厅部', [
        [1, '屏幕', '', '', 'T', 2, '展示', '甲组', 'A'],
        [2, '屏幕', '', '', 'T', n, '展示', '乙组', 'B'],
      ]),
      sheet('餐饮部', []),
    ];
    const first = planDeviceSheet({ ...file, sheets: groups(3), allDevices: true });
    const existing = first.rows.flatMap((r) => r.create.map((d) => ({ ...d, enabled: true })));
    const next = planDeviceSheet({ ...file, existing, allDevices: true, sheets: groups(4) });
    expect(next.createCount).toBe(1);
    expect(next.rows[1]!.create[0]!.options.registry).toMatchObject({ userDepartment: '乙组', location: 'B', source: { unit: 4, quantity: 4 } });
  });
});
