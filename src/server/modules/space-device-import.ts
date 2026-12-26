// 空间台账导入《台位与价格》→ 休闲娱乐的台位与收费（2g，店主 2026-12-15 FJ25、FJ49，table-price-sheet.ts；原来《娱乐设备》那一套，TZ11–TZ13）：
//   · 一个台位号一台：台位类型是台位的业态——还不是台位的导入时设成台位（改的是开单即占用的规则，要「系统设置」权限，没有的那几行写明、不写）；
//     消费分区是楼层或已有的区域，区域照认出来的或导入的人选的（space-import-zones.ts）；新台位显示名「类型 编码」，已有的名称不改；
//   · 只新建与更新（楼层、区域、启用），不删；台位号在台账里已经是别的业态（房间、别的台位）的那一行报错；
//   · 收费在同一个事务、规则设置的锁之内写进开单即占用的规则；带操作编号（业务类型沿用 space_import），记一条导入记录（方式记「覆盖」，
//     文件名前面加「台位与价格：」）；这次新设成台位、表里没写收费的，提交以后对一遍价目表「娱乐价格」同名那一行（leisure.ts 的 syncLeisureTables）。
// 《娱乐设备》第 4 批起不收（店主 2026-12-15 FJ25）：预览、新的导入写明改导《台位与价格》；结果待确认的旧请求原样重提，先按操作编号查回
// （做成了的回原来的结果），没做成的才拒绝。
// 加锁（docs/LOCKING.md 第 5 节）：操作编号 → 规则设置的锁（与休闲娱乐「按价目表一键建」、开单即占用规则的保存同一把）→
// 台账咨询锁 → 房型咨询锁（新设成台位的业态核对不在房型里）→ 要改的空间 id 升序 FOR UPDATE → 建区域、插入新台位。

import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can } from '@shared/permissions';
import { floorNumberOf, hasLetterO, type DeviceImportResult, type DevicePreview, type DevicePreviewRow, type DeviceRow, type SpaceImportIssue } from '@shared/space-import';
import { parseTablePriceSheet, type TableFeePreview } from '@shared/table-price-sheet';
import type { Db } from '../db';
import { guardAny } from '../auth/guard';
import type { Actor, Deps } from '../lib/context';
import { AppError, unprocessable } from '../lib/errors';
import { assertNotFenced } from '../lib/fences';
import { hashRequest } from '../lib/idempotency';
import { auditOp } from '../lib/op-audit';
import { lockSettings } from '../lib/rule-settings';
import type { Sheet } from '../lib/sheet-read';
import { upsertSetting } from '../lib/store-settings';
import { currentStoreId } from '../lib/store-context';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';
import { erpOpAbandoned } from './erp-ops';
import { syncLeisureTables } from './leisure';
import { readSpaceSheet } from './space-import';
import { assertImportStore, priorSpaceImport, refuseImportIssues } from './space-import-op';
import { planTableFees, type TableFeeChange, type TableFeePlan } from './table-price-sheet';
import {
  ZoneChoiceInput,
  createChosenZones,
  loadFloorsZones,
  newZoneKey,
  nextZoneOf,
  resolveArea,
  zoneGroupsOf,
  zoneTargetsOf,
  type FloorRow,
  type ZoneChoices,
  type ZoneTarget,
} from './space-import-zones';
import { lockLedger } from './spaces';
import { assertNewTableTypes, assertTableTypeKind } from './table-types';
import { loadUsageRules } from './usages';

/** 开单即占用的业态最多几个（与后台规则的保存一样） */
const MAX_USAGE_TYPES = 20;

const ApplyInput = z
  .object({
    fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
    csv: z.string().max(2_000_000, '文件太大，请分批导入').optional(),
    xlsxBase64: z.string().max(2_800_000, '文件太大，请分批导入').optional(),
    /** 跳过有问题的行、先写其余的 */
    skipInvalid: z.boolean().default(false),
    zones: z.array(ZoneChoiceInput).max(300).optional(),
    clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
    storeId: z.number().int().positive().optional(),
  })
  .refine((f) => !!f.csv !== !!f.xlsxBase64, { message: '请选择一个 Excel 或 CSV 文件', path: ['xlsxBase64'] });

