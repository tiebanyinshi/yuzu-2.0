// 真正起子进程，核对消息里的 Buffer、日期、错误与常用导入导出。不需要数据库。
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildWorkbook, buildXlsx, zip, type XlsxSheet } from '../src/server/lib/xlsx';
import { checkReadResult } from '../src/server/spreadsheets/result-limit';
import { png, wpsSheet } from './wps-sheet';
import { unzip, XlsxReadError } from '../src/server/lib/xlsx-read';
import {
  downloadSignal,
  prepareImport,
  readImportFile,
  readEquipmentFile,
  readStatementFile,
  readOrdersFile,
  previewBoardFile,
  previewTrainingFile,
  readMaterialFile,
  readPayrollFile,
  readMenuFile,
  stopSheetWorker,
  writeWorkbook,
  writeXlsx,
} from '../src/server/spreadsheets/run';

afterAll(stopSheetWorker);
const sheet: XlsxSheet = { name: '商品', columns: [{ header: '金额' }, { header: '照片' }], rows: [[12.34, null]] };

describe('表格子进程', () => {
  it('回传预算按实际内容计，原始二进制也限大小，复用同一个对象只算一次', () => {
    const part = new ArrayBuffer(33 * 1024 * 1024);
    expect(() => checkReadResult({ first: part, second: part })).not.toThrow();
    expect(() => checkReadResult({ first: part, second: new ArrayBuffer(part.byteLength) })).toThrow(/分成几份/);
    // 只发自己的可枚举属性，继承来的不算。
    const row = Object.assign(Object.create({ fromPrototype: '字'.repeat(34 * 1024 * 1024) }) as object, { price: 10 });
    expect(() => checkReadResult(row)).not.toThrow();
  });

  it('单表含图片、多表含命名范围，生成的文件逐字节一致', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+sOWEAAAAASUVORK5CYII=', 'base64');
    const withImage: XlsxSheet = { ...sheet, images: [{ row: 0, col: 1, image: { ext: 'png', data: png } }] };
    expect((await writeXlsx(withImage)).equals(buildXlsx(withImage))).toBe(true);
    const sheets = ['名单', '选项'].map((name) => ({ name, widths: [18], rows: [{ cells: ['甲'] }] }));
    const names = [{ name: 'opt_list', sheet: '选项', range: '$A$1:$A$1' }];
    expect((await writeWorkbook(sheets, names)).equals(buildWorkbook(sheets, names))).toBe(true);
  });

  it('培训预览按行数裁剪，文件坏了仍能继续打开下一份', async () => {
    await expect(previewTrainingFile(Buffer.from('bad'))).rejects.toBeInstanceOf(XlsxReadError);
    const book = await previewTrainingFile(buildXlsx({ ...sheet, rows: Array.from({ length: 501 }, (_, i) => [i, null]) }));
    expect(book.sheets[0]?.truncated).toBe(true);
    expect(book.sheets[0]?.rows).toHaveLength(500);
    expect(book.sheets[0]?.rows.at(-1)).toEqual(['498', '']);
  });

  it('带回预检汇总、发布需要的分组和原来的业务错误', async () => {
    const store = { id: 3, name: '测试甲店', code: 'S3' };
    const day = '2026-01-01';
    const file = buildXlsx({
      name: '明细',
      columns: ['营业日期', '订单号', '手牌号', '项目名称', '销售金额(元)', '优惠金额（元）', '销售收入(元)', '门店'].map((header) => ({ header })),
      rows: [[day, 'A001', '001', '项目甲', '1,200.10', 10.1, 1190, store.name]],
    });
    const preview = await previewBoardFile(file, day, store);
    expect(preview.summary).toMatchObject({ storeId: 3, storeMatched: true, visits: 1, revenue: 119000 });
    expect(preview.parts?.tiers[2]).toEqual({ visits: 1, revenue: 119000 });
    await expect(previewBoardFile(file, '2026-01-02', store)).rejects.toMatchObject({ status: 422, code: 'BOARD_PREVIEW_INVALID', message: expect.stringContaining('营业日期') });
  });

  it('食堂旧表单独指定周一，菜单和提示保持不变', async () => {
    const xlsxBase64 = readFileSync(new URL('./fixtures/xls/canteen-week.xls', import.meta.url)).toString('base64');
    const week = await readMenuFile({ fileName: '菜单.xls', xlsxBase64 }, 'Asia/Shanghai', '2026-12-14');
    expect(week.firstDate).toBe('2026-12-14');
    expect(week.menus).toHaveLength(14);
    await expect(readMenuFile({ fileName: '菜单.csv', csv: '甲,乙\n丙,丁' }, 'Asia/Shanghai')).rejects.toMatchObject({ status: 422, code: 'CANTEEN_MENU_NO_HEADER' });
  });

  it('没有年份的菜单从接单时门店的自然日推算，跨午夜按传入的时区判定', async () => {
    // 6 月 14 日离去年的 12 月 14 日更近（周日），15 日离今年的更近（周一）。
    const file = { fileName: '菜单.xls', xlsxBase64: readFileSync(new URL('./fixtures/xls/canteen-week.xls', import.meta.url)).toString('base64') };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-06-15T00:30:00+08:00'));
      await expect(readMenuFile(file, 'Asia/Shanghai')).resolves.toMatchObject({ firstDate: '2026-12-14', dateSource: 'title' });
      await expect(readMenuFile(file, 'UTC')).rejects.toMatchObject({ code: 'CANTEEN_MENU_WEEKDAY' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('物料跨工作表找表头，按别名找报价日期，保留原始行号、链接和文件摘要', async () => {
    const book = buildWorkbook([
      { name: '说明', widths: [10], rows: [{ cells: ['填写须知'] }] },
      { name: '数据', widths: [10, 8, 12], rows: [{ cells: ['按部门'] }, { cells: ['编码', '名称', '报价有效期至'] }, { cells: ['0001', '白毛巾', 46023] }] },
    ]);
    const result = await readMaterialFile({ xlsxBase64: book.toString('base64') });
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.headerRow).toBe(2);
    expect(result.rows).toEqual([{ row: 3, cells: ['0001', '白毛巾', '2026-01-01'], links: [null, null, null] }]);
    const csv = await readMaterialFile({ csv: '编码,名称\n0001,白毛巾' });
    expect(csv.rows[0]?.cells).toEqual(['0001', '白毛巾']);
  });

  it('网银手动指定日期优先，记住的列不匹配时重新识别，回传流水不带整张表', async () => {
    const book = buildWorkbook([{ name: '明细', widths: [12, 12, 10], rows: [{ cells: ['交易日期', '确认日', '金额'] }, { cells: [46023, 46024, 12.34] }] }]);
    const upload = { xlsxBase64: book.toString('base64') };
    const saved = { date: '交易日期', amount: '金额' };
    const manual = await readStatementFile({ ...upload, columnMap: { ...saved, date: '确认日' } }, saved);
    expect(manual.lines).toMatchObject([{ txnDate: '2026-01-02', amountCents: 1234 }]);
    expect(manual).not.toHaveProperty('sheet');
    const fallback = await readStatementFile(upload, { date: '旧日期', amount: '金额' });
    expect(fallback.lines).toMatchObject([{ txnDate: '2026-01-01' }]);
    expect(fallback.sha256).toBe(manual.sha256);
  });

  it('渠道记住的英文列可还原入住、离店两列的日期，忽略输入里的其他字段', async () => {
    const book = buildWorkbook([{ name: '订单', widths: [12, 12, 12, 12, 12], rows: [{ cells: ['No', 'Arrival', 'Departure', 'Room', 'Total'] }, { cells: ['A1', 46023, 46025, '单人', 12.34] }] }]);
    const upload = { xlsxBase64: book.toString('base64'), other: () => null };
    const result = await readOrdersFile(upload, { orderNo: 'No', checkin: 'Arrival', checkout: 'Departure', roomType: 'Room', amount: 'Total' });
    expect(result.problem).toBeNull();
    expect(result.orders).toMatchObject([{ orderNo: 'A1', checkin: '2026-01-01', checkout: '2026-01-03', nights: 2, amountCents: 1234 }]);
    expect(result).not.toHaveProperty('sheet');
  });

  it('商品库取指定的商品清单，商城按表头找 SKU 和价格有效期', async () => {
    const book = buildWorkbook([
      { name: '说明', widths: [12], rows: [{ cells: ['登记号'] }, { cells: ['示例'] }] },
      { name: '商品清单', widths: [12], rows: [{ cells: ['* sku 编码'] }, { cells: ['P1'] }] },
      { name: '商城', widths: [12, 12, 12], rows: [{ cells: ['SKU编号', '物品名称', '有效期'] }, { cells: ['K1', '测试', 46023] }] },
    ]);
    const file = { xlsxBase64: book.toString('base64') };
    expect((await readImportFile(file, 'product')).rows[0]?.cells).toEqual(['P1']);
    expect((await readImportFile(file, 'sku')).rows[0]?.cells).toEqual(['K1', '测试', '2026-01-01']);
  });

  it('物料表的图片按行和列归位，去重后只回传路径，更换图片时整份摘要变化', async () => {
    const file = wpsSheet(
      [
        ['编码', '名称', '商品图1（封面）', '商品图2', '商品图3'],
        ['A1', '杯子', 'ID_B', 'ID_A', 'ID_B'],
      ],
      { ID_A: png(1), ID_B: png(2) },
      [2],
    );
    const xlsxBase64 = file.toString('base64');
    const first = await readMaterialFile({ xlsxBase64, mediaKey: 'm1' });
    expect(first.pics.byRow).toEqual(new Map([[2, ['xl/media/image2.png', 'xl/media/image1.png']]]));
    expect(first.pics.issues).toMatchObject([{ row: 2, message: expect.stringContaining('浮在格子') }]);
    const other = await readMaterialFile({ xlsxBase64, mediaKey: 'm2' });
    expect(first.sha256).not.toBe(other.sha256);
    expect(first.pics).toEqual(other.pics);
  });

  it('工资表只认第一张，有公式没结果时仍提示原格子', async () => {
    const file = buildWorkbook([{ name: '工资', widths: [10, 10, 10], rows: [{ cells: ['姓名', '工号', '合计'] }, { cells: ['甲', '001', { v: null, f: '1+1' }] }] }]);
    await expect(readPayrollFile(file.toString('base64'))).rejects.toMatchObject({ status: 422, code: 'IMPORT_FILE_INVALID', message: expect.stringContaining('C2') });
  });

  it('共享字符串展开后太大时在子进程内拒绝，正常小表照常读', async () => {
    const parts = unzip(buildXlsx(sheet));
    parts.set('xl/sharedStrings.xml', Buffer.from(`<sst><si><t>${'甲'.repeat(32767)}</t></si></sst>`));
    const rows = Array.from({ length: 1050 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="s"><v>0</v></c></row>`).join('');
    parts.set('xl/worksheets/sheet1.xml', Buffer.from(`<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>名称</t></is></c></row>${rows}</sheetData></worksheet>`));
    const file = zip([...parts].map(([name, data]) => ({ name, data })));
    await expect(readMaterialFile({ xlsxBase64: file.toString('base64') })).rejects.toMatchObject({ status: 422, code: 'IMPORT_TOO_LARGE' });
    await expect(readMaterialFile({ csv: '编码,名称\nxx,白毛巾' })).resolves.toMatchObject({ header: ['编码', '名称'] });
  });

  it('多张设备表各自能放下、合起来展开太大时拒绝，能继续处理下一份', async () => {
    const parts = unzip(buildWorkbook(['一楼', '二楼'].map((name) => ({ name, widths: [10, 10, 10], rows: [{ cells: ['设备名称', '型号', '备注'] }] }))));
    parts.set('xl/sharedStrings.xml', Buffer.from(`<sst><si><t>${'甲'.repeat(32767)}</t></si></sst>`));
    const rows = Array.from({ length: 200 }, (_, i) => `<row r="${i + 2}">${['A', 'B', 'C'].map((c) => `<c r="${c}${i + 2}" t="s"><v>0</v></c>`).join('')}</row>`).join('');
    for (const i of [1, 2]) {
      const path = `xl/worksheets/sheet${i}.xml`;
      parts.set(
        path,
        Buffer.from(
          parts
            .get(path)!
            .toString()
            .replace('</sheetData>', rows + '</sheetData>'),
        ),
      );
    }
    const file = zip([...parts].map(([name, data]) => ({ name, data })));
    await expect(readEquipmentFile({ xlsxBase64: file.toString('base64') }, 'devices')).rejects.toMatchObject({ status: 422, code: 'IMPORT_TOO_LARGE' });
    const result = await readEquipmentFile({ csv: '设备名称,型号\n显示器,型号甲' }, 'devices');
    expect(result[0]?.rows[0]?.cells).toEqual(['显示器', '型号甲']);
  });

  it('跨表找带别名的表头，转换日期，上传对象里的其它属性不传给子进程', async () => {
    const book = buildWorkbook([
      { name: '说明', widths: [10], rows: [{ cells: ['名称'] }] },
      { name: '集采', widths: [12, 12, 16], rows: [{ cells: ['部门'] }, { cells: ['物品名称', '数量', '期望到货日期'] }, { cells: ['毛巾', 12, 46023] }] },
    ]);
    const upload = {
      xlsxBase64: book.toString('base64'),
      unrelated: () => {
        throw new Error('不应传给子进程');
      },
    };
    const result = await readImportFile(upload, {
      required: [
        ['产品名称', '物品名称'],
        ['采购数量', '数量'],
      ],
      anySheet: true,
      dateColumns: ['期望到货日期'],
    });
    expect(result.headerRow).toBe(2);
    expect(result.rows[0]?.cells).toEqual(['毛巾', '12', '2026-01-01']);
    const csv = await readImportFile({ csv: '填写说明\n姓名,手机号\n甲,000000' }, { required: ['姓名', '手机号'] });
    expect(csv.rows[0]?.row).toBe(3);
    expect(csv.rows[0]?.cells).toEqual(['甲', '000000']);
  });

  it('开事务前已经读完，锁内可重复取同一份结果，已办理的操作不受读表失败影响', async () => {
    const first = await prepareImport(readImportFile({ csv: '编码,名称\n0001,甲' }));
    expect(first()).toBe(first());
    const bad = await prepareImport(readImportFile({ xlsxBase64: Buffer.from('bad').toString('base64') }));
    expect(bad).toThrow(expect.objectContaining({ code: 'IMPORT_FILE_INVALID' }));
  });

  it('下载连接提前断开只撤掉该下载，已断开时不入队。未取消的表格照做', async () => {
    await stopSheetWorker();
    const raw = new ServerResponse(new IncomingMessage(new Socket()));
    const signal = downloadSignal({ raw });
    const first = writeXlsx(sheet);
    const waiting = writeWorkbook([{ name: '文件', widths: [8], rows: [{ cells: ['甲'] }] }], [], signal);
    raw.destroy();
    raw.emit('close');
    await expect(waiting).rejects.toMatchObject({ status: 499, code: 'CLIENT_CLOSED' });
    await expect(writeXlsx(sheet, downloadSignal({ raw }))).rejects.toMatchObject({ status: 499, code: 'CLIENT_CLOSED' });
    expect((await first).equals(buildXlsx(sheet))).toBe(true);
    expect((await writeXlsx(sheet)).equals(buildXlsx(sheet))).toBe(true);
  });

  it('排队满了提示稍后再试。停止时的请求不算文件坏了，下一次能重启', async () => {
    await stopSheetWorker();
    const waiting = Array.from({ length: 3 }, () => writeXlsx(sheet));
    const full = expect(previewTrainingFile(Buffer.from('bad'))).rejects.toMatchObject({ status: 503, code: 'SHEET_BUSY' });
    const stopped = Promise.all(waiting.map((p) => expect(p).rejects.toMatchObject({ status: 503, code: 'SHEET_UNAVAILABLE' })));
    await stopSheetWorker();
    await Promise.all([full, stopped]);
    expect((await writeXlsx(sheet)).equals(buildXlsx(sheet))).toBe(true);
  });
});
