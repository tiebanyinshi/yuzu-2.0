// CRM 默认按全表台数逐台登记，旧客户端仍可只登记需要连接的设备。
// 两种范围沿用同一套编号、预览和提交。区域决定编号，归属与使用部门独立保存。
import { registryOf } from './device-registry';
import {
  DEVICE_AREAS,
  DEVICE_KIND_PREFIX,
  DEVICE_MODEL_PRESETS,
  DEVICE_QUOTE,
  type DeviceConnection,
  type DeviceKind,
  type DeviceModelPreset,
  type DeviceOptions,
  type DeviceRegistry,
} from './devices';
import { importHeadKey } from './space-import';

export const DEVICE_SHEET_COLUMNS = ['设备名称', '设备类别', '品牌', '型号', '台数', '用途', '使用部门', '存放位置', '备注'] as const;
export type DeviceSheetColumn = (typeof DEVICE_SHEET_COLUMNS)[number];
/** 表头的几种写法（比对时去空格、星号，全角半角一样，见 importHeadKey） */
export const DEVICE_SHEET_ALIASES: Record<DeviceSheetColumn, readonly string[]> = {
  设备名称: ['设备名称', '名称', '设备', '品名'],
  设备类别: ['设备类别', '类别', '设备类型', '类型'],
  品牌: ['品牌', '厂家', '品牌厂家'],
  型号: ['型号', '规格型号', '型号规格', '规格'],
  台数: ['台数', '数量', '数目'],
  用途: ['用途'],
  使用部门: ['使用部门', '部门', '所属部门'],
  存放位置: ['存放位置', '位置', '放置位置', '安装位置'],
  备注: ['备注', '说明'],
};

/** 一份表最多读几行（所有工作表加起来，不算表头） */
export const MAX_DEVICE_SHEET_ROWS = 500;
/** 一次最多登记几台 */
export const MAX_DEVICE_SHEET_CREATE = 300;
/** 一行最多写几台 */
export const MAX_DEVICE_SHEET_QUANTITY = 200;
/** 表里没写部门、也没有部门名的工作表时用这个名字 */
export const NO_DEPARTMENT = '未填部门';

export const deviceSheetColumnAt = (header: string[], c: DeviceSheetColumn): number => {
  const keys = header.map(importHeadKey);
  for (const a of DEVICE_SHEET_ALIASES[c]) {
    const at = keys.indexOf(importHeadKey(a));
    if (at >= 0) return at;
  }
  return -1;
};

/** 表头行：有「设备名称」，还有「台数」或「型号」（标题行「电子设备统计表」不算） */
export const isDeviceSheetHeader = (cells: string[]): boolean => deviceSheetColumnAt(cells, '设备名称') >= 0 && (deviceSheetColumnAt(cells, '台数') >= 0 || deviceSheetColumnAt(cells, '型号') >= 0);

/** 合计行（任一格写着合计、总计、小计）：不是设备 */
export const isTotalRow = (cells: string[]): boolean => cells.some((c) => /^(合\s*计|总\s*计|小\s*计)[:：]?$/.test(c.trim()));

/** 台数：空着按 1 台；「6」「6台」「6.0」都认；认不出或超过上限为 null */
export function sheetQuantity(text: string): number | null {
  const t = text.normalize('NFKC').trim();
  if (t === '') return 1;
  const m = /^(\d{1,4})(?:\.0+)?\s*(台|个|部|只|套|块)?$/.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  return n <= MAX_DEVICE_SHEET_QUANTITY ? n : null;
}

/** 备注（或名称）写着还没到的 */
export const notArrivedWord = (text: string): string | null => /未到货|未到|未定|待采购|未采购|未安装/.exec(text)?.[0] ?? null;

/** 部门 → 默认区域（按名字猜，导入的人在预览里可以改；店主 2026-12-18 照默认定（#711），见 docs/PENDING_DECISIONS.md「硬件连接」） */
const DEPARTMENT_AREA_HINTS: readonly [RegExp, string][] = [
  [/接待/, '接待'],
  [/前厅|前台|收银/, '收银'],
  [/男宾|女宾|助浴|浴区|洗浴/, '助浴'],
  [/康美|按摩|足浴|足疗|SPA|养生|理疗/i, '按摩'],
  [/水吧|吧台|饮品/, '水吧'],
  [/娱乐|电竞|轰趴/, '娱乐'],
  [/餐饮|餐厅|中餐|自助餐/, '餐厅'],
  [/休息|休闲/, '休息'],
  [/候钟|钟房|技师/, '候钟房'],
  [/出品|后厨|厨房/, '后厨'],
];
export const DEVICE_AREA_NAMES: readonly string[] = DEVICE_AREAS.map((a) => a.name);
export function defaultAreaFor(department: string): string | null {
  for (const [re, area] of DEPARTMENT_AREA_HINTS) if (re.test(department)) return area;
  return null;
}