interface Existing {
  id: number;
  code: string;
  businessType: string;
  floorId: number;
  zoneId: number | null;
  displayName: string;
  nameEn: string;
  note: string;
  active: boolean;
  roomCategoryId: number | null;
}

type Line = DeviceRow & { floor: FloorRow; zoneId: number | null };

interface DevicePlan extends DevicePreview {
  lines: Line[];
  had: Map<string, Existing>;
  targetOf: (l: Line) => ZoneTarget;
  /** 导入时要设成台位的业态 */
  newTypes: string[];
  /** 有问题、没算进来的行（跳过有问题的行时只跳这几行；没有行号的整份问题记在第 1 行之前的 0） */
  dropped: Set<number>;
  /** 《台位与价格》照表改的收费 */
  fees: TableFeeChange[];
  /** 《台位与价格》表里写了收费的台位类型（这几种导入以后不再跟价目表对一遍） */
  feeTypes: Set<string>;
}

type ParsedDevices = { rows: DeviceRow[]; issues: SpaceImportIssue[] };

/** 按这家店此刻的台账算一遍（预览与导入共用；导入时在锁里算）。choices 为 undefined 是预览 */
async function planDevices(db: Db, parsed: ParsedDevices, sha256: string, fileName: string, actor: Actor, choices: ZoneChoices | undefined): Promise<DevicePlan> {
  const issues = [...parsed.issues];
  const dropped = new Set(parsed.issues.filter((i) => parsed.rows.length > 0 || i.row > 1).map((i) => i.row));
  const drop = (row: number, message: string) => {
    issues.push({ row, message });
    dropped.add(row);
  };
  const { floors, zones } = await loadFloorsZones(db);
  const rules = await loadUsageRules(db);
  const tableTypes = new Set(rules.leisureTypes ?? []);
  const codes = parsed.rows.map((r) => r.code);
  const had = new Map(
    (codes.length
      ? await db<Existing[]>`
          SELECT id, code, business_type, floor_id, zone_id, display_name, name_en, note, active, room_category_id
          FROM spaces WHERE store_id = ${currentStoreId()} AND (code IN ${db(codes)} OR bed_no IN ${db(codes)})`
      : []
    ).map((x) => [x.code, { ...x, id: Number(x.id), floorId: Number(x.floorId), zoneId: x.zoneId === null ? null : Number(x.zoneId) }]),
  );
  // 新设成台位的业态：种类不对的（客房、技师服务、休息大厅）、超过 20 个的、没有「系统设置」权限的，那几行不写
  const typeProblem = new Map<string, string | null>();
  let room = MAX_USAGE_TYPES - rules.businessTypes.length;
  for (const t of new Set(parsed.rows.map((r) => r.type))) {
    if (tableTypes.has(t)) continue;
    let problem: string | null = null;
    try {
      assertTableTypeKind(t);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      problem = e.message;
    }
    if (!problem && !can(actor, 'settings.manage')) problem = `「${t}」还不是台位：设成台位改的是开单即占用的规则，要「系统设置」权限，请店长来导`;
    if (!problem && !rules.businessTypes.includes(t) && room-- <= 0) problem = `开单即占用的业态已经 ${MAX_USAGE_TYPES} 个，「${t}」加不进去：先到后台去掉不用的`;
    typeProblem.set(t, problem);
  }
  const lines: Line[] = [];
  for (const r of parsed.rows) {
    const at = resolveArea(r.area, floors, zones);
    if ('error' in at) {
      drop(r.row, at.error);
      continue;
    }
    const tp = typeProblem.get(r.type);
    if (tp) {
      drop(r.row, tp);
      continue;
    }
    const x = had.get(r.code);
    if (x && x.businessType !== r.type) {
      drop(r.row, `台位号 ${r.code} 在台账里已是「${x.businessType}」的${x.roomCategoryId !== null ? '房间' : ''}，不能改成「${r.type}」的台位：换一个台位号，或先在空间台账里改它`);
      continue;
    }
    if (x && x.roomCategoryId !== null) {
      drop(r.row, `台位号 ${r.code} 在台账里是房型里的房间，台位不归房型：先在房间详情里改成「按业态归」`);
      continue;
    }
    lines.push({ ...r, floor: at.floor, zoneId: at.zone?.id ?? null });
  }

  // 消费分区写楼层的：按「台位类型@楼层」认区域（这种台位在那一层已有的多数在哪个区）
  const lineTypes = [...new Set(lines.map((l) => l.type))];
  const zoneOfType = lineTypes.length
    ? await db<{ businessType: string; floorId: number; zoneId: number }[]>`
        SELECT business_type, floor_id, zone_id FROM spaces WHERE store_id = ${currentStoreId()} AND active AND zone_id IS NOT NULL AND business_type IN ${db(lineTypes)}`
    : [];
  const groupsIn = new Map<string, { type: string; floor: FloorRow; codes: string[] }>();
  for (const l of lines.filter((x) => x.zoneId === null)) {
    const k = `${l.type}@${l.floor.code}`;
    if (!groupsIn.has(k)) groupsIn.set(k, { type: l.type, floor: l.floor, codes: [] });
    groupsIn.get(k)!.codes.push(l.code);
  }
  const zoneGroups = zoneGroupsOf(
    [...groupsIn.values()].map((g) => ({
      ...g,
      existingZones: zoneOfType.filter((x) => x.businessType === g.type && Number(x.floorId) === g.floor.id).map((x) => Number(x.zoneId)),
    })),
    zones,
  );
  const targets = zoneTargetsOf(zoneGroups, choices, zones, (code) => floors.find((f) => f.code === code)!.id);
  const targetOf = (l: Line): ZoneTarget => (l.zoneId !== null ? { kind: 'zone', zoneId: l.zoneId } : targets.get(`${l.type}@${l.floor.code}`)!);

  const rows: DevicePreviewRow[] = lines.map((l) => {
    const x = had.get(l.code);
    const name = l.name ?? x?.displayName ?? `${l.type} ${l.code}`;
    if (!x) return { row: l.row, code: l.code, type: l.type, floor: l.floor.code, name, state: 'new', changes: [] };
    const changes: string[] = [];
    if (!x.active) changes.push('启用');
    if (x.floorId !== l.floor.id) changes.push('楼层');
    const next = nextZoneOf(targetOf(l), x, l.floor.id);
    if (next === 'new' || next !== x.zoneId) changes.push('区域');
    if (l.name !== null && l.name !== x.displayName) changes.push('名称');
    if (l.nameEn !== null && l.nameEn !== x.nameEn) changes.push('英文名');
    if (l.note !== null && l.note !== x.note) changes.push('描述');
    return { row: l.row, code: l.code, type: l.type, floor: l.floor.code, name, state: changes.length ? 'updated' : 'same', changes };
  });

  const typeNames = lineTypes;
  const notices: string[] = [];
  const withO = lines.filter((l) => hasLetterO(l.code)).map((l) => l.code);
  if (withO.length) notices.push(`台位号里有字母 O：${withO.join('、')}——是不是想写数字 0？照表里的原样建，要改先改表`);
  return {
    fileName,
    fileSha256: sha256,
    rows,
    types: typeNames.map((t) => ({ name: t, count: lines.filter((l) => l.type === t).length, isTable: tableTypes.has(t) })),
    zones: zoneGroups,
    issues,
    notices,
    summary: {
      total: rows.length,
      created: rows.filter((r) => r.state === 'new').length,
      updated: rows.filter((r) => r.state === 'updated').length,
      unchanged: rows.filter((r) => r.state === 'same').length,
    },
    lines,
    had,
    targetOf,
    newTypes: typeNames.filter((t) => !tableTypes.has(t)),
    dropped,
    fees: [],
    feeTypes: new Set(),
  };
}

