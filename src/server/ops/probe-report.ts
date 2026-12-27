// 操作与配置探针的汇总（进化线 E18，docs/EVOLUTION.md「探针」一节）：`node dist/server/cli.js probe-report [--hours 24] [--json]`、
// 后台 GET /api/admin/probe-report、服务器每小时推飞书（probe-push.ts）共用这一份。
//   · 只读：整份在一个只读快照里算（readSnapshot，REPEATABLE READ READ ONLY），每句最多 PROBE_STATEMENT_TIMEOUT；
//   · 只出汇总：不出会员姓名、手机号、单人金额。原因、备注是员工手填的，先按会员档案打码（ai/mask.ts 的 memberTextGuard）
//     再按文字打码（手机号、证件号），截短后才出现在汇总里；
//   · 不加迁移：从现有的业务表、audit_logs、op_fences、settings 算；接口与页面报错的计数在内存里（probe-metrics.ts），
//     命令行是另一个进程，看不到那一段（报告里写明），要看去后台或飞书。

import type { AppConfig } from '../config';
import { readSnapshot, type Sql, type Tx } from '../db';
import type { AuditAction } from '../lib/audit';
import { aiMaskText, memberTextGuard } from '../modules/ai';
import { LATENCY_BOUNDS, type OpsMemorySummary } from './probe-metrics';
import { flipFlops, isLayoutSave, isSortSave, otherNote, PRICE_WORD, priceInName, similarNameGroups, topWords, workaroundHits, type ConfigChange } from './probe-words';

export const PROBE_STATEMENT_TIMEOUT = '20s';

/** 配置类的审计动作（改设置、改档案与规则）：「来回修改」只看这些。会员、员工个人、排班、公告这类日常操作不算 */
export const CONFIG_ACTIONS = [
  'settings_updated',
  'inventory_settings_updated',
  'store_saved',
  'entity_saved',
  'staff_stores_saved',
  'plan_saved',
  'item_saved',
  'item_deleted',
  'item_restored',
  'price_list_imported',
  'price_catalog',
  'approval_rule',
  'technician_targets_saved',
  'group_package_saved',
  'dining_kitchen_flags',
  'ticket_type_saved',
  'hand_tag_updated',
  'technician_saved',
  'items_technician_updated',
  'kitchen_station_saved',
  'kitchen_pass_saved',
  'items_station_updated',
  'items_slot_updated',
  'dining_table_saved',
  'dining_zone_saved',
  'item_room_group_saved',
  'item_room_group_deleted',
  'item_room_group_assigned',
  'dining_category_rules_saved',
  'emenu_saved',
  'room_type_saved',
  'room_saved',
  'space_saved',
  'space_zone_saved',
  'location_reader_saved',
  'items_zone_updated',
  'count_card_type_saved',
  'coupon_template_saved',
  'coupon_terms_changed',
  'coupon_rule_saved',
  'member_tag_saved',
  'marketing_cost_param_saved',
  'device_updated',
  'benefit_saved',
  'acceptance_template',
  'cup_label_printer_saved',
  'cost_item_price',
  'contract_template',
  'dish_saved',
  'dish_price_changed',
  'dish_price_mode',
  'dish_limit_set',
  'dish_active_set',
  'dining_room_type_saved',
  'hall_zone_saved',
  'store_price_changed',
  'gf_config',
  'oa_shift_saved',
  'oa_location_saved',
  'oa_group_saved',
  'oa_face_rules_saved',
  'oa_leave_type_saved',
  'oa_approval_template_saved',
  'oa_holidays_saved',
  'oa_directory_settings_saved',
  'oa_payslip_template_saved',
  'staffmp_settings_changed',
] as const satisfies readonly AuditAction[];

