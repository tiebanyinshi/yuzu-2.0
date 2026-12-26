// 出单机配置表的读表与规划（店主 2026-12-19，#874、#977，@shared/printer-config）：不连数据库。
//   · 表头：十二列都认，标题末尾的括号不算；带「台数」列的算《电子设备统计表》；
//   · 逐格校验：IP、端口、MAC、纸宽、编号、区域；没填 IP 的、示例行跳过；
//   · 已登记的空格子保持原值；按编号认、编号空着按 MAC 认、认不出的新编一个编号；
//   · 重复按导入以后的样子比：两台互换 IP 不误报，同 IP 同端口报错、同 IP 不同端口只提醒，打印服务器不比；
//   · 出品档口与上级档口：建好了、在用的才认，一个档口只配一台，上级只一层，没有餐饮设置权限的不能改。
// 全部是合成数据：IP、MAC、编号都是编的。

import { describe, expect, it } from 'vitest';
import type { Device } from '../src/shared/devices';
import { isDeviceSheetHeader } from '../src/shared/device-sheet';
import { isPrinterConfigHeader, PRINTER_CONFIG_COLUMNS, planPrinterConfig, type ConfigStation, type PrinterConfigKey } from '../src/shared/printer-config';

const HEAD = PRINTER_CONFIG_COLUMNS.map((c) => c.header);
type Line = Partial<Record<PrinterConfigKey, string | number>>;
/** 表头在第 1 行，第一条数据是第 2 行 */
const sheets = (lines: Line[], name = '出单机配置表') => [{ name, header: HEAD, rows: lines.map((l, i) => ({ row: i + 2, cells: PRINTER_CONFIG_COLUMNS.map((c) => String(l[c.key] ?? '')) })) }];
const mac = (n: number) => `AA-BB-CC-DD-EE-${n.toString(16).toUpperCase().padStart(2, '0')}`;

let seq = 100;
const device = (code: string, patch: Partial<Device> = {}): Device => ({
  id: seq++,
  code,
  name: `${code} 出单机`,
  kind: 'printer',
  brand: '爱普生',
  model: 'TM-T83III',
  area: '后厨',
  connection: 'network',
  host: null,
  port: null,
  hostDeviceId: null,
  hostDeviceCode: null,
  bridgeKey: null,
  options: { paperWidth: 80 },
  enabled: true,
  status: 'unknown',
  statusCode: null,
  lastSeenAt: null,
  statusChangedAt: null,
  catalogKey: null,
  note: '',
  version: 1,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...patch,
});
const station = (id: number, name: string, patch: Partial<ConfigStation> = {}): ConfigStation => ({ id, name, active: true, parentId: null, printerDeviceId: null, printerCode: null, ...patch });
const plan = (lines: Line[], devices: Device[] = [], stations: ConfigStation[] = [], canBind = true) => planPrinterConfig({ sheets: sheets(lines), devices, stations, canBind });
const messages = (p: ReturnType<typeof plan>) => p.issues.map((i) => `${i.row}：${i.message}`);
/** 一行新登记的，除了要试的那一格别的都对 */
const one = (patch: Line) => plan([{ name: '后厨 1 号', mac: mac(1), ip: '192.168.1.50', ...patch }]);

describe('出单机配置表的表头', () => {
  const DEVICE_SHEET = ['序号', '设备名称', '设备类别', '品牌', '型号', '台数', '用途', '使用部门', '存放位置', '备注'];
  it('模板的十二列认得出；《电子设备统计表》不认，门店自己加了 IP 列的也不认', () => {
    expect(HEAD).toEqual(['档口名称', '设备编号(已有可填)', '设备名称', '品牌', '型号', '区域', 'MAC地址(必填)', '当前IP(必填)', '端口', '纸宽(mm)', '上级档口(选填)', '备注']);
    expect(isPrinterConfigHeader(HEAD)).toBe(true);
    expect(isPrinterConfigHeader(DEVICE_SHEET)).toBe(false);
    expect(isPrinterConfigHeader([...DEVICE_SHEET, 'IP'])).toBe(false);
    // 模板恰好也满足《电子设备统计表》的表头（设备名称 + 型号）：所以旧入口要先认出来拦住
    expect(isDeviceSheetHeader(HEAD)).toBe(true);
    // 改短了的标题、全角括号照样认；只有 IP 一列的不算
    expect(isPrinterConfigHeader(['出品档口', '编号', 'MAC（必填）', 'IP 地址'])).toBe(true);
    expect(isPrinterConfigHeader(['当前IP', '说明'])).toBe(false);
  });
});

