// 出单机配置表（店主 2026-12-19，#874；开发时的取舍 docs/PENDING_DECISIONS.md CD1–CD8，说明在 docs/HARDWARE.md 第 4.2 节）：
// 后台「设备 → 导入」下载模板，一行填一台网口小票打印机的 IP、端口、MAC、纸宽，顺手绑好出品档口，预览以后整份写进去。
//   · 模板与认表头用同一份列定义；预览与写入用同一个 planPrinterConfig，写入时在锁里重算、对摘要；
//   · 有编号的按编号改，编号空着的先按 MAC 认已登记的那台，认不出再新登记；没填 IP 的、示例行跳过；
//   · 空着的格子保持原值；重复按导入以后的样子比；有一处不对整份不写。
// 不连数据库，页面、服务端、用例共用。

import { DEVICE_AREA_NAMES, isTotalRow, deviceSheetColumnAt, recognizeDevice } from './device-sheet';
import { registryOf } from './device-registry';
import { DEFAULT_PRINTER_PORT, DEVICE_AREAS, DEVICE_CONNECTION_LABELS, DEVICE_KIND_LABELS, DEVICE_KIND_PREFIX, macOf, type Device, type DeviceOptions } from './devices';
import { importHeadKey } from './space-import';

export const PRINTER_CONFIG_SHEET = '出单机配置表';
export const PRINTER_CONFIG_TEMPLATE_FILE = '出单机配置表.xlsx';
/** 设备名称里带它的行是示例，不导入（忘了删也不会把真设备改成示例的 IP） */
export const PRINTER_CONFIG_SAMPLE = '示例';
/** 一份最多几行（不算表头） */
export const MAX_PRINTER_CONFIG_ROWS = 200;

export type PrinterConfigKey = 'station' | 'code' | 'name' | 'brand' | 'model' | 'area' | 'mac' | 'ip' | 'port' | 'paper' | 'parent' | 'note';
interface PrinterConfigColumn {
  key: PrinterConfigKey;
  header: string;
  /** 表头的别的写法（比的时候去空格、星号与末尾的括号，全角半角一样） */
  aliases: readonly string[];
  required: boolean;
  width: number;
  /** 模板里点到这一列时的提示 */
  tip: string;
}
/** 十二列，按 #874 店主定的顺序；备注列的标题只写「备注」 */
export const PRINTER_CONFIG_COLUMNS: readonly PrinterConfigColumn[] = [
  { key: 'station', header: '档口名称', aliases: ['档口', '出品档口'], required: false, width: 18, tip: '「餐饮 → 餐饮设置 → 出品档口」里的名字，几个档口共用一台用「、」隔开；空着不改' },
  { key: 'code', header: '设备编号(已有可填)', aliases: ['设备编号', '编号'], required: false, width: 20, tip: '设备登记表里已有的填它的编号，按编号更新；空着先按 MAC 认，认不出就新登记' },
  { key: 'name', header: '设备名称', aliases: ['名称'], required: false, width: 26, tip: '最多 40 个字；已登记的空着不改' },
  { key: 'brand', header: '品牌', aliases: ['厂家'], required: false, width: 12, tip: '如 爱普生；已登记的空着不改' },
  { key: 'model', header: '型号', aliases: ['规格型号'], required: false, width: 16, tip: '如 TM-T83III；已登记的空着不改' },
  { key: 'area', header: '区域', aliases: ['所在区域'], required: false, width: 10, tip: '从下拉里选；新登记空着按后厨' },
  { key: 'mac', header: 'MAC地址(必填)', aliases: ['MAC', '物理地址', '网卡MAC'], required: true, width: 22, tip: '打印机自检页上有，写成 AA-BB-CC-DD-EE-01；要带「-」或「:」' },
  { key: 'ip', header: '当前IP(必填)', aliases: ['IP', 'IP地址', '固定IP'], required: true, width: 18, tip: '如 192.168.1.50，每台要固定；空着的行不导入' },
  { key: 'port', header: '端口', aliases: ['端口号'], required: false, width: 8, tip: `空着按 ${DEFAULT_PRINTER_PORT}` },
  { key: 'paper', header: '纸宽(mm)', aliases: ['纸宽', '打印纸宽'], required: false, width: 10, tip: '80 或 58；新登记空着按 80' },
  { key: 'parent', header: '上级档口(选填)', aliases: ['上级档口', '总档口'], required: false, width: 16, tip: '只分一层，空着不改；档口的上下级全公司一套' },
  { key: 'note', header: '备注', aliases: [], required: false, width: 28, tip: '最多 200 个字；已登记的空着不改' },
];