/**
 * 《台位与价格》：一个台位号展开成一台，建台位照上面；收费照表算（在锁里调用时在规则设置的锁之内）。
 * 表里一行是一个整体，有问题的那一行整行不写（台位、收费都不写），区域分组、要选的区域里也没有它：
 *   先核对收费、去掉收费有问题的行；再不带区域选择算一遍台位，一行里有一个台位号写不了（已是别的业态、房型里的房间……）的，
 *   这一行的台位号全部去掉、问题照记；剩下的照选的区域算（导入时）
 */
async function planTablePrices(db: Db, sheet: Sheet, fileName: string, actor: Actor, choices: ZoneChoices | undefined): Promise<DevicePlan> {
  const parsed = parseTablePriceSheet(sheet.header, sheet.rows);
  const f = await planTableFees(db, parsed.fees, await loadUsageRules(db), actor);
  const issues: SpaceImportIssue[] = [...parsed.issues, ...f.issues];
  const bad = new Set(f.issues.map((i) => i.row));
  const devicesOf = (): DeviceRow[] =>
    parsed.lines
      .filter((l) => !bad.has(l.row))
      .flatMap((l) => l.codes.map((code) => ({ row: l.row, code, type: l.type, area: l.area, floorNo: floorNumberOf(l.area), name: null, nameEn: null, note: null })));
  // 每一轮至少去掉一行，行数有限
  for (;;) {
    const probe = await planDevices(db, { rows: devicesOf(), issues }, sheet.sha256, fileName, actor, undefined);
    const partial = new Set(probe.lines.filter((l) => probe.dropped.has(l.row)).map((l) => l.row));
    if (partial.size === 0) {
      if (choices === undefined) return finishTablePlan(probe, f, parsed.fees);
      break;
    }
    issues.push(...probe.issues.filter((i) => partial.has(i.row) && !issues.includes(i)));
    for (const r of partial) bad.add(r);
  }
  return finishTablePlan(await planDevices(db, { rows: devicesOf(), issues }, sheet.sha256, fileName, actor, choices), f, parsed.fees);
}