describe('逐格校验', () => {
  it('IP：四段、不带前导 0、第一段 1–223；端口写在 IP 里的指去「端口」一列', () => {
    for (const [text, host] of [
      ['192.168.1.50', '192.168.1.50'],
      ['192。168。1。50', '192.168.1.50'],
      [' １９２.168.1.50 ', '192.168.1.50'],
    ] as const) {
      const p = one({ ip: text });
      expect(messages(p), text).toEqual([]);
      expect(p.rows[0]!.next!.host).toBe(host);
    }
    for (const text of ['192.168.1.300', '192.168.01.5', '0.0.0.0', '224.0.0.1', '192.168.1', 'abc']) {
      const p = one({ ip: text });
      expect(messages(p), text).toEqual([`2：「后厨 1 号」：当前 IP「${text}」不对：要写成 192.168.1.50 这样`]);
      expect(p.createCount).toBe(0);
    }
    expect(messages(one({ ip: '192.168.1.50:9100' }))[0]).toContain('端口写在「端口」一列');
  });

  it('MAC：几种写法都存成一种；位数不对、全 0、带别的字母的不认', () => {
    for (const text of ['AA-BB-CC-DD-EE-01', 'aa:bb:cc:dd:ee:01', 'aabbccddee01', 'AABB.CCDD.EE01']) expect(one({ mac: text }).rows[0]!.next!.options.mac, text).toBe('AA-BB-CC-DD-EE-01');
    for (const text of ['AA-BB-CC-DD-EE-1', '00-00-00-00-00-00', 'AA-BB-CC-DD-EE-0G']) expect(messages(one({ mac: text }))[0], text).toContain('要 12 位十六进制');
    // 新登记的要填 MAC：以后换了 IP 靠它认是哪台
    expect(messages(one({ mac: '' }))[0]).toContain('要填 MAC');
  });

  it('纸宽只有 80 和 58；端口 1–65535；编号、区域、长度', () => {
    for (const [text, width] of [
      ['80', 80],
      ['80mm', 80],
      ['58 毫米', 58],
      ['', 80],
    ] as const)
      expect(one({ paper: text }).rows[0]!.next!.options.paperWidth, text).toBe(width);
    expect(messages(one({ paper: '76' }))[0]).toContain('纸宽「76」不对');
    expect(one({ port: '9101' }).rows[0]!.next!.port).toBe(9101);
    expect(one({ port: '9100.0' }).rows[0]!.next!.port).toBe(9100);
    for (const text of ['0', '65536', '90a']) expect(messages(one({ port: text }))[0], text).toContain(`端口「${text}」不对`);
    expect(one({ code: 'prn-hc-07' }).rows[0]!.code).toBe('PRN-HC-07');
    expect(messages(one({ code: '后厨1' }))[0]).toContain('设备编号「后厨1」不对');
    expect(messages(one({ area: '厨房间' }))[0]).toContain('区域「厨房间」不对');
    expect(messages(one({ note: '长'.repeat(201) }))[0]).toContain('备注最多 200 个字');
    // 一行里几处不对，一次说完
    expect(messages(one({ ip: 'abc', paper: '76', port: '0' }))).toHaveLength(3);
  });

  it('示例行、没填 IP 的跳过并写原因；合计行、整行空着的不读', () => {
    const p = plan([
      { code: 'PRN-HC-01', name: '后厨1号出单机（示例）', mac: mac(1), ip: '192.168.1.50' },
      { name: '还没装的', mac: mac(2) },
      { note: '' },
      { station: '合计' },
      { name: '后厨 2 号', mac: mac(3), ip: '192.168.1.52' },
    ]);
    expect(p.rows.map((r) => [r.row, r.action, r.skipReason])).toEqual([
      [2, 'skip', '示例行，不导入'],
      [3, 'skip', '没填当前 IP'],
      [6, 'create', null],
    ]);
    expect([p.createCount, p.updateCount, p.sameCount, p.skipCount]).toEqual([1, 0, 0, 2]);
  });
});