/** 比列名：去空格、星号，全角转半角，再去掉末尾的括号（「当前IP(必填)」「当前IP」是同一列） */
const headKey = (h: string) => importHeadKey(h).replace(/\([^)]*\)$/, '');
const columnAt = (cells: readonly string[], key: PrinterConfigKey): number => {
  const col = PRINTER_CONFIG_COLUMNS.find((c) => c.key === key)!;
  const keys = cells.map(headKey);
  for (const name of [col.header, ...col.aliases]) {
    const i = keys.indexOf(headKey(name));
    if (i >= 0) return i;
  }
  return -1;
};

/** 出单机配置表的表头：有 IP，还有档口、设备编号、设备名称之一。带「台数」的一律算《电子设备统计表》（门店自己加了 IP 列的也算） */
export const isPrinterConfigHeader = (cells: string[]): boolean =>
  columnAt(cells, 'ip') >= 0 && deviceSheetColumnAt(cells, '台数') < 0 && (['station', 'code', 'name'] as const).some((k) => columnAt(cells, k) >= 0);

// ── 算一遍（预览与写入同一份） ──

/** 出品档口（全公司一套）与它在这家店的出单打印机 */
export interface ConfigStation {
  id: number;
  name: string;
  active: boolean;
  parentId: number | null;
  printerDeviceId: number | null;
  printerCode: string | null;
}

/** 要写进库的整份设置。catalogKey 只在新登记时写（改已登记的与后台逐台修改一样，不动对数那一行） */
export interface PrinterConfigNext {
  name: string;
  brand: string;
  model: string;
  area: string;
  host: string;
  port: number;
  options: DeviceOptions;
  note: string;
  catalogKey: string | null;
}

export interface PrinterConfigStationChange {
  id: number;
  name: string;
  /** 出单打印机换成这一台；from 是原来那台的编号，没配的为 null。整个为 null 是不用改 */
  bind: { from: string | null } | null;
  /** 换上级档口；from 是原来的上级，没有的为 null。整个为 null 是不用改 */
  parent: { id: number; name: string; from: string | null } | null;
}

export interface PrinterConfigRow {
  sheet: string;
  row: number;
  action: 'create' | 'update' | 'same' | 'skip';
  skipReason: string | null;
  code: string;
  name: string;
  deviceId: number | null;
  /** 要改的那台现在的版本号：别人改过，摘要就变 */
  version: number | null;
  /** 编号空着、按 MAC 认到的 */
  matchedByMac: boolean;
  /** 设备要写成什么样；设备不用改（只改档口、都不变）的为 null */
  next: PrinterConfigNext | null;
  /** 改了地址、接法或纸宽：这台排着还没打的单会记失败（与后台逐台修改一样） */
  dropsJobs: boolean;
  changes: { label: string; from: string; to: string }[];
  stations: PrinterConfigStationChange[];
  /** 提醒，不拦 */
  notes: string[];
}

export interface PrinterConfigPlan {
  rows: PrinterConfigRow[];
  /** 非空时整份不写 */
  issues: { sheet: string; row: number; message: string }[];
  createCount: number;
  updateCount: number;
  sameCount: number;
  skipCount: number;
  /** 换出单打印机的档口数 */
  bindCount: number;
}
export interface PrinterConfigPreview extends PrinterConfigPlan {
  fileName: string;
  /** 写入时带回来：锁里再算一遍，对不上拒绝（IMPORT_CHANGED） */
  planHash: string;
}
export interface PrinterConfigResult {
  /** 这次导入的审计记录编号：「结果待确认」查回、重提按它认 */
  id: number;
  replayed: boolean;
  /** 新登记、更新的设备编号 */
  created: string[];
  updated: string[];
  /** 换了出单打印机的档口数 */
  bound: number;
}
export interface PrinterConfigFile {
  fileName: string;
  csv?: string;
  xlsxBase64?: string;
}