/** 《台位与价格》的计划补上收费：台位那边有问题的行，它写的收费也不改 */
function finishTablePlan(p: DevicePlan, f: TableFeePlan, fees: readonly { type: string }[]): DevicePlan {
  p.issues.sort((a, b) => a.row - b.row);
  p.fees = f.changes.filter((x) => !p.dropped.has(x.row));
  p.notices.push(...f.notices);
  p.feeTypes = new Set(fees.map((x) => x.type));
  return p;
}

/** 预览（只读）：《台位与价格》——每台的新建、更新，另列每种台位的收费改成什么 */
export async function previewTablePrices(db: Db, sheet: Sheet, fileName: string, actor: Actor): Promise<{ devices: DevicePreview; fees: TableFeePreview[] }> {
  const { lines: _l, had: _h, targetOf: _t, newTypes: _n, dropped: _d, fees, feeTypes: _ft, ...preview } = await planTablePrices(db, sheet, fileName, actor, undefined);
  return { devices: preview, fees: fees.map(({ next: _x, ...f }) => f) };
}

export async function applyDeviceImport(deps: Deps, raw: unknown, actor: Actor, ip?: string): Promise<DeviceImportResult> {
  const f = parse(ApplyInput, raw);
  assertImportStore(f.storeId);
  const requestHash = hashRequest({ ...f, clientKey: undefined });
  // 不再收的《娱乐设备》（FJ25）：先按操作编号查回（结果待确认的旧请求原样重提回原来的结果），查不到再拒绝
  let sheet: Sheet | null = null;
  let retired: AppError | null = null;
  try {
    const read = readSpaceSheet(f);
    if (read.kind !== 'tablePrices') throw unprocessable('IMPORT_KIND', '这不是《台位与价格》：请重新选择文件、预览以后再导入');
    sheet = read.sheet;
  } catch (e) {
    if (!(e instanceof AppError) || e.code !== 'IMPORT_KIND_RETIRED') throw e;
    retired = e;
  }
  const label = '台位与价格';
  const r = await withTx(deps.sql, async (tx) => {
    const prior = await priorSpaceImport(tx, f.clientKey, [requestHash]);
    if (prior !== null) return { importId: prior, replayed: true, created: [], updated: [], newTypes: [], types: [], fees: [] as string[] };
    if (retired || !sheet) throw retired ?? unprocessable('IMPORT_KIND', '这不是《台位与价格》：请重新选择文件、预览以后再导入');
    await assertNotFenced(tx, f.clientKey, 'space_import', erpOpAbandoned);
    // 规则设置的锁在台账锁之前（与「按价目表一键建」同一个顺序）
    await lockSettings(tx);
    await lockLedger(tx);
    const p = await planTablePrices(tx, sheet, f.fileName, actor, f.zones);
    const blocking = f.skipInvalid ? p.issues.filter((i) => !p.dropped.has(i.row)) : p.issues;
    refuseImportIssues(blocking);
    if (p.lines.length === 0) throw unprocessable('IMPORT_NOTHING_NEW', '没有要写的：每一行都有问题');
    // 新设成台位的业态：核对不在房型里（拿房型锁），写进开单即占用的规则；《台位与价格》改的收费一起写（同一次、同一条操作记录）
    const newTypes = p.newTypes.filter((t) => p.lines.some((l) => l.type === t));
    const feeChanges = p.fees.filter((x) => x.changed && p.lines.some((l) => l.type === x.type));
    if (newTypes.length || feeChanges.length) {
      if (newTypes.length) await assertNewTableTypes(tx, newTypes);
      const before = await loadUsageRules(tx);
      const pricing = { ...before.pricing };
      for (const x of feeChanges) {
        if (x.next) pricing[x.type] = x.next;
        else delete pricing[x.type];
      }
      const after = {
        ...before,
        businessTypes: [...before.businessTypes, ...newTypes.filter((t) => !before.businessTypes.includes(t))],
        pricing,
        leisureTypes: [...(before.leisureTypes ?? []), ...newTypes.filter((t) => !(before.leisureTypes ?? []).includes(t))],
      };
      await upsertSetting(tx, 'usage_rules', after, actor.id);
      await auditOp(
        tx,
        { actor, ip },
        {
          action: 'settings_updated',
          targetType: 'settings',
          detail: { key: 'usage_rules', before, after, source: 'table_price_sheet' },
        },
      );
    }
    // 要改的已有空间按 id 升序锁住，锁住以后照锁住时的样子写
    const changed = p.rows.filter((x) => x.state === 'updated');
    const ids = changed.map((x) => p.had.get(x.code)!.id).sort((a, b) => a - b);
    if (ids.length) await tx`SELECT id FROM spaces WHERE id IN ${tx(ids)} ORDER BY id FOR UPDATE`;
    const fresh = await createChosenZones(
      tx,
      p.lines.flatMap((l) => {
        const t = p.targetOf(l);
        return t.kind === 'new' ? [{ floorId: l.floor.id, name: t.name }] : [];
      }),
      actor,
      ip,
    );
    const zoneOf = (l: Line, cur: { floorId: number; zoneId: number | null } | null) => {
      const t = p.targetOf(l);
      const z0 = nextZoneOf(t, cur, l.floor.id);
      return z0 === 'new' ? fresh.get(newZoneKey(l.floor.id, (t as { name: string }).name))! : z0;
    };
    const created: string[] = [];
    const updated: string[] = [];
    for (const row of p.rows) {
      const l = p.lines.find((x) => x.code === row.code)!;
      const x = p.had.get(row.code);
      if (!x) {
        await tx`
          INSERT INTO spaces (code, floor_id, zone_id, business_type, capacity, display_name, name_en, note, sellable, verify_status, verified_by, verified_at, created_by)
          VALUES (${l.code}, ${l.floor.id}, ${zoneOf(l, null)}, ${l.type}, 1, ${row.name}, ${l.nameEn ?? ''}, ${l.note ?? `空间台账导入《${label}》「${f.fileName}」`.slice(0, 200)},
                  true, 'confirmed', ${actor.id}, now(), ${actor.id})`;
        created.push(l.code);
      } else if (row.state === 'updated') {
        await tx`
          UPDATE spaces SET floor_id = ${l.floor.id}, zone_id = ${zoneOf(l, x)}, display_name = ${l.name ?? x.displayName}, name_en = ${l.nameEn ?? x.nameEn},
                 note = ${l.note ?? x.note}, active = true, version = version + 1, updated_at = now()
          WHERE id = ${x.id}`;
        updated.push(l.code);
      }
    }
    const skipped = [...new Set(p.issues.map((i) => i.row))].map((line) => `第 ${line} 行（有问题，没写）`);
    const types = [...new Set(p.lines.map((l) => l.type))];
    const [imp] = await tx<{ id: number }[]>`
      INSERT INTO room_type_imports (mode, file_name, file_sha256, type_count, created_types, unchanged_types, created_rooms, updated_rooms, skipped_types, client_key, request_hash, created_by)
      VALUES ('overlay', ${`${label}：${f.fileName}`.slice(0, 200)}, ${createHash('sha256').update(p.fileSha256).digest('hex')}, ${types.length}, ${newTypes.length},
              ${types.length - newTypes.length}, ${created.length}, ${updated.length}, ${skipped}, ${f.clientKey}, ${requestHash}, ${actor.id})
      RETURNING id`;
    const importId = Number(imp!.id);
    await tx`INSERT INTO idempotency_keys (key, op_type, request_hash, ref_id, staff_id) VALUES (${f.clientKey}, 'space_import', ${requestHash}, ${importId}, ${actor.id})`;
    await auditOp(
      tx,
      { actor, ip },
      {
        action: 'space_import',
        targetType: 'room_type_import',
        targetId: importId,
        detail: {
          summary: `导入${label}「${f.fileName}」：新建台位 ${created.length}、更新 ${updated.length}${newTypes.length ? `，设成台位 ${newTypes.join('、')}` : ''}${feeChanges.length ? `，改收费 ${feeChanges.map((x) => x.type).join('、')}` : ''}${skipped.length ? `；没写入：${skipped.join('、')}` : ''}`,
          fileName: f.fileName,
          created,
          updated,
          newTypes,
          fees: feeChanges.map((x) => ({ type: x.type, before: x.before, after: x.after })),
          skipped,
        },
      },
    );
    // 只给这次新设成台位、表里没写收费的对价目表（写了的以表为准）
    const follow = newTypes.filter((t) => !p.feeTypes.has(t));
    return { importId, replayed: false, created, updated, newTypes, types: follow, fees: feeChanges.map((x) => x.type) };
  });
  let pricing: DeviceImportResult['pricing'] = null;
  if (!r.replayed && r.types.length) {
    try {
      const s = await syncLeisureTables(deps, { actor, ip }, { pricingOnly: true, types: r.types });
      pricing = { types: s.types, blocked: s.skippedAll ? [{ name: '台位计费', reason: s.skippedAll }] : s.blocked };
    } catch (e) {
      pricing = { types: [], blocked: [{ name: '台位计费', reason: `没跟着价目表设（${e instanceof AppError ? e.message : '服务器出错'}）：到休闲娱乐的台位里核对` }] };
    }
  }
  return { importId: r.importId, replayed: r.replayed, created: r.created, updated: r.updated, newTypes: r.newTypes, pricing, fees: r.fees };
}

export function registerDeviceImportRoutes(app: FastifyInstance, deps: Deps) {
  const admin = guardAny('settings.manage', 'catalog.manage');
  app.post('/api/admin/spaces/devices/imports', { preHandler: admin, bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const r = await applyDeviceImport(deps, req.body, req.actor, req.ip);
    reply.code(r.replayed ? 200 : 201);
    return r;
  });
}