describe('认是哪台、改成什么样', () => {
  it('已登记的：空着的格子保持原值，登记资料与打印样式还在；一样的算不变', () => {
    const registry = { department: '出品部', userDepartment: '', category: '', purpose: '', location: '热菜台', only: false };
    const old = device('PRN-HC-01', {
      name: '热菜出单机',
      host: '192.168.1.40',
      port: 9101,
      note: '靠墙那台',
      version: 7,
      options: { paperWidth: 58, touchill: true, mac: mac(9), registry },
    });
    const p = plan([{ code: 'prn-hc-01', ip: '192.168.1.41' }], [old]);
    expect(messages(p)).toEqual([]);
    expect(p.rows[0]).toMatchObject({ action: 'update', code: 'PRN-HC-01', name: '热菜出单机', deviceId: old.id, version: 7, dropsJobs: true });
    expect(p.rows[0]!.next).toMatchObject({ name: '热菜出单机', brand: '爱普生', model: 'TM-T83III', area: '后厨', host: '192.168.1.41', port: 9101, note: '靠墙那台' });
    expect(p.rows[0]!.next!.options).toEqual({ paperWidth: 58, touchill: true, mac: mac(9), registry });
    expect(p.rows[0]!.changes).toEqual([{ label: 'IP', from: '192.168.1.40', to: '192.168.1.41' }]);
    const same = plan([{ code: 'PRN-HC-01', ip: '192.168.1.40', port: 9101, paper: 58, mac: mac(9).toLowerCase() }], [old]);
    expect(same.rows[0]).toMatchObject({ action: 'same', next: null, version: null, changes: [] });
    // 只改 MAC、备注：不打断排着的打印任务
    expect(plan([{ code: 'PRN-HC-01', ip: '192.168.1.40', mac: mac(8), note: '换了网卡' }], [old]).rows[0]).toMatchObject({ action: 'update', dropsJobs: false });
  });

  it('原来经打印服务器的照表改成网口直连，端口空着沿用原来的，写明接法变了', () => {
    const old = device('PRN-HC-01', { connection: 'print_server', hostDeviceId: 5, hostDeviceCode: 'PSV-HC-01', host: '192.168.1.9', port: 9102 });
    const p = plan([{ code: 'PRN-HC-01', mac: mac(1), ip: '192.168.1.51' }], [old]);
    expect(p.rows[0]!.changes).toEqual([
      { label: '接法', from: '经打印服务器', to: '网口直连' },
      { label: 'IP', from: '192.168.1.9', to: '192.168.1.51' },
      { label: 'MAC', from: '没填', to: mac(1) },
    ]);
    expect(p.rows[0]!.next!.port).toBe(9102);
    // 9102 是打印服务器给它的端口，沿用下来多半连不上：提醒一句
    expect(p.rows[0]!.notes.join()).toContain('沿用原来经打印服务器的 9102');
    expect(plan([{ code: 'PRN-HC-01', mac: mac(1), ip: '192.168.1.51', port: 9100 }], [old]).rows[0]!.notes).toEqual([]);
  });

  it('按采购清单登记的没有纸宽这一项：空着不替它补，免得白白打断排着的单', () => {
    const old = device('PRN-HC-01', { host: '192.168.1.51', port: 9100, options: {} });
    const p = plan([{ code: 'PRN-HC-01', mac: mac(1), ip: '192.168.1.51' }], [old]);
    expect(p.rows[0]).toMatchObject({ dropsJobs: false, changes: [{ label: 'MAC', from: '没填', to: mac(1) }] });
    expect(p.rows[0]!.next!.options.paperWidth).toBeUndefined();
  });

  it('旧版按统计表登记的设备改了名称、备注，从名称与备注认出来的归属不丢', () => {
    const old = device('PRN-HC-01', { name: '出品部 · 小票机 1', note: '按表格导入：统计表.xlsx · 出品部 第 3 行（序号 1）；位置 热菜台' });
    const p = plan([{ code: 'PRN-HC-01', name: '热菜出单机', mac: mac(1), ip: '192.168.1.51', note: '新的备注' }], [old]);
    expect(p.rows[0]!.next!.options.registry).toMatchObject({ department: '出品部', location: '热菜台' });
  });

  it('编号空着：按 MAC 认到已登记的；认不到的新编号，避开已有的和表里别行手写的', () => {
    const known = device('PRN-HC-02', { host: '192.168.1.60', port: 9100, options: { paperWidth: 80, mac: mac(1) } });
    const p = plan(
      [
        { mac: mac(1), ip: '192.168.1.61' },
        { mac: mac(2), ip: '192.168.1.62' },
        { code: 'PRN-HC-03', mac: mac(3), ip: '192.168.1.63' },
        // 没填 IP 跳过的一行，手写的编号也占着
        { code: 'PRN-HC-05', name: '还没装' },
        { mac: mac(4), ip: '192.168.1.64' },
        { mac: mac(5), ip: '192.168.1.65', area: '水吧' },
      ],
      [known, device('PRN-HC-01', { enabled: false, options: { archived: 'enabled' } })],
    );
    expect(messages(p)).toEqual([]);
    expect(p.rows.map((r) => [r.action, r.code, r.matchedByMac])).toEqual([
      ['update', 'PRN-HC-02', true],
      ['create', 'PRN-HC-04', false],
      ['create', 'PRN-HC-03', false],
      ['skip', 'PRN-HC-05', false],
      ['create', 'PRN-HC-06', false],
      ['create', 'PRN-SB-01', false],
    ]);
    expect(p.rows[1]!.next).toMatchObject({ name: '后厨出单机', area: '后厨', port: 9100, options: { paperWidth: 80, mac: mac(2) }, note: '' });
    expect(p.rows[5]!.next).toMatchObject({ name: '水吧出单机', area: '水吧' });
    // 模板里的示例行忘了删：不占编号
    const left = plan([
      { code: 'PRN-HC-01', name: '后厨1号出单机（示例）', mac: mac(1), ip: '192.168.1.50' },
      { mac: mac(2), ip: '192.168.1.62' },
    ]);
    expect(left.rows[1]!.code).toBe('PRN-HC-01');
    // 两台登记了同一个 MAC：不猜，写明让填编号
    const twins = [device('PRN-SY-01', { options: { mac: mac(1) } }), device('PRN-SY-02', { options: { mac: mac(1) } })];
    expect(messages(plan([{ mac: mac(1), ip: '192.168.1.61' }], twins))[0]).toContain('PRN-SY-01、PRN-SY-02');
  });

  it('已删除的、登记的不是小票打印机的、同一台写了两行的报错', () => {
    const list = [
      device('PRN-HC-01', { enabled: false, options: { archived: 'enabled' } }),
      device('LBL-SB-01', { kind: 'label_printer', options: { labelLanguage: 'tspl' } }),
      device('PRN-HC-02', { options: { paperWidth: 80, mac: mac(2) } }),
    ];
    const p = plan(
      [
        { code: 'PRN-HC-01', mac: mac(1), ip: '192.168.1.51' },
        { code: 'LBL-SB-01', mac: mac(3), ip: '192.168.1.52' },
        { code: 'PRN-HC-02', ip: '192.168.1.53' },
        { mac: mac(2), ip: '192.168.1.54' },
        { code: 'PRN-HC-09', mac: mac(5), ip: '192.168.1.55' },
        { code: 'PRN-HC-09', mac: mac(6), ip: '192.168.1.56' },
      ],
      list,
    );
    expect(messages(p)).toEqual([
      '2：「PRN-HC-01」：PRN-HC-01 已删除，请先在设备登记表底部恢复',
      '3：「LBL-SB-01」：LBL-SB-01 登记的是标签打印机，这张表只改小票打印机',
      '5：第 4 行写的也是 PRN-HC-02，一台只写一行',
      '7：「PRN-HC-09」：第 6 行写的也是 PRN-HC-09，一台只写一行',
    ]);
  });

  it('型号照《电子设备统计表》那一套认：M352A 是 TM-T83III，标签机不收', () => {
    const p = one({ model: 'M352A' });
    expect(p.rows[0]!.next).toMatchObject({ brand: '爱普生', model: 'TM-T83III', catalogKey: 'tmt83' });
    expect(p.rows[0]!.notes.join()).toContain('M352A');
    expect(messages(one({ model: 'GE231' }))[0]).toContain('标签打印机');
    expect(messages(one({ name: '水吧标签机', model: 'X-9' }))[0]).toContain('标签打印机');
    // 认不出的型号照写；已登记的品牌空着不改
    expect(one({ brand: '某牌', model: 'X-9' }).rows[0]!.next).toMatchObject({ brand: '某牌', model: 'X-9', catalogKey: null });
    const old = device('PRN-HC-01', { name: '标签机旁边那台', brand: 'EPSON', model: 'TM-T83III', host: '192.168.1.50', port: 9100 });
    expect(plan([{ code: 'PRN-HC-01', ip: '192.168.1.50', model: 'TM-T83III' }], [old]).rows[0]!.action).toBe('same');
  });
});