const CODE_RE = /^[A-Z0-9][A-Z0-9-]{1,31}$/;
/** IPv4：四段 0–255、不带前导 0，第一段 1–223（224 起是组播与保留地址，不会是打印机） */
const ipOf = (text: string): string | null => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const parts = m.slice(1);
  if (parts.some((p) => String(Number(p)) !== p || Number(p) > 255) || Number(parts[0]) < 1 || Number(parts[0]) > 223) return null;
  return parts.join('.');
};
const portOf = (text: string): number | null => {
  const n = /^\d{1,5}(\.0+)?$/.test(text) ? Number(text) : 0;
  return n >= 1 && n <= 65535 ? n : null;
};
const paperOf = (text: string): 58 | 80 | null => {
  const m = /^(58|80)(?:\.0+)?\s*(?:mm|毫米)?$/i.exec(text);
  return m ? (Number(m[1]) as 58 | 80) : null;
};
/** 档口名字的比法：全角半角、大小写、首尾空格不算（库里的唯一约束是 lower(btrim(name))） */
const stationKey = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const clip = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max));

/** 读好、还没定重复与档口的一行 */
interface Draft {
  row: PrinterConfigRow;
  device: Device | null;
  /** 导入以后的样子（没变的也有），比重复用 */
  final: PrinterConfigNext;
  who: string;
  stationText: string;
  parentText: string;
}