/** 查名字、备注里绕路写法与重复项的配置档案表（不在库里的、没有这些列的自动跳过）；会员、员工、客人的表不查 */
export const CONFIG_TABLES: Record<string, string> = {
  service_items: '消费项目',
  ticket_types: '门票',
  room_types: '房型',
  dining_room_types: '包房类型',
  count_card_types: '次卡',
  coupon_templates: '券模板',
  group_packages: '团队套餐',
  recharge_plans: '充值方案',
  member_tags: '会员标签',
  kitchen_items: '菜品',
  kitchen_stations: '出品档口',
  dining_tables: '桌台',
  dining_zones: '餐区',
  hall_zones: '大厅分区',
  cost_items: '成本项',
  materials: '物料',
  benefits: '会员权益',
  oa_leave_types: '假期类型',
  custom_field_defs: '自定义字段',
};
/** 名字本来就写面额的（「充 500 送 50」「满 100 减 20 元」「生日券 10 元」）：不按「名字带单价」报 */
const PRICE_NAME_OK = new Set(['recharge_plans', 'coupon_templates', 'benefits']);
/** 名字是商品品名的（物料、菜品）：品名里的「手工」这类词不按绕路写法报（probe-words.ts 的 PRODUCT_NAME_OK_WORDS） */
const PRODUCT_NAME_TABLES = new Set(['materials', 'kitchen_items']);
const NAME_COLS = ['name', 'title', 'label'];
const NOTE_COLS = ['note', 'notes', 'remark', 'remarks', 'description', 'memo', 'options'];

/** 作废、取消的表按这几组列认（有原因列和时间列的才算）；label 给常见的几张起中文名，其余照表名 */
const VOID_SHAPES = [
  { at: 'voided_at', reason: 'void_reason', by: 'voided_by', kind: '作废' },
  { at: 'cancelled_at', reason: 'cancel_reason', by: 'cancelled_by', kind: '取消' },
] as const;
const TABLE_LABELS: Record<string, string> = { checkouts: '反结账', refunds: '退款单作废' };

export interface FrictionRow {
  what: string;
  reason: string;
  role: string;
  times: number;
}
export interface ProbeReport {
  generatedAt: string;
  hours: number;
  instance: string;
  version: string;
  operations: {
    /** 接口与页面报错（内存计数）；命令行是另一个进程，为 null */
    memory: OpsMemorySummary | null;
    /** 撤销、作废、反结账、退款：按（哪一类、原因、岗位）计次 */
    friction: FrictionRow[];
    /** 选「其他」再手填：次数与常见词（打过码） */
    otherNotes: { times: number; words: { word: string; times: number }[] };
    /** 确认作废（op_fences）按业务类型 */
    fences: { opType: string; times: number }[];
  };
  config: {
    flipFlops: { action: string; target: string; times: number; last: string }[];
    /** 7 天内配置类动作的次数（看配置人员在改哪里） */
    changes: { action: string; times: number }[];
    switchesOff: string[];
    workarounds: { table: string; name: string; words: string[] }[];
    duplicates: { table: string; names: string[] }[];
  };
  /** 算不了、跳过的（写明原因） */
  notes: string[];
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s);

async function columnsOf(tx: Tx): Promise<Map<string, Set<string>>> {
  const rows = await tx<{ table: string; column: string }[]>`
    SELECT table_name AS table, column_name AS column FROM information_schema.columns WHERE table_schema = 'public'`;
  const out = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!out.has(r.table)) out.set(r.table, new Set());
    out.get(r.table)!.add(r.column);
  }
  return out;
}

/** 设置里关着的开关：{ enabled: false }、{ xxxEnabled: false }、erp_modules 里 false 的模块 */
export function switchesOffIn(rows: readonly { key: string; value: unknown; store?: number | null }[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const v = r.value;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const where = r.store ? `（门店 ${r.store}）` : '';
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (x !== false) continue;
      if (k === 'enabled') out.push(`${r.key}${where}`);
      else if (k.endsWith('Enabled') || r.key === 'erp_modules') out.push(`${r.key}.${k}${where}`);
    }
  }
  return out.sort();
}