describe('重复：按导入以后的样子比', () => {
  const a = device('PRN-HC-01', { host: '192.168.1.51', port: 9100, options: { paperWidth: 80, mac: mac(1) } });
  const b = device('PRN-HC-02', { host: '192.168.1.52', port: 9100, options: { paperWidth: 80, mac: mac(2) } });

  it('两台互换 IP、互换 MAC 不报错', () => {
    const p = plan(
      [
        { code: 'PRN-HC-01', mac: mac(2), ip: '192.168.1.52' },
        { code: 'PRN-HC-02', mac: mac(1), ip: '192.168.1.51' },
      ],
      [a, b],
    );
    expect(messages(p)).toEqual([]);
    expect(p.updateCount).toBe(2);
  });

  it('表内同 IP 同端口报错；同 IP 不同端口只提醒', () => {
    const p = plan([
      { name: '一号', mac: mac(1), ip: '192.168.1.51' },
      { name: '二号', mac: mac(2), ip: '192.168.1.51', port: 9100 },
    ]);
    expect(messages(p)).toEqual(['3：「二号」：IP 与端口 192.168.1.51:9100 和第 2 行一样']);
    const relay = plan([
      { name: '一号', mac: mac(1), ip: '192.168.1.51', port: 9101 },
      { name: '二号', mac: mac(2), ip: '192.168.1.51', port: 9102 },
    ]);
    expect(messages(relay)).toEqual([]);
    expect(relay.rows.map((r) => r.notes.length)).toEqual([1, 1]);
    expect(relay.rows[1]!.notes[0]).toContain('同一个 IP');
  });

  it('和没在表里、启用着的打印机与标签机比；停用的、打印服务器不比', () => {
    const line = { name: '新的', mac: mac(7), ip: '192.168.1.90' };
    const at = (patch: Partial<Device>) => messages(plan([line], [device('OLD-1', { host: '192.168.1.90', port: 9100, ...patch })]));
    expect(at({})).toEqual(['2：「新的」：IP 与端口 192.168.1.90:9100 和已登记的 OLD-1 一样']);
    expect(at({ kind: 'label_printer' })).toHaveLength(1);
    expect(at({ enabled: false })).toEqual([]);
    expect(at({ kind: 'print_server' })).toEqual([]);
    expect(at({ host: '192.168.1.91', options: { mac: mac(7) }, kind: 'label_printer' })).toEqual([`2：「新的」：MAC ${mac(7)} 和已登记的 OLD-1 一样`]);
    expect(
      messages(
        plan([
          { name: '一号', mac: mac(1), ip: '192.168.1.51' },
          { name: '二号', mac: mac(1), ip: '192.168.1.52' },
        ]),
      ),
    ).toEqual([`3：「二号」：MAC ${mac(1)} 和第 2 行一样`]);
  });
});