/** 按表、这家店的设备与档口算出每一行要怎么改（预览与写入同一份） */
export function planPrinterConfig(input: {
  sheets: { name: string; header: string[]; rows: { row: number; cells: string[] }[] }[];
  devices: Device[];
  stations: ConfigStation[];
  /** 导入的人能不能改出品档口（餐饮设置、管理价目） */
  canBind: boolean;
}): PrinterConfigPlan {
  const { devices, stations } = input;
  const issues: PrinterConfigPlan['issues'] = [];
  const rows: PrinterConfigRow[] = [];
  const drafts: Draft[] = [];
  const alive = devices.filter((d) => !d.options.archived);
  /** 表里写到的设备：比重复时用它导入以后的样子，不用现在的 */
  const mentioned = new Set<number>();
  /** 编号 → 表里第几行：同一台写了两行的，后一行报错 */
  const codeRow = new Map<string, number>();

  const lines = input.sheets
    .filter((s) => isPrinterConfigHeader(s.header))
    .flatMap((s) => {
      const at = Object.fromEntries(PRINTER_CONFIG_COLUMNS.map((c) => [c.key, columnAt(s.header, c.key)])) as Record<PrinterConfigKey, number>;
      return s.rows
        .filter((r) => !isTotalRow(r.cells))
        .map((r) => {
          const raw = (k: PrinterConfigKey) => (at[k] < 0 ? '' : (r.cells[at[k]] ?? '').trim());
          /** 名称、备注照写（只收拾空白）；别的转半角 */
          const text = (k: PrinterConfigKey) => raw(k).replace(/\s+/g, ' ');
          const plain = (k: PrinterConfigKey) => text(k).normalize('NFKC').trim();
          return { sheet: s.name, row: r.row, raw, text, plain, code: plain('code').toUpperCase() };
        });
    })
    .filter((l) => PRINTER_CONFIG_COLUMNS.some((c) => l.raw(c.key) !== ''));

  const isSample = (l: (typeof lines)[number]) => l.text('name').includes(PRINTER_CONFIG_SAMPLE);
  // 编号：已有的（停用、删除的也算，编号不重用）与表里手写的（没填 IP 跳过的也算，示例行不算）都占着；新编的接着往下
  const taken = new Set([...devices.map((d) => d.code), ...lines.filter((l) => !isSample(l)).map((l) => l.code)]);
  const allocate = (area: string) => {
    const prefix = `${DEVICE_KIND_PREFIX.printer}-${DEVICE_AREAS.find((a) => a.name === area)!.code}-`;
    const used = devices.map((d) => (d.code.startsWith(prefix) && /^\d{1,6}$/.test(d.code.slice(prefix.length)) ? Number(d.code.slice(prefix.length)) : 0));
    let n = Math.max(0, ...used) + 1;
    while (taken.has(prefix + String(n).padStart(2, '0'))) n++;
    const code = prefix + String(n).padStart(2, '0');
    taken.add(code);
    return code;
  };

  for (const l of lines) {
    const name = l.text('name');
    const skip = (skipReason: string) =>
      rows.push({
        sheet: l.sheet,
        row: l.row,
        action: 'skip',
        skipReason,
        code: l.code,
        name: name || l.text('station'),
        deviceId: null,
        version: null,
        matchedByMac: false,
        next: null,
        dropsJobs: false,
        changes: [],
        stations: [],
        notes: [],
      });
    if (isSample(l)) {
      skip('示例行，不导入');
      continue;
    }
    const ipText = l.plain('ip').replace(/。/g, '.').replace(/\s/g, '');
    if (!ipText) {
      skip('没填当前 IP');
      continue;
    }

    const who = name || l.code || l.text('station');
    const errors: string[] = [];
    const bad = (message: string) => errors.push(message);

    // ① 逐格
    const host = ipOf(ipText);
    if (!host) bad(/:\d+$/.test(ipText) ? `当前 IP「${ipText}」里带了端口：端口写在「端口」一列` : `当前 IP「${ipText}」不对：要写成 192.168.1.50 这样`);
    const portText = l.plain('port');
    const port = portText ? portOf(portText) : null;
    if (portText && port === null) bad(`端口「${portText}」不对：写 1–65535 的整数，空着按 ${DEFAULT_PRINTER_PORT}`);
    const macText = l.plain('mac');
    const mac = macText ? macOf(macText) : null;
    if (macText && !mac) bad(`MAC「${macText}」不对：要 12 位十六进制，写成 AA-BB-CC-DD-EE-01，纯数字的请带上「-」`);
    const paperText = l.plain('paper');
    const paper = paperText ? paperOf(paperText) : null;
    if (paperText && paper === null) bad(`纸宽「${paperText}」不对：只有 80 和 58`);
    if (l.code && !CODE_RE.test(l.code)) bad(`设备编号「${l.code}」不对：用大写字母、数字与「-」，2–32 位`);
    const areaText = l.plain('area');
    if (areaText && !DEVICE_AREA_NAMES.includes(areaText)) bad(`区域「${areaText}」不对：只能是${DEVICE_AREA_NAMES.join('、')}`);
    const brandText = l.plain('brand');
    const modelText = l.plain('model');
    const noteText = l.text('note');
    for (const [label, value, max] of [
      ['设备名称', name, 40],
      ['品牌', brandText, 40],
      ['型号', modelText, 60],
      ['备注', noteText, 200],
    ] as const)
      if (value.length > max) bad(`${label}最多 ${max} 个字`);

    // ② 是哪台：有编号按编号；空着按 MAC 在没删的小票打印机里认
    let device: Device | null = null;
    let matchedByMac = false;
    if (l.code) {
      device = devices.find((d) => d.code === l.code) ?? null;
      if (device?.options.archived) bad(`${l.code} 已删除，请先在设备登记表底部恢复`);
      else if (device && device.kind !== 'printer') bad(`${l.code} 登记的是${device.options.registry?.only ? '只登记资料的实物' : DEVICE_KIND_LABELS[device.kind]}，这张表只改小票打印机`);
    } else if (mac) {
      const hits = alive.filter((d) => d.kind === 'printer' && d.options.mac === mac);
      if (hits.length > 1) bad(`${hits.map((d) => d.code).join('、')} 登记了同一个 MAC：请在「设备编号」里写明是哪台`);
      device = hits.length === 1 ? hits[0]! : null;
      matchedByMac = device !== null;
    }
    if (device) mentioned.add(device.id);
    if (!device && !macText) bad('新登记的要填 MAC（打印机自检页上有），以后换了 IP 靠它认是哪台');
    const written = device?.code ?? l.code;
    if (written) {
      const first = codeRow.get(written);
      if (first !== undefined) bad(`第 ${first} 行写的也是 ${written}，一台只写一行`);
      else codeRow.set(written, l.row);
    }

    // ③ 品牌、型号照《电子设备统计表》那一套认（M352A 就是 TM-T83III）；已登记的种类早定了，不再拿名称猜
    const hit = recognizeDevice({ name: device ? '' : name, category: '出单机', brand: brandText, model: modelText });
    if ('skip' in hit || hit.kind !== 'printer') {
      bad(`${modelText ? `型号「${modelText}」` : '这一台'}${'skip' in hit ? '认不出' : `是${DEVICE_KIND_LABELS[hit.kind]}`}：这张表只收小票打印机，请到设备页逐台登记`);
    }
    if (errors.length || 'skip' in hit) {
      issues.push(...errors.map((message) => ({ sheet: l.sheet, row: l.row, message: who ? `「${who}」：${message}` : message })));
      continue;
    }

    // ④ 导入以后的整份设置：表里写了的用表里的，空着的用原来的，都没有用默认
    const area = areaText || device?.area || '后厨';
    const registry = device ? registryOf(device) : undefined;
    const firstStation = l
      .text('station')
      .split(/[、，,;；]/)[0]!
      .trim();
    const final: PrinterConfigNext = {
      name: name || device?.name || clip(`${firstStation || area}出单机`, 40),
      brand: clip(brandText ? hit.brand : device?.brand || hit.brand, 40),
      model: clip(modelText ? hit.model : (device?.model ?? ''), 60),
      area,
      host: host!,
      port: port ?? device?.port ?? DEFAULT_PRINTER_PORT,
      options: {
        ...device?.options,
        ...(registry ? { registry } : {}),
        // 已登记的空着就保持原样（按采购清单登记的可能没有这一项，打印时按 80）
        paperWidth: paper ?? (device ? device.options.paperWidth : (hit.options.paperWidth ?? 80)),
        ...(mac ? { mac } : {}),
      },
      note: noteText || device?.note || '',
      catalogKey: device ? device.catalogKey : hit.catalogKey,
    };
    const changes: PrinterConfigRow['changes'] = [];
    if (device) {
      const show = (v: string | number | null | undefined) => (v === null || v === undefined || v === '' ? '没填' : String(v));
      for (const [label, from, to] of [
        ['名称', device.name, final.name],
        ['品牌', device.brand, final.brand],
        ['型号', device.model, final.model],
        ['区域', device.area, final.area],
        ['接法', DEVICE_CONNECTION_LABELS[device.connection], DEVICE_CONNECTION_LABELS.network],
        ['IP', device.host, final.host],
        ['端口', device.port, final.port],
        ['纸宽', device.options.paperWidth, final.options.paperWidth],
        ['MAC', device.options.mac, final.options.mac],
        ['备注', device.note, final.note],
      ] as const)
        if (show(from) !== show(to)) changes.push({ label, from: show(from), to: show(to) });
    }
    const changed = !device || changes.length > 0;
    const row: PrinterConfigRow = {
      sheet: l.sheet,
      row: l.row,
      action: !device ? 'create' : changed ? 'update' : 'same',
      skipReason: null,
      code: written || allocate(area),
      name: final.name,
      deviceId: device?.id ?? null,
      version: device && changed ? device.version : null,
      matchedByMac,
      next: changed ? final : null,
      dropsJobs: !!device && changes.some((c) => ['接法', 'IP', '端口', '纸宽'].includes(c.label)),
      changes,
      stations: [],
      notes: [
        ...(hit.note ? [hit.note] : []),
        ...(device && !device.enabled ? ['这台现在停用着，导入以后仍是停用'] : []),
        // 原来那个端口是打印服务器给它的，打印机自己多半是 9100：照规矩空着不改，但要让导入的人看见
        ...(device?.connection === 'print_server' && port === null && final.port !== DEFAULT_PRINTER_PORT
          ? [`端口空着，沿用原来经打印服务器的 ${final.port}；网口直连一般是 ${DEFAULT_PRINTER_PORT}，要改请写在「端口」一列`]
          : []),
      ],
    };
    rows.push(row);
    drafts.push({ row, device, final, who: who || row.code, stationText: l.raw('station'), parentText: l.raw('parent') });
  }

  const issue = (d: Draft, message: string) => issues.push({ sheet: d.row.sheet, row: d.row.row, message: `「${d.who}」：${message}` });
  checkDuplicates(
    drafts,
    alive.filter((d) => d.enabled && (d.kind === 'printer' || d.kind === 'label_printer') && !mentioned.has(d.id)),
    issue,
  );
  planStations(drafts, stations, input.canBind, issue);

  issues.sort((a, b) => input.sheets.findIndex((s) => s.name === a.sheet) - input.sheets.findIndex((s) => s.name === b.sheet) || a.row - b.row);
  const count = (a: PrinterConfigRow['action']) => rows.filter((r) => r.action === a).length;
  return {
    rows,
    issues,
    createCount: count('create'),
    updateCount: count('update'),
    sameCount: count('same'),
    skipCount: count('skip'),
    bindCount: rows.reduce((n, r) => n + r.stations.filter((s) => s.bind).length, 0),
  };
}