/** settings_updated 一次改了好几项：拆成每一项一条（按 detail.key，或 after 里和 before 不同的键） */
export function configChangesOf(row: { action: string; targetType: string | null; targetId: string | null; detail: unknown; at: Date }): ConfigChange[] {
  const d = (row.detail ?? {}) as Record<string, unknown>;
  if (row.action === 'settings_updated' || row.action === 'inventory_settings_updated') {
    if (typeof d.key === 'string') return [{ action: row.action, target: `设置 ${d.key}`, at: row.at }];
    const after = d.after && typeof d.after === 'object' ? (d.after as Record<string, unknown>) : null;
    const before = d.before && typeof d.before === 'object' ? (d.before as Record<string, unknown>) : {};
    if (after) {
      const keys = Object.keys(after).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
      if (keys.length) return keys.map((k) => ({ action: row.action, target: `设置 ${k}`, at: row.at }));
    }
  }
  // 编辑过程里的整份保存（电子菜单「保存版面」）不算来回修改
  if (isLayoutSave(d)) return [];
  // 排序类保存（整份顺序存一次）单列成「… 排序」，并标 sort：flipFlops 把连着点的几次并成一次
  if (isSortSave(d)) return [{ action: row.action, target: `${row.targetType ?? row.action} 排序`, at: row.at, sort: true }];
  const target = row.targetType || row.targetId ? `${row.targetType ?? ''}${row.targetId ? ` #${row.targetId}` : ''}` : row.action;
  return [{ action: row.action, target, at: row.at }];
}