// ── 认设备 ──

/** 比对用：NFKC（全角转半角、罗马数字Ⅲ转 III）、转大写、去掉空格与标点 */
const norm = (s: string) =>
  s
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[\s\-_·•.,，、:：/\\()（）【】[\]「」"'“”]/g, '');
/** 型号比对（已登记的设备与表里的同一型号算不算一样） */
export const modelKey = (model: string) => norm(model);

export interface RecognizedDevice {
  kind: DeviceKind;
  brand: string;
  model: string;
  connection: DeviceConnection;
  options: DeviceOptions;
  /** 采购清单的哪一行（设备页的「采购 · 已登记 · 在线」对数按它算） */
  catalogKey: string | null;
  /** 登记时写进备注的一句（型号是认出来的、设置是默认的） */
  note: string;
}

const preset = (key: string): DeviceModelPreset => DEVICE_MODEL_PRESETS.find((p) => p.key === key)!;
const quote = (key: string) => DEVICE_QUOTE.find((l) => l.key === key)!;
const fromPreset = (key: string, catalogKey: string | null, note = ''): RecognizedDevice => {
  const p = preset(key);
  return { kind: p.kind, brand: p.brand, model: p.model, connection: p.connection, options: { ...p.options }, catalogKey, note };
};
/** 读卡器、扫码默认「模拟键盘」：终端上的设备服务（APK）还没做，模拟键盘模式插上就能用（docs/HARDWARE.md 第 3 节；待确认） */
const fromQuote = (key: string, connection?: DeviceConnection): RecognizedDevice => {
  const l = quote(key);
  return { kind: l.kind, brand: l.brand, model: l.model, connection: connection ?? l.connection, options: { ...l.options }, catalogKey: l.key, note: '' };
};
const sunmiTerminal = (model: string, catalogKey: string | null): RecognizedDevice => ({
  kind: 'terminal',
  brand: '商米',
  model,
  connection: 'none',
  options: {},
  catalogKey,
  note: '',
});

export interface DeviceSheetLine {
  name: string;
  category: string;
  brand: string;
  model: string;
}

/**
 * 认这一行是什么设备：先按型号（RC300、小闪2、TM-T83III / M352A、TM-L100 / M378A、GE231、芯烨、商米终端……），
 * 认不出型号的按名称（小票机、标签机、读卡器、扫码、终端）；都不是的返回跳过的原因。
 */
export function recognizeDevice(line: DeviceSheetLine): RecognizedDevice | { skip: string } {
  const model = norm(line.model);
  const name = norm(line.name);
  const category = norm(line.category);
  const brand = norm(line.brand);
  const text = [model, name, brand].join('|');
  const asWritten = line.model.normalize('NFKC').replace(/\s+/g, ' ').trim();

  if (/RC300/.test(text)) return fromQuote('rc300', 'keyboard');
  if (/小闪2|小闪二|FLASH2/.test(text)) return fromQuote('flash2', 'keyboard');
  // 爱普生 TM-T83III 的机身型号是 M352A（docs/HARDWARE.md 第 11 节）；表里也有写成「TM-T83lll」的
  if (/TMT83|M352A/.test(text)) return fromPreset('epson-tm-t83iii', 'tmt83', /M352A/.test(text) && !/TMT83/.test(text) ? '表里型号写 M352A（即 TM-T83III）' : '');
  // M378A：按 TM-L100 认（采购清单水吧 3 台标签机就是它；店主 2026-12-18 定照此登记，#711）
  if (/TML100|M378A/.test(text)) return fromPreset('tm-l100', 'tml100', /M378A/.test(text) && !/TML100/.test(text) ? '表里型号写 M378A，按 TM-L100 登记' : '');
  if (/GE231/.test(text)) return fromPreset('deli-ge231', null);
  if (/XPC260M/.test(text)) return fromPreset('xp-c260m', 'xpc260m');
  if (/XP246B/.test(text)) return fromPreset('xp-246b', 'xp246b');
  if (/G4/.test(model) && /华科|打印服务器/.test(text)) return fromQuote('g4');
  if (/打印服务器/.test(name + category)) return { kind: 'print_server', brand: line.brand.trim(), model: asWritten, connection: 'network', options: {}, catalogKey: null, note: '' };

  // 商米终端：品牌写了商米，或名称里有「终端」
  if (/商米|SUNMI/.test(text) || /终端/.test(name)) {
    if (/FT2/.test(text)) return fromQuote('ft2');
    if (/CPAD/.test(text)) return fromQuote('cpad');
    if (/D3PRO|F3510/.test(text)) return /双屏/.test(text) ? sunmiTerminal('D3 Pro 双屏', null) : fromQuote('d3pro');
    if (/D3/.test(text)) return sunmiTerminal('D3', null);
    if (/V3/.test(text)) return fromQuote('v3');
    if (/M3/.test(text)) return fromQuote('m3');
    if (/L3/.test(text)) return sunmiTerminal('L3 NFC 版', null);
  }

  // 认不出型号：按名称与类别
  const what = name + '|' + category;
  const generic = (kind: DeviceKind, connection: DeviceConnection, options: DeviceOptions, note: string): RecognizedDevice => ({
    kind,
    brand: line.brand.normalize('NFKC').trim(),
    model: asWritten,
    connection,
    options,
    catalogKey: null,
    note,
  });
  if (/标签机|标签打印/.test(what))
    return generic('label_printer', 'network', { labelLanguage: 'tspl', labelWidthMm: 40, labelHeightMm: 30 }, '型号认不出：指令语言与标签尺寸按默认（TSPL 40×30），请核对');
  if (/小票机|小票打印|出单机|票据打印|厨打|厨房打印/.test(what)) return generic('printer', 'network', { paperWidth: 80 }, '');
  if (/读卡|刷卡|感应器|IC卡/.test(what)) return generic('card_reader', 'keyboard', {}, '');
  if (/扫码|扫描枪|条码枪/.test(what)) return generic('scanner', 'keyboard', {}, '');
  if (/终端|收银机|收款机|点单机|点餐机|POS/.test(what)) return generic('terminal', 'none', {}, '');
  return { skip: '系统不连这类设备，不登记（电视、电脑、投影、手机等在 ERP「资产与易耗」登记）' };
}

// ── 算一遍（预览与导入同一套） ──

export interface DeviceSheetInputSheet {
  /** 工作表名（CSV 为空） */
  name: string;
  header: string[];
  rows: { row: number; cells: string[] }[];
}

export interface ExistingDevice {
  name?: string;
  note?: string;
  options?: DeviceOptions;
  version?: number;
  code: string;
  kind: DeviceKind;
  model: string;
  area: string;
  enabled: boolean;
}

export interface DeviceSheetNewDevice {
  code: string;
  name: string;
  kind: DeviceKind;
  brand: string;
  model: string;
  area: string;
  connection: DeviceConnection;
  options: DeviceOptions;
  catalogKey: string | null;
  note: string;
}

export interface DeviceSheetRow {
  sheet: string;
  row: number;
  department: string;
  userDepartment?: string;
  category?: string;
  pending?: string;
  only?: boolean;
  coveredCodes?: string[];
  /** 补登新设备时，同时补全旧版缺失的原表资料，不改已有配置。 */
  backfill?: { code: string; version: number; registry: DeviceRegistry }[];
  /** 表里写的设备名称 */
  name: string;
  quantity: number;
  /** register：按台数登记，已登记的不重复。skip：跳过。 */
  action: 'register' | 'skip';
  skipReason: string | null;
  kind: DeviceKind | null;
  brand: string;
  model: string;
  area: string | null;
  /** 本行已登记的台数。全表按来源核对，旧模式按区域、种类和型号核对。 */
  registered: number;
  create: DeviceSheetNewDevice[];
}

export interface DeviceSheetDepartment {
  name: string;
  /** 登记到哪个区域（null：认不出，要导入的人选） */
  area: string | null;
  /** 区域是按部门名猜的（导入的人没选过） */
  guessed: boolean;
  /** 所选范围内有几台（含已登记的） */
  units: number;
}

export interface DeviceSheetIssue {
  sheet: string;
  row: number;
  message: string;
}

export interface DeviceSheetPlan {
  departments: DeviceSheetDepartment[];
  rows: DeviceSheetRow[];
  issues: DeviceSheetIssue[];
  /** 读到的工作表：没认出表头的不读（说明页之类） */
  sheets: { name: string; rows: number; read: boolean }[];
  createCount: number;
  registeredCount: number;
  /** 跳过的行写了几台 */
  skippedUnits: number;
}

export interface DeviceSheetPreview extends DeviceSheetPlan {
  fileName: string;
  /** 导入时带回来：锁里再算一遍，对不上拒绝（IMPORT_CHANGED） */
  planHash: string;
}

export interface DeviceSheetResult {
  replayed: boolean;
  /** 带操作编号的那一台（这次的第一台）：「结果待确认」重提成功后按它认已登记 */
  id: number;
  /** 这次登记的设备编号 */
  created: string[];
  /** 审计记录的编号 */
  importId: number;
}

/** 文件 + 每个部门选的区域（页面提交的样子） */
export interface DeviceSheetFile {
  allDevices?: boolean;
  fileName: string;
  csv?: string;
  xlsxBase64?: string;
  areas?: Record<string, string>;
}

const GENERIC_SHEET = /^(sheet|工作表|表)\s*\d*$/i;
const clip = (s: string, max: number) => (s.length <= max ? s : s.slice(0, max));

/** 按表、已有设备与选的区域算出要登记的设备（预览与导入同一套） */
export function planDeviceSheet(input: { fileName: string; sheets: DeviceSheetInputSheet[]; existing: ExistingDevice[]; areas: Record<string, string>; allDevices?: boolean }): DeviceSheetPlan {
  const read = input.sheets.filter((s) => isDeviceSheetHeader(s.header));
  const oneSheet = read.length === 1;
  const issues: DeviceSheetIssue[] = [];
  const rows: DeviceSheetRow[] = [];
  /** 要登记的行及来源。全表模式把归属与来源单独存放。 */
  const detail = new Map<DeviceSheetRow, { hit: RecognizedDevice; source: string; registry?: DeviceRegistry }>();
  const departments: DeviceSheetDepartment[] = [];
  const deptOf = (name: string) => {
    let d = departments.find((x) => x.name === name);
    if (!d) {
      const chosen = input.areas[name];
      const picked = !!chosen && DEVICE_AREA_NAMES.includes(chosen);
      d = { name, area: picked ? chosen : defaultAreaFor(name), guessed: !picked, units: 0 };
      departments.push(d);
    }
    return d;
  };

  for (const s of read) {
    const at = Object.fromEntries(DEVICE_SHEET_COLUMNS.map((c) => [c, deviceSheetColumnAt(s.header, c)])) as Record<DeviceSheetColumn, number>;
    const seqAt = s.header.findIndex((h) => ['序号', '编号', 'NO', 'NO.'].includes(importHeadKey(h)));
    for (const r of s.rows) {
      const tidy = (i: number) => (i < 0 ? '' : (r.cells[i] ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim());
      const cell = (c: DeviceSheetColumn) => tidy(at[c]);
      if (isTotalRow(r.cells)) continue;
      const brand = cell('品牌');
      const model = cell('型号');
      const name = cell('设备名称') || model;
      if (!name) {
        if (input.allDevices && cell('台数') && sheetQuantity(cell('台数')) !== 0) issues.push({ sheet: s.name, row: r.row, message: '填了台数，请补上设备名称或型号' });
        continue;
      }
      // 一个部门一张表时按工作表名分部门；只有一张表（或 CSV）时按「使用部门」列
      const sheetDept = s.name.trim() && !GENERIC_SHEET.test(s.name.trim()) ? s.name.trim() : '';
      const userDepartment = cell('使用部门');
      const owner = (oneSheet ? userDepartment || sheetDept : sheetDept || userDepartment) || NO_DEPARTMENT;
      const department = input.allDevices ? owner : clip(owner, 20);
      const base = { sheet: s.name, row: r.row, department, name, brand, model, registered: 0, create: [] as DeviceSheetNewDevice[] };
      const quantity = sheetQuantity(cell('台数'));
      const note = cell('备注');
      const skip = (reason: string) => rows.push({ ...base, quantity: quantity ?? 0, action: 'skip', skipReason: reason, kind: null, area: null });
      const category = cell('设备类别');
      const recognized = recognizeDevice({ name, category, brand, model });
      const only = 'skip' in recognized;
      if (only && !input.allDevices) {
        skip(recognized.skip);
        continue;
      }
      // 现有协议用 none 表示独立终端。仅登记的实物另有标志，不参与终端、桥和心跳。
      const hit: RecognizedDevice = only ? { kind: 'terminal', connection: 'none', options: {}, brand, model, catalogKey: null, note: '' } : recognized;
      if (quantity === null) {
        issues.push({ sheet: s.name, row: r.row, message: `「${name}」的台数「${cell('台数')}」不对：写 0–${MAX_DEVICE_SHEET_QUANTITY} 的整数，空着按 1 台` });
        continue;
      }
      if (quantity === 0) {
        skip('台数是 0');
        continue;
      }
      const notYet = notArrivedWord(note);
      if (notYet && !input.allDevices) {
        skip(`备注写着「${notYet}」：到货后再导入（再导一次只补没登记的）`);
        continue;
      }
      const purpose = cell('用途');
      const location = cell('存放位置');
      const seq = tidy(seqAt);
      if (input.allDevices) {
        const tooLong = Object.entries({
          设备名称: name,
          归属部门: department,
          使用部门: userDepartment,
          设备类别: category,
          品牌: brand,
          型号: model,
          用途: purpose,
          存放位置: location,
          备注: note,
          序号: seq,
        }).find(([key, value]) => value.length > (['用途', '存放位置', '备注'].includes(key) ? 200 : key === '型号' ? 60 : 40));
        if (tooLong) {
          issues.push({ sheet: s.name, row: r.row, message: `「${name.slice(0, 40)}」的${tooLong[0]}过长，请缩短后再导入` });
          continue;
        }
      }
      const dept = deptOf(department);
      dept.units += quantity;
      const row: DeviceSheetRow = { ...base, quantity, action: 'register', skipReason: null, kind: hit.kind, brand: hit.brand, model: hit.model, area: dept.area };
      rows.push(row);
      if (input.allDevices) {
        const key = JSON.stringify([department, userDepartment || department, name, category, brand, model, purpose, location]);
        const registry: DeviceRegistry = {
          department,
          userDepartment,
          category,
          location,
          purpose,
          only,
          ...(notYet ? { pending: notYet } : {}),
          source: { sheet: s.name, row: r.row, sequence: seq, department, unit: 0, quantity, key, brand, model },
        };
        Object.assign(row, { userDepartment, category, only, pending: notYet ?? undefined });
        detail.set(row, { hit, source: note, registry });
        continue;
      }
      const source = [
        `按表格导入：${clip(input.fileName, 40)}${s.name ? ` · ${s.name}` : ''} 第 ${r.row} 行${seq ? `（序号 ${seq}）` : ''}`,
        hit.note,
        cell('用途') && `用途 ${cell('用途')}`,
        cell('存放位置') && `位置 ${cell('存放位置')}`,
        note && `备注 ${note}`,
      ]
        .filter(Boolean)
        .join('；');
      detail.set(row, { hit, source });
    }
  }

  // 部门没有区域：要选了才能导
  for (const d of departments) {
    if (d.area === null) issues.push({ sheet: '', row: 0, message: `部门「${d.name}」认不出登记到哪个区域：请在上面给它选一个区域` });
  }

  // 已经登记了几台：同一区域、同一种类、同一型号的启用设备，按表里的先后算到每一行
  const groupKey = (area: string, kind: DeviceKind, model: string) => `${area}|${kind}|${modelKey(model)}`;
  // 全表只抵扣有来源的记录。调拨、改名和软删除都不改变来源，避免重导覆盖或复活。
  // 旧版没有来源键，按原工作表、行、部门和接入型号核对，不拿另一部门的同型号抵扣。
  const legacyKey = (sheet: string, row: number, department: string, kind: DeviceKind, model: string) => JSON.stringify([sheet, row, department, kind, modelKey(model)]);
  const bySource = new Map<string, string[]>();
  const legacy = new Map<string, ExistingDevice>();
  const have = new Map<string, number>();
  for (const e of input.existing) {
    const entry = registryOf(e);
    if (input.allDevices && entry?.source) {
      const src = entry.source;
      if (!src.key && !e.options?.registry && !e.options?.archived) legacy.set(e.code, e);
      const key = src.key || legacyKey(src.sheet, src.row, src.department, e.kind, src.model);
      const codes = bySource.get(key) ?? [];
      codes.push(e.code);
      bySource.set(key, codes);
    }
    if (!e.enabled || entry?.only || e.options?.archived) continue;
    const k = groupKey(e.area, e.kind, e.model);
    have.set(k, (have.get(k) ?? 0) + 1);
  }
  // 编号：类型前缀 + 区域 + 序号，接着已有的最大序号往下编（停用的也算，编号不重用）
  const taken = new Set(input.existing.map((e) => e.code));
  const nextNo = new Map<string, number>();
  const allocate = (prefix: string) => {
    if (!nextNo.has(prefix)) {
      const re = new RegExp(`^${prefix}-(\\d+)$`);
      let max = 0;
      for (const e of input.existing) {
        const m = re.exec(e.code);
        if (m && Number.isSafeInteger(Number(m[1]) + MAX_DEVICE_SHEET_ROWS * MAX_DEVICE_SHEET_QUANTITY)) max = Math.max(max, Number(m[1]));
      }
      nextNo.set(prefix, max + 1);
    }
    let n = nextNo.get(prefix)!;
    while (taken.has(`${prefix}-${String(n).padStart(2, '0')}`)) n++;
    nextNo.set(prefix, n + 1);
    const code = `${prefix}-${String(n).padStart(2, '0')}`;
    taken.add(code);
    return { code, n };
  };
  if (issues.length === 0) {
    for (const [r, { hit, source, registry }] of detail) {
      const area = r.area!;
      const k = groupKey(area, hit.kind, hit.model);
      if (registry?.source) {
        const codes = bySource.get(registry.source.key)?.splice(0, r.quantity) ?? [];
        const older = bySource.get(legacyKey(r.sheet, r.row, r.department, hit.kind, hit.model));
        if (!registry.only && older) {
          for (const code of older.splice(0, r.quantity - codes.length)) {
            codes.push(code);
            const old = legacy.get(code);
            // 必须仍是原导入器生成的名称与来源，且未被手工维护过登记资料。
            if (!old?.version || registry.pending || old.name?.replace(/ \d+$/, '') !== `${r.department} · ${r.name}`) continue;
            (r.backfill ??= []).push({ code, version: old.version, registry: { ...registry, source: { ...registry.source, unit: codes.length } } });
          }
        }
        r.coveredCodes = codes;
        r.registered = codes.length;
      } else {
        r.registered = Math.min(have.get(k) ?? 0, r.quantity);
        have.set(k, (have.get(k) ?? 0) - r.registered);
      }
      const covered = r.registered;
      const prefix = `${registry?.only ? 'EQ' : DEVICE_KIND_PREFIX[hit.kind]}-${DEVICE_AREAS.find((a) => a.name === area)!.code}`;
      for (let i = covered; i < r.quantity; i++) {
        const { code, n } = allocate(prefix);
        const head = `${r.department} · `;
        const tail = ` ${n}`;
        r.create.push({
          code,
          name: registry ? r.name : head + clip(r.name, Math.max(1, 40 - head.length - tail.length)) + tail,
          kind: hit.kind,
          brand: clip(hit.brand, 40),
          model: clip(hit.model, 60),
          area,
          connection: hit.connection,
          options: registry?.source ? { ...hit.options, registry: { ...registry, source: { ...registry.source, unit: i + 1 } } } : hit.options,
          catalogKey: hit.catalogKey,
          note: clip(source, 200),
        });
      }
    }
  }

  const createCount = rows.reduce((n, r) => n + r.create.length, 0);
  // 操作编号挂在本次新增的第一台上。没有新增时预览和提交都不改旧记录。
  if (!createCount) for (const r of rows) delete r.backfill;
  if (createCount > MAX_DEVICE_SHEET_CREATE) {
    issues.push({ sheet: '', row: 0, message: `一次最多登记 ${MAX_DEVICE_SHEET_CREATE} 台，这份要登记 ${createCount} 台：请分成几份导入` });
  }
  return {
    departments,
    rows,
    issues,
    sheets: input.sheets.map((s) => ({ name: s.name, rows: s.rows.length, read: isDeviceSheetHeader(s.header) })),
    createCount,
    registeredCount: rows.reduce((n, r) => n + r.registered, 0),
    skippedUnits: rows.reduce((n, r) => n + (r.action === 'skip' ? r.quantity : 0), 0),
  };
}
