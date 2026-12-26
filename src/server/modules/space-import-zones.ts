// 空间台账导入《房间列表》《台位与价格》的楼层与区域（店主 2026-12-13，TZ6、TZ13，docs/SPACES.md 第 14 节；《台位与价格》第 3 批 2g 起）：
//   · 消费分区：楼层的名字、编码（「三层」「L3」），或像楼层的写法（「三楼」「3F」）→ 那一层；不像楼层的要是在用的区域（放进那个区域、楼层用它的）；
//   · 一组房间（同一个房型、同一层）放哪个区域：这个房型在那一层已有的房间多数在哪个区就是哪个；没有的按名字对（SPA房 ↔ SPA区、足浴娱乐房 ⊃ 足浴区「推测」）；
//     认不出来的由导入的人选——已有的区域、新建一个（导入时建在那一层）、先不分（已有的房间区域不动，新房间不分区，导入以后在「楼层与区域」里再分）；
//   · 新建的区域在导入的事务里建（调用方已拿台账咨询锁，与「楼层与区域」新建区域同一把；楼层 FOR SHARE 再核对一遍在用）。
// 预览、导入两边都照这里算：预览不带选择（认出来的照认出来的，没认出来的先不分），导入带页面上的选择、没认出来又没选的拒绝。

import { z } from 'zod';
import { MAX_ZONE_NAME } from '@shared/spaces';
import { floorNumberOf, matchZoneByName, suggestedZoneName, type SpaceZoneGroup, type ZoneHow } from '@shared/space-import';
import type { Db } from '../db';
import type { Actor } from '../lib/context';
import { conflict, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';

export const ZoneChoiceInput = z
  .object({
    key: z.string().trim().min(1).max(60),
    zoneId: z.number().int().positive().optional(),
    newZone: z.string().trim().min(1, '新区域的名字没填').max(MAX_ZONE_NAME, `区域名最多 ${MAX_ZONE_NAME} 个字`).optional(),
    later: z.literal(true).optional(),
  })
  .refine((c) => [c.zoneId !== undefined, c.newZone !== undefined, c.later === true].filter(Boolean).length === 1, { message: '每组房间选一个区域、新建一个，或先不分' });
export type ZoneChoices = z.infer<typeof ZoneChoiceInput>[];

export interface FloorRow {
  id: number;
  code: string;
  name: string;
  active: boolean;
}
export interface ZoneRow {
  id: number;
  floorId: number;
  name: string;
  active: boolean;
}

const key = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

export async function loadFloorsZones(db: Db): Promise<{ floors: FloorRow[]; zones: ZoneRow[] }> {
  const store = currentStoreId();
  const floors = (await db<FloorRow[]>`SELECT id, code, name, active FROM floors WHERE store_id = ${store} ORDER BY sort_order, code`).map((f) => ({ ...f, id: Number(f.id) }));
  const zones = (await db<ZoneRow[]>`SELECT id, floor_id, name, active FROM zones WHERE store_id = ${store} ORDER BY sort_order, id`).map((z0) => ({
    ...z0,
    id: Number(z0.id),
    floorId: Number(z0.floorId),
  }));
  return { floors, zones };
}

/** 消费分区 → 楼层（与写着的区域）；认不出写明原因 */
export function resolveArea(area: string, floors: readonly FloorRow[], zones: readonly ZoneRow[]): { floor: FloorRow; zone: ZoneRow | null } | { error: string } {
  const active = floors.filter((f) => f.active);
  const k = key(area);
  const named = active.find((f) => key(f.name) === k || key(f.code) === k);
  if (named) return { floor: named, zone: null };
  const n = floorNumberOf(area);
  if (n !== null) {
    const f = active.find((x) => x.code === `L${n}`) ?? active.find((x) => floorNumberOf(x.name) === n);
    if (f) return { floor: f, zone: null };
    return { error: `消费分区「${area}」是 ${n} 楼：台账里还没有这一层（或已停用），先在「楼层与区域」里建好` };
  }
  const hits = zones.filter((z0) => z0.active && key(z0.name) === k && active.some((f) => f.id === z0.floorId));
  if (hits.length === 1) return { floor: active.find((f) => f.id === hits[0]!.floorId)!, zone: hits[0]! };
  if (hits.length > 1) return { error: `消费分区「${area}」几层都有这个区域：写楼层（如「三楼」），再在预览里给这组房间选区域` };
  return { error: `消费分区「${area}」不是楼层，也不是「楼层与区域」里在用的区域：写楼层（如「三楼」），或先建好这个区域` };
}

/** 出现最多的那个（一样多取先出现的）；没有为 null */
export function mostCommon<T>(list: readonly T[]): T | null {
  const n = new Map<T, number>();
  for (const x of list) n.set(x, (n.get(x) ?? 0) + 1);
  let best: T | null = null;
  for (const [x, c] of n) if (best === null || c > n.get(best)!) best = x;
  return best;
}

export interface GroupInput {
  /** 房型名（设备类型） */
  type: string;
  floor: FloorRow;
  codes: string[];
  /** 这个房型（设备类型）在这一层已有的房间所在的区域（一间一个，没分区的不算） */
  existingZones: number[];
}

/** 每组房间认区域：已有房间在的 → 名字对得上的 → 推测的；都没有的 zoneId 为空，由导入的人选 */
export function zoneGroupsOf(groups: readonly GroupInput[], zones: readonly ZoneRow[]): SpaceZoneGroup[] {
  return groups.map((g) => {
    const options = zones.filter((z0) => z0.active && z0.floorId === g.floor.id).map((z0) => ({ id: z0.id, name: z0.name }));
    const common = mostCommon(g.existingZones.filter((id) => options.some((o) => o.id === id)));
    const byName = common === null ? matchZoneByName(g.type, options) : null;
    const zoneId = common ?? byName?.zone.id ?? null;
    const how: ZoneHow = common !== null ? 'rooms' : (byName?.how ?? null);
    return {
      key: `${g.type}@${g.floor.code}`,
      type: g.type,
      floor: g.floor.code,
      floorName: g.floor.name,
      rooms: g.codes,
      zoneId,
      zoneName: options.find((o) => o.id === zoneId)?.name ?? null,
      how,
      options,
      suggestName: suggestedZoneName(g.type),
    };
  });
}

/** 一组房间最后放哪：已有的区域、要新建的（名字）、先不分（keep：已有的房间区域不动，新房间不分区） */
export type ZoneTarget = { kind: 'zone'; zoneId: number } | { kind: 'new'; name: string } | { kind: 'keep' };

/**
 * 照页面上的选择定每组的去向。choices 为 undefined（预览）：认出来的照认出来的，没认出来的先不分。
 * 导入（带了选择）：没认出来、又没选的拒绝；选的区域停用了、不在这一层的拒绝（请重新预览）；新建的名字这一层已经有了的就用那一个
 */
export function zoneTargetsOf(groups: readonly SpaceZoneGroup[], choices: ZoneChoices | undefined, zones: readonly ZoneRow[], floorIdOf: (code: string) => number): Map<string, ZoneTarget> {
  const out = new Map<string, ZoneTarget>();
  const chosen = new Map((choices ?? []).map((c) => [c.key, c]));
  const missing: string[] = [];
  for (const g of groups) {
    const c = chosen.get(g.key);
    const floorId = floorIdOf(g.floor);
    if (c?.zoneId !== undefined) {
      if (!zones.some((z0) => z0.id === c.zoneId && z0.active && z0.floorId === floorId)) throw conflict('ZONE_STALE', `给「${g.type}」（${g.floorName}）选的区域停用了或不在这一层，请重新预览再选`);
      out.set(g.key, { kind: 'zone', zoneId: c.zoneId });
    } else if (c?.newZone !== undefined) {
      const same = zones.find((z0) => z0.floorId === floorId && key(z0.name) === key(c.newZone!));
      if (same && !same.active) throw conflict('ZONE_INACTIVE', `${g.floorName}已有区域「${same.name}」，是停用的：先在「楼层与区域」里启用它再选，或换一个名字`);
      out.set(g.key, same ? { kind: 'zone', zoneId: same.id } : { kind: 'new', name: c.newZone });
    } else if (c?.later) out.set(g.key, { kind: 'keep' });
    else if (g.zoneId !== null) out.set(g.key, { kind: 'zone', zoneId: g.zoneId });
    else {
      if (choices !== undefined) missing.push(`${g.type}（${g.floorName}，${g.rooms.length} 间）`);
      out.set(g.key, { kind: 'keep' });
    }
  }
  if (missing.length) throw unprocessable('ZONE_CHOICE_REQUIRED', `还有 ${missing.length} 组没选区域：${missing.join('、')}。在预览里给它们选一个区域、新建一个，或选「先不分」`, { groups: missing });
  return out;
}

/** 一间房导入以后的区域：选了区域的就是它；新建的为 'new'（还没有编号）；先不分的已有房间同一层就不动、换了楼层的清掉，新房间不分区 */
export function nextZoneOf(t: ZoneTarget, current: { floorId: number; zoneId: number | null } | null, floorId: number): number | null | 'new' {
  if (t.kind === 'zone') return t.zoneId;
  if (t.kind === 'new') return 'new';
  return current && current.floorId === floorId ? current.zoneId : null;
}

/** 建要新建的区域（同一层同名的只建一个）；返回「楼层id|名字」→ 区域 id。调用方已拿台账咨询锁 */
export async function createChosenZones(tx: Db, wanted: { floorId: number; name: string }[], actor: Actor, ip?: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const w of wanted) {
    const k = `${w.floorId}|${key(w.name)}`;
    if (out.has(k)) continue;
    const [floor] = await tx<{ code: string; active: boolean }[]>`SELECT code, active FROM floors WHERE id = ${w.floorId} AND store_id = ${currentStoreId()} FOR SHARE`;
    if (!floor?.active) throw conflict('FLOOR_INACTIVE', `要新建区域「${w.name}」的那一层已停用，请重新预览`);
    const [dup] = await tx<{ id: number; active: boolean }[]>`SELECT id, active FROM zones WHERE floor_id = ${w.floorId} AND lower(btrim(name)) = lower(${w.name})`;
    if (dup && !dup.active) throw conflict('ZONE_INACTIVE', `${floor.code} 已有区域「${w.name}」，是停用的：先在「楼层与区域」里启用它`);
    if (dup) {
      out.set(k, Number(dup.id));
      continue;
    }
    const [row] = await tx<{ id: number }[]>`INSERT INTO zones (floor_id, name) VALUES (${w.floorId}, ${w.name}) RETURNING id`;
    await auditOp(tx, { actor, ip }, { action: 'space_zone_saved', targetType: 'zone', targetId: row!.id, detail: { summary: `导入时新建区域 ${floor.code}「${w.name}」` } });
    out.set(k, Number(row!.id));
  }
  return out;
}

export const newZoneKey = (floorId: number, name: string) => `${floorId}|${key(name)}`;