/** 重复：全部行都按导入以后的样子比（两台互换 IP 不误报），再和没在表里、启用着的打印机与标签机比 */
function checkDuplicates(drafts: Draft[], others: Device[], issue: (d: Draft, message: string) => void) {
  const address = (host: string, port: number) => `${host.toLowerCase()}:${port}`;
  /** 占着的地址、MAC、IP → 是谁（「第 2 行」「已登记的 PRN-SY-01 」，后面直接接字） */
  const byAddress = new Map<string, string>();
  const byMac = new Map<string, string>();
  const hosts = new Map<string, { who: string; draft: Draft | null }[]>();
  const at = (host: string, who: string, draft: Draft | null) => hosts.set(host.toLowerCase(), [...(hosts.get(host.toLowerCase()) ?? []), { who, draft }]);
  for (const o of others) {
    const who = `已登记的 ${o.code} `;
    if (o.host) {
      byAddress.set(address(o.host, o.port ?? DEFAULT_PRINTER_PORT), who);
      at(o.host, who, null);
    }
    if (o.options.mac) byMac.set(o.options.mac, who);
  }
  for (const d of drafts) {
    const key = address(d.final.host, d.final.port);
    const same = byAddress.get(key);
    if (same) issue(d, `IP 与端口 ${key} 和${same}一样`);
    else {
      byAddress.set(key, `第 ${d.row.row} 行`);
      at(d.final.host, `第 ${d.row.row} 行`, d);
    }
    const mac = d.final.options.mac;
    if (!mac) continue;
    const twin = byMac.get(mac);
    if (twin) issue(d, `MAC ${mac} 和${twin}一样`);
    else byMac.set(mac, `第 ${d.row.row} 行`);
  }
  // 同一个 IP、端口不同：USB 打印中继、打印服务器就这样登记（docs/HARDWARE.md 第 11.2 节），只提醒
  for (const list of hosts.values()) {
    if (list.length < 2) continue;
    for (const x of list) {
      const rest = list.filter((y) => y !== x).map((y) => y.who);
      x.draft?.row.notes.push(`和${rest.join('、').replace(/ 、/g, '、')}是同一个 IP、端口不同：USB 打印中继、打印服务器才这样登记，请核对`);
    }
  }
}