async function frictionAndConfig(tx: Tx, hours: number, notes: string[]) {
  const guard = await memberTextGuard(tx);
  // 原因里的数字（可能是金额、房号、单号）一律换成 #：只看原因的种类，不出单人金额
  const scrub = (s: string) => aiMaskText(guard.mask(s.trim())).replace(/\d+(\.\d+)?/g, '#');
  const clean = (s: string | null) => cut(scrub(s ?? ''), 40) || '（没写原因）';
  const cols = await columnsOf(tx);
  const since = tx`now() - make_interval(hours => ${hours})`;

  // ── 业务摩擦 ──
  const raw: { what: string; reason: string | null; role: string | null }[] = [];
  const reversals = await tx<{ reason: string | null; role: string | null }[]>`
    SELECT r.reason, s.role FROM reversals r LEFT JOIN staff s ON s.id = r.operator_id WHERE r.created_at >= ${since}`;
  raw.push(...reversals.map((r) => ({ what: '撤销消费', ...r })));
  const refunds = await tx<{ reason: string | null; role: string | null }[]>`
    SELECT f.reason, s.role FROM refunds f LEFT JOIN staff s ON s.id = f.operator_id WHERE f.created_at >= ${since}`;
  raw.push(...refunds.map((r) => ({ what: '退款', ...r })));
  for (const [table, set] of [...cols.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    for (const shape of VOID_SHAPES) {
      if (!set.has(shape.at) || !set.has(shape.reason)) continue;
      const by = set.has(shape.by) ? `LEFT JOIN staff s ON s.id = t.${ident(shape.by)}` : '';
      const rows = await tx.unsafe<{ reason: string | null; role: string | null }[]>(
        `SELECT t.${ident(shape.reason)} AS reason, ${by ? 's.role' : 'NULL::text'} AS role
         FROM public.${ident(table)} t ${by} WHERE t.${ident(shape.at)} >= now() - make_interval(hours => $1)`,
        [hours],
      );
      raw.push(...rows.map((r) => ({ what: TABLE_LABELS[table] ?? `${table} ${shape.kind}`, ...r })));
    }
  }
  const others: string[] = [];
  let otherTimes = 0;
  const grouped = new Map<string, FrictionRow>();
  for (const r of raw) {
    const note = otherNote(r.reason);
    let reason: string;
    if (note !== null) {
      otherTimes += 1;
      if (note) others.push(scrub(note));
      reason = '其他（手填）';
    } else reason = clean(r.reason);
    const key = `${r.what}\u0000${reason}\u0000${r.role ?? ''}`;
    const cur = grouped.get(key);
    if (cur) cur.times += 1;
    else grouped.set(key, { what: r.what, reason, role: r.role ?? '（自动任务）', times: 1 });
  }
  const friction = [...grouped.values()].sort((a, b) => b.times - a.times || a.what.localeCompare(b.what)).slice(0, 40);
  const fences = await tx<{ opType: string; times: number }[]>`
    SELECT op_type, count(*)::int AS times FROM op_fences WHERE created_at >= ${since} GROUP BY op_type ORDER BY times DESC, op_type`;

  // ── 配置 ──
  const audit = await tx<{ action: string; targetType: string | null; targetId: string | null; detail: unknown; at: Date }[]>`
    SELECT action, target_type, target_id, detail, created_at AS at FROM audit_logs
    WHERE action IN ${tx(CONFIG_ACTIONS as unknown as string[])} AND created_at >= now() - interval '7 days'
    ORDER BY id LIMIT 20000`;
  const changes = audit.flatMap((a) => configChangesOf({ ...a, at: new Date(a.at) }));
  const flips = flipFlops(changes, new Date()).slice(0, 30);
  const byAction = new Map<string, number>();
  for (const a of audit) byAction.set(a.action, (byAction.get(a.action) ?? 0) + 1);
  const settings = await tx<{ key: string; value: unknown; store: number | null }[]>`
    SELECT key, value, NULL::bigint AS store FROM settings
    UNION ALL SELECT key, value, store_id FROM store_settings`;
  const workarounds: ProbeReport['config']['workarounds'] = [];
  const duplicates: ProbeReport['config']['duplicates'] = [];
  for (const [table, label] of Object.entries(CONFIG_TABLES)) {
    const set = cols.get(table);
    if (!set) continue;
    const nameCol = NAME_COLS.find((c) => set.has(c));
    if (!nameCol) continue;
    const noteCols = NOTE_COLS.filter((c) => set.has(c));
    const live = [set.has('active') ? 't.active' : null, set.has('deleted_at') ? 't.deleted_at IS NULL' : null].filter(Boolean).join(' AND ') || 'true';
    const rows = await tx.unsafe<{ name: string | null; notes: string | null }[]>(
      `SELECT t.${ident(nameCol)}::text AS name, ${noteCols.length ? `concat_ws(' ', ${noteCols.map((c) => `t.${ident(c)}::text`).join(', ')})` : 'NULL::text'} AS notes
       FROM public.${ident(table)} t WHERE ${live} LIMIT 5000`,
    );
    for (const r of rows) {
      const words = [
        ...new Set([...workaroundHits(r.name, { productName: PRODUCT_NAME_TABLES.has(table) }), ...workaroundHits(r.notes), ...(!PRICE_NAME_OK.has(table) && priceInName(r.name) ? [PRICE_WORD] : [])]),
      ];
      if (words.length) workarounds.push({ table: label, name: cut(r.name ?? '', 40), words });
    }
    for (const g of similarNameGroups(rows.map((r) => r.name ?? ''))) duplicates.push({ table: label, names: g.slice(0, 6).map((n) => cut(n, 40)) });
  }
  if (!cols.has('kitchen_items')) notes.push('没有 kitchen_items 表：菜品不查');

  return {
    friction,
    otherNotes: { times: otherTimes, words: topWords(others) },
    fences,
    config: {
      flipFlops: flips,
      changes: [...byAction.entries()].map(([action, times]) => ({ action, times })).sort((a, b) => b.times - a.times || a.action.localeCompare(b.action)),
      switchesOff: switchesOffIn(settings),
      workarounds: workarounds.slice(0, 60),
      duplicates: duplicates.slice(0, 40),
    },
  };
}

export async function probeReport(sql: Sql, config: Pick<AppConfig, 'instance' | 'version'>, opts: { hours?: number; memory?: OpsMemorySummary | null } = {}): Promise<ProbeReport> {
  const hours = Math.min(Math.max(Math.trunc(opts.hours ?? 24), 1), 24 * 14);
  const notes: string[] = ['同一操作编号重提：数据库里同一编号只留一行（重提不留痕），只能在内存里按请求数，见「接口」一段', '「反复打开不保存」：服务端看不到页面打开，没算（要页面埋点，留给 E6）'];
  if (!opts.memory) notes.push('接口与页面报错的计数在应用进程的内存里：命令行看不到，去后台 GET /api/admin/probe-report 或飞书表格看');
  const r = await readSnapshot(sql, (tx) => frictionAndConfig(tx, hours, notes), { statementTimeout: PROBE_STATEMENT_TIMEOUT });
  return {
    generatedAt: new Date().toISOString(),
    hours,
    instance: config.instance,
    version: config.version,
    operations: { memory: opts.memory ?? null, friction: r.friction, otherNotes: r.otherNotes, fences: r.fences },
    config: r.config,
    notes,
  };
}

/** 一段纯文字（命令行与飞书「摘要」列用） */
export function formatProbeReport(r: ProbeReport): string {
  const out: string[] = [`探针汇总 · ${r.instance} · ${r.version} · 最近 ${r.hours} 小时 · ${r.generatedAt}`, ''];
  const m = r.operations.memory;
  out.push('■ 接口（内存计数）');
  if (!m) out.push('  （命令行看不到，见下「说明」）');
  else {
    out.push(`  请求 ${m.totals.requests} 次，4xx ${m.totals.errors4xx}，5xx ${m.totals.errors5xx}，同一编号重提 ${m.totals.resubmits}（从 ${m.since ?? '—'} 起）`);
    const last = LATENCY_BOUNDS.at(-1)!;
    for (const x of m.slowest.slice(0, 5)) {
      const range = x.p95Ms > last ? `>${last}` : `≤${x.p95Ms}`;
      out.push(`  慢：${x.route} P95 ${range} 毫秒（${x.count} 次）`);
    }
    for (const x of m.codes4xx.slice(0, 8)) out.push(`  4xx ${x.code} × ${x.count}：${x.routes.join('、')}`);
    for (const x of m.routes5xx.slice(0, 5)) out.push(`  5xx × ${x.count}：${x.route}`);
    for (const x of m.unavailable?.slice(0, 5) ?? []) out.push(`  其中 503 ${x.code} × ${x.count}：${x.route}`);
    for (const x of m.configSaveFailures.slice(0, 8)) out.push(`  配置保存失败 ${x.code} × ${x.count}：${x.route}`);
    for (const x of m.pendingLookups.slice(0, 5)) out.push(`  结果待确认后查回 × ${x.count}：${x.route}`);
    for (const x of m.resubmitRoutes.slice(0, 5)) out.push(`  同一编号重提 × ${x.count}：${x.route}`);
    out.push('', '■ 页面报错');
    if (!m.clientErrors.length) out.push('  无');
    for (const x of m.clientErrors.slice(0, 10)) out.push(`  × ${x.count} ${x.path}：${x.message}`);
  }
  out.push('', '■ 撤销、作废、反结账、退款（按原因与岗位）');
  if (!r.operations.friction.length) out.push('  无');
  for (const x of r.operations.friction.slice(0, 15)) out.push(`  ${x.what} × ${x.times} · ${x.reason} · ${x.role}`);
  out.push(
    `  选「其他」手填 ${r.operations.otherNotes.times} 次${r.operations.otherNotes.words.length ? `，常见词：${r.operations.otherNotes.words.map((w) => `${w.word}(${w.times})`).join('、')}` : ''}`,
  );
  out.push('', '■ 确认作废（按业务类型）');
  if (!r.operations.fences.length) out.push('  无');
  for (const x of r.operations.fences) out.push(`  ${x.opType} × ${x.times}`);
  out.push('', '■ 配置：7 天内来回修改（同一项 3 次以上）');
  if (!r.config.flipFlops.length) out.push('  无');
  for (const x of r.config.flipFlops.slice(0, 10)) out.push(`  ${x.target} × ${x.times}（${x.action}，最近 ${x.last}）`);
  out.push(`  7 天内配置改动：${r.config.changes.map((c) => `${c.action} ${c.times}`).join('、') || '无'}`);
  out.push('', `■ 关着的功能开关（${r.config.switchesOff.length}）`, `  ${r.config.switchesOff.join('、') || '无'}`);
  out.push('', `■ 名字、备注里的绕路写法（${r.config.workarounds.length}）`);
  for (const x of r.config.workarounds.slice(0, 15)) out.push(`  ${x.table}「${x.name}」：${x.words.join('、')}`);
  out.push('', `■ 同名只差后缀（${r.config.duplicates.length} 组）`);
  for (const x of r.config.duplicates.slice(0, 10)) out.push(`  ${x.table}：${x.names.join(' / ')}`);
  out.push('', '■ 说明');
  for (const n of r.notes) out.push(`  · ${n}`);
  return out.join('\n');
}

/** 命令行 probe-report：文字或 --json */
export async function printProbeReport(sql: Sql, config: Pick<AppConfig, 'instance' | 'version'>, hours: number, json: boolean): Promise<void> {
  const report = await probeReport(sql, config, { hours });
  console.log(json ? JSON.stringify(report, null, 2) : formatProbeReport(report));
}