describe('出品档口与上级档口', () => {
  const p1 = device('PRN-HC-01', { host: '192.168.1.51', port: 9100, options: { paperWidth: 80, mac: mac(1) } });
  const p2 = device('PRN-HC-02', { host: '192.168.1.52', port: 9100, options: { paperWidth: 80, mac: mac(2) } });
  const total = station(1, '后厨总');
  const hot = station(2, '热菜', { printerDeviceId: p2.id, printerCode: 'PRN-HC-02' });
  const cold = station(3, '凉菜');
  const LIST = [total, hot, cold];
  const row = (patch: Line, stations = LIST, canBind = true) => plan([{ code: 'PRN-HC-01', ip: '192.168.1.51', ...patch }], [p1, p2], stations, canBind);

  it('几个档口用「、」隔开；换掉原来那台写「原来 → 现在」；没写到的不动', () => {
    const p = row({ station: '热菜、 凉菜', parent: '后厨总' });
    expect(messages(p)).toEqual([]);
    expect(p.rows[0]).toMatchObject({ action: 'update', next: null, version: null, dropsJobs: false });
    expect(p.rows[0]!.stations).toEqual([
      { id: 2, name: '热菜', bind: { from: 'PRN-HC-02' }, parent: { id: 1, name: '后厨总', from: null } },
      { id: 3, name: '凉菜', bind: { from: null }, parent: { id: 1, name: '后厨总', from: null } },
    ]);
    expect(p.rows[0]!.changes).toEqual([
      { label: '热菜：出单打印机', from: 'PRN-HC-02', to: 'PRN-HC-01' },
      { label: '热菜：上级档口', from: '没有', to: '后厨总' },
      { label: '凉菜：出单打印机', from: '没有', to: 'PRN-HC-01' },
      { label: '凉菜：上级档口', from: '没有', to: '后厨总' },
    ]);
    expect(p.bindCount).toBe(2);
  });

  it('整格名字本身带「、」的按整个名字认；大小写、全角半角一样', () => {
    const both = station(9, 'BBQ、烧烤');
    expect(row({ station: 'ｂｂｑ、烧烤' }, [...LIST, both]).rows[0]!.stations.map((s) => s.id)).toEqual([9]);
  });

  it('找不到、停用、只写上级、一个档口写了两行、绑到停用的打印机都报错', () => {
    expect(messages(row({ station: '铁板' }))[0]).toContain('没有叫「铁板」的出品档口：先到「餐饮 → 餐饮设置 → 出品档口」建好再导');
    expect(messages(row({ station: '凉菜' }, [station(3, '凉菜', { active: false })]))[0]).toContain('「凉菜」已停用');
    expect(messages(row({ station: '凉菜', parent: '没这个' }))[0]).toContain('没有叫「没这个」的出品档口');
    expect(messages(row({ parent: '后厨总' }))[0]).toContain('只写了上级档口');
    const twice = plan(
      [
        { code: 'PRN-HC-01', ip: '192.168.1.51', station: '凉菜' },
        { code: 'PRN-HC-02', ip: '192.168.1.52', station: '热菜、凉菜' },
      ],
      [p1, p2],
      LIST,
    );
    expect(messages(twice)).toEqual(['3：「PRN-HC-02」：档口「凉菜」在第 2 行已经配了另一台，一个档口只能配一台']);
    const off = device('PRN-HC-08', { enabled: false, host: '192.168.1.58', port: 9100, options: { mac: mac(8) } });
    expect(messages(plan([{ code: 'PRN-HC-08', ip: '192.168.1.58', station: '凉菜' }], [off], LIST))[0]).toContain('PRN-HC-08 已停用，先在「设备」里启用再绑档口');
  });

  it('上级只分一层：自己、已经是分档口的、下面有分档口的、表里互相挂的都先拦下', () => {
    const child = station(4, '小炒', { parentId: 1 });
    const list = [...LIST, child, station(5, '面点')];
    expect(messages(row({ station: '凉菜', parent: '凉菜' }, list))[0]).toContain('不能选自己');
    expect(messages(row({ station: '凉菜', parent: '小炒' }, list))[0]).toContain('「小炒」自己是分档口，不能再当上级');
    expect(messages(row({ station: '后厨总', parent: '凉菜' }, list))[0]).toContain('「后厨总」下面已经有分档口，不能再挂');
    const chain = plan(
      [
        { code: 'PRN-HC-01', ip: '192.168.1.51', station: '凉菜', parent: '面点' },
        { code: 'PRN-HC-02', ip: '192.168.1.52', station: '面点', parent: '后厨总' },
      ],
      [p1, p2],
      list,
    );
    expect(messages(chain)).toEqual(['2：「PRN-HC-01」：「面点」自己是分档口，不能再当上级（只分一层）', '3：「PRN-HC-02」：「面点」下面已经有分档口，不能再挂到别的档口下面（只分一层）']);
    // 和现在一样的不算改动，不拦
    expect(row({ station: '小炒', parent: '后厨总' }, list).rows[0]!.stations).toEqual([{ id: 4, name: '小炒', bind: { from: null }, parent: null }]);
  });

  it('没有餐饮设置权限：要改档口的报错，和现在一样的不报', () => {
    expect(messages(row({ station: '凉菜' }, LIST, false))[0]).toContain('没有「餐饮设置」权限');
    const bound = [total, station(2, '热菜', { printerDeviceId: p1.id, printerCode: 'PRN-HC-01', parentId: 1 }), cold];
    const p = row({ station: '热菜', parent: '后厨总' }, bound, false);
    expect(messages(p)).toEqual([]);
    expect(p.rows[0]!.action).toBe('same');
  });

  it('新登记的没写名称：用第一个档口起名，编号写进改动里', () => {
    const p = plan([{ mac: mac(5), ip: '192.168.1.55', station: '凉菜、热菜' }], [p1, p2], LIST);
    expect(p.rows[0]).toMatchObject({ action: 'create', code: 'PRN-HC-03', name: '凉菜出单机' });
    expect(p.rows[0]!.changes.map((c) => c.to)).toEqual(['PRN-HC-03', 'PRN-HC-03']);
  });
});