/** 出品档口与上级档口：照餐饮设置现有的规则先拦（一个档口一台、上级只一层），写入时才不会半路被拒 */
function planStations(drafts: Draft[], stations: ConfigStation[], canBind: boolean, issue: (d: Draft, message: string) => void) {
  const byId = new Map(stations.map((s) => [s.id, s]));
  const find = (text: string): ConfigStation | null => {
    const hits = stations.filter((s) => stationKey(s.name) === stationKey(text));
    return hits.find((s) => s.name.trim() === text.trim()) ?? hits[0] ?? null;
  };
  const usable = (d: Draft, text: string): ConfigStation | null => {
    const s = find(text);
    if (!s) issue(d, `没有叫「${text}」的出品档口：先到「餐饮 → 餐饮设置 → 出品档口」建好再导`);
    else if (!s.active) issue(d, `出品档口「${s.name}」已停用：先到「餐饮 → 餐饮设置 → 出品档口」启用再导`);
    return s?.active ? s : null;
  };

  // 先认出每一行写的是哪几个档口、挂到哪个上级
  const wanted: { draft: Draft; list: ConfigStation[]; parent: ConfigStation | null }[] = [];
  const stationRow = new Map<number, number>();
  for (const d of drafts) {
    if (!d.stationText) {
      if (d.parentText) issue(d, '只写了上级档口、没写档口名称');
      continue;
    }
    // 整格先当一个名字找（名字本身可能带「、」），找不到再拆开
    const names = find(d.stationText)
      ? [d.stationText]
      : d.stationText
          .split(/[、，,;；\n]/)
          .map((x) => x.trim())
          .filter(Boolean);
    const list: ConfigStation[] = [];
    for (const n of names) {
      const s = usable(d, n);
      if (!s || list.includes(s)) continue;
      const first = stationRow.get(s.id);
      if (first !== undefined) {
        issue(d, `档口「${s.name}」在第 ${first} 行已经配了另一台，一个档口只能配一台`);
        continue;
      }
      stationRow.set(s.id, d.row.row);
      list.push(s);
    }
    wanted.push({ draft: d, list, parent: d.parentText ? usable(d, d.parentText) : null });
  }

  /** 表里要新挂上级的档口、要当上级的档口：两行互相挂的也算 */
  const hung = new Set<number>();
  const above = new Set<number>();
  for (const w of wanted)
    for (const s of w.list)
      if (w.parent && s.parentId !== w.parent.id) {
        hung.add(s.id);
        above.add(w.parent.id);
      }

  for (const { draft, list, parent } of wanted) {
    const { row, device } = draft;
    for (const s of list) {
      const bind = device && s.printerDeviceId === device.id ? null : { from: s.printerCode };
      let up: PrinterConfigStationChange['parent'] = null;
      if (parent && s.parentId !== parent.id) {
        if (parent.id === s.id) {
          issue(draft, `档口「${s.name}」的上级档口不能选自己`);
          continue;
        }
        if (parent.parentId !== null || hung.has(parent.id)) {
          issue(draft, `「${parent.name}」自己是分档口，不能再当上级（只分一层）`);
          continue;
        }
        if (stations.some((x) => x.parentId === s.id) || above.has(s.id)) {
          issue(draft, `「${s.name}」下面已经有分档口，不能再挂到别的档口下面（只分一层）`);
          continue;
        }
        up = { id: parent.id, name: parent.name, from: s.parentId === null ? null : (byId.get(s.parentId)?.name ?? '') };
      }
      if (!bind && !up) continue;
      row.stations.push({ id: s.id, name: s.name, bind, parent: up });
      if (bind) row.changes.push({ label: `${s.name}：出单打印机`, from: bind.from ?? '没有', to: row.code });
      if (up) row.changes.push({ label: `${s.name}：上级档口`, from: up.from ?? '没有', to: up.name });
    }
    if (row.stations.some((s) => s.bind) && device && !device.enabled) issue(draft, `${row.code} ${device.options.registry?.pending ? '还没确认到货' : '已停用'}，先在「设备」里启用再绑档口`);
    if (row.stations.length && !canBind) issue(draft, '这一行要改出品档口，你没有「餐饮设置」权限：清空「档口名称」「上级档口」再导，或请有权限的人导');
    if (row.stations.length && row.action === 'same') row.action = 'update';
  }
}
