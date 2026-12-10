// 餐厅第 2 批（店主 2026-12-06、12-07，docs/DINING_BUFFET_ROOM.md 第 5 节）：总档口与分档口、传菜方案的后台配置。
// · 档口的「上级档口」只一层：上级本身不能再有上级，有分档口的档口不能再挂到别的档口下面。档口全公司一套。
// · 传菜方案按店（ZB3）：不出传菜单 / 传菜口（总档口各配一台传菜口打印机）/ 区域（各区域配一台，「其他」接没桌号、没分区或区域没配的，ZB16）。
//   切换只影响之后下的单（已登记的厨房单照旧打）；换方案不清掉另一个方案配的打印机，切回来不用重配。
// 锁的顺序（docs/LOCKING.md 第 5 节）：改档口的上级——档口行（自己和新的上级，按 id 升序 FOR NO KEY UPDATE）→ 本店的出单打印机映射；
// 存传菜方案——操作编号（咨询锁）→ 这家店的方案一行（没有先插入，再 FOR UPDATE）→ 删了重插传菜口、区域打印机。

import { z } from 'zod';
import type { KitchenPassConfig } from '@shared/dining';
import { KITCHEN_AREA_OTHER, KITCHEN_AREA_OTHER_LABEL, KITCHEN_PASS_MODE_LABELS, KITCHEN_PASS_MODES, type KitchenPassMode } from '@shared/kitchen-print';
import type { Db, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { assertStationPrinter } from './kitchen-print';

/**
 * 改档口的上级之前（事务里）：把自己和新的上级按 id 升序锁住（FOR NO KEY UPDATE），再核对只一层。
 * 挂分档口要先锁住上级那一行，所以「把 A 挂到 B 下」与「把 B 挂到 C 下」不会同时成立。用 NO KEY UPDATE 不用 FOR UPDATE（Codex #288 第 1 轮）：
 * 下单插出品单、套餐子项时外键检查给档口加 KEY SHARE，FOR UPDATE 会和它互等（下单先插 B 的菜、这里锁住 A 等 B、下单再插 A 的菜等 A）；
 * NO KEY UPDATE 不挡 KEY SHARE，两个改上级的照样互相排队。返回自己现在的上级
 */
export async function lockStationForParent(tx: Tx, id: number | null, parentId: number | null): Promise<{ parentId: number | null }> {
  const ids = [...new Set([id, parentId].filter((x): x is number => x !== null))].sort((a, b) => a - b);
  const rows = ids.length
    ? await tx<{ id: number; name: string; parentId: number | null; active: boolean }[]>`
        SELECT id, name, parent_id, active FROM kitchen_stations WHERE id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`
    : [];
  const self = id === null ? null : rows.find((r) => Number(r.id) === id);
  if (id !== null && !self) throw notFound('档口不存在');
  const current = self?.parentId == null ? null : Number(self.parentId);
  if (parentId === null || parentId === current) return { parentId: current };
  if (parentId === id) throw unprocessable('STATION_PARENT_INVALID', '上级档口不能选自己');
  const parent = rows.find((r) => Number(r.id) === parentId);
  if (!parent) throw notFound('上级档口不存在，请刷新后重选');
  if (parent.parentId !== null) throw unprocessable('STATION_PARENT_INVALID', `「${parent.name}」自己是分档口，不能再当上级（只分一层）`);
  if (!parent.active) throw unprocessable('STATION_PARENT_INVALID', `「${parent.name}」已停用，不能当上级`);
  if (id !== null) {
    const [child] = await tx<{ name: string }[]>`SELECT name FROM kitchen_stations WHERE parent_id = ${id} ORDER BY sort_order, id LIMIT 1`;
    if (child) throw unprocessable('STATION_PARENT_INVALID', `这个档口下面已经有分档口「${child.name}」，不能再挂到别的档口下面（只分一层）`);
  }
  return { parentId: current };
}

/** 后台「档口与出品」：这家店的传菜方案与各自配的打印机 */
export async function kitchenPassConfig(db: Db): Promise<KitchenPassConfig> {
  const store = currentStoreId();
  const [[setting], passPrinters, areaPrinters, tableAreas, zones0] = await Promise.all([
    db<{ mode: KitchenPassMode; version: number; updatedAt: Date; updatedBy: string }[]>`
      SELECT ps.mode, ps.version, ps.updated_at, st.display_name AS updated_by FROM kitchen_pass_settings ps JOIN staff st ON st.id = ps.updated_by WHERE ps.store_id = ${store}`,
    db<{ stationId: number; deviceId: number }[]>`SELECT station_id, device_id FROM kitchen_pass_printers WHERE store_id = ${store} ORDER BY station_id`,
    db<{ area: string; deviceId: number }[]>`SELECT area, device_id FROM kitchen_area_printers WHERE store_id = ${store} ORDER BY area`,
    db<{ area: string }[]>`SELECT DISTINCT area FROM dining_tables WHERE store_id = ${store} AND active AND area <> '' ORDER BY area`,
    // 菜单配置第 2 批：分区列表（后台排的顺序；停用的不列，除非配过打印机）
    db<{ name: string; active: boolean }[]>`SELECT name, active FROM dining_zones WHERE store_id = ${store} ORDER BY sort_order, id`,
  ]);
  const printerAreas = new Set(areaPrinters.map((r) => r.area));
  const zones: string[] = zones0.filter((z) => z.active || printerAreas.has(z.name)).map((z) => z.name);
  for (const a of [...tableAreas.map((r) => r.area), ...areaPrinters.map((r) => r.area)]) if (a !== KITCHEN_AREA_OTHER && !zones.includes(a)) zones.push(a);
  return {
    mode: setting?.mode ?? 'none',
    passPrinters: passPrinters.map((r) => ({ stationId: Number(r.stationId), deviceId: Number(r.deviceId) })),
    areaPrinters: areaPrinters.map((r) => ({ area: r.area, deviceId: Number(r.deviceId) })),
    areas: zones,
    version: setting ? Number(setting.version) : 0,
    updatedAt: setting ? new Date(setting.updatedAt).toISOString() : null,
    updatedBy: setting?.updatedBy ?? null,
  };
}

const PassInput = z
  .object({
    clientKey: z.uuid('操作编号不正确'),
    /** 页面看到的版本（kitchenPassConfig 的 version）：对不上的拒绝 */
    expectedVersion: z.number().int().min(0),
    mode: z.enum(KITCHEN_PASS_MODES, '传菜方案不正确'),
    passPrinters: z.array(z.object({ stationId: z.number().int().positive(), deviceId: z.number().int().positive() })).max(100),
    areaPrinters: z.array(z.object({ area: z.string().trim().max(12, '区域名最多 12 字'), deviceId: z.number().int().positive() })).max(100),
  })
  .refine((x) => new Set(x.passPrinters.map((p) => p.stationId)).size === x.passPrinters.length, '同一个总档口配了两台传菜口打印机')
  .refine((x) => new Set(x.areaPrinters.map((p) => p.area)).size === x.areaPrinters.length, '同一个区域配了两台打印机');

/**
 * 存这家店的传菜方案（整份换掉）：方案，传菜口打印机（只配总档口），区域打印机（'' 为「其他」）。
 * 打印机照出单打印机的规矩核对（本店的、启用的、网口或打印服务器接的小票机）。记审计。
 * 带操作编号与页面看到的版本（Codex #288 第 1 轮，与改参考价同一个做法）：现在已经是要存的样子按存好了算（原样重提、之前那次已经存上了）；
 * 不是的，版本对不上拒绝（VERSION_CONFLICT）——保存 A 没收到结果、改成 B 存上了，还在路上的 A 后到时盖不掉 B
 */
export async function saveKitchenPass(tx: Tx, raw: unknown, ctx: OpContext) {
  const input = parse(PassInput, raw);
  const store = currentStoreId();
  // 操作编号在前：同一编号的两次提交（重提、连点）排队，后一次读到前一次存好的
  await lockOpKey(tx, input.clientKey);
  // 这家店的方案一行：没有先插一行「不出」，再 FOR UPDATE 锁住后读原来的方案（两个人同时存，后存的等前一个存完、读到前一个存的）
  await tx`INSERT INTO kitchen_pass_settings (store_id, mode, updated_by) VALUES (${store}, 'none', ${ctx.actor.id}) ON CONFLICT (store_id) DO NOTHING`;
  const [before] = await tx<{ mode: KitchenPassMode; version: number; opKey: string | null }[]>`
    SELECT mode, version, op_key FROM kitchen_pass_settings WHERE store_id = ${store} FOR UPDATE`;
  const [hadPass, hadArea] = await Promise.all([
    tx<{ stationId: number; deviceId: number }[]>`SELECT station_id, device_id FROM kitchen_pass_printers WHERE store_id = ${store}`,
    tx<{ area: string; deviceId: number }[]>`SELECT area, device_id FROM kitchen_area_printers WHERE store_id = ${store}`,
  ]);
  const had = new Set([...hadPass.map((r) => `s${r.stationId}:${r.deviceId}`), ...hadArea.map((r) => `a${r.area}:${r.deviceId}`)]);
  const wanted = new Set([...input.passPrinters.map((p) => `s${p.stationId}:${p.deviceId}`), ...input.areaPrinters.map((p) => `a${p.area}:${p.deviceId}`)]);
  if (before!.mode === input.mode && had.size === wanted.size && [...wanted].every((x) => had.has(x))) return;
  if (before!.opKey === input.clientKey) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号已经用在另一次保存上了，请刷新页面后重新改');
  if (Number(before!.version) !== input.expectedVersion) throw conflict('VERSION_CONFLICT', '传菜方案刚被别人改过（或者之前没收到结果的那一次已经存上了），请刷新后再改');
  await tx`
    UPDATE kitchen_pass_settings SET mode = ${input.mode}, version = version + 1, op_key = ${input.clientKey}, updated_by = ${ctx.actor.id}, updated_at = now()
    WHERE store_id = ${store}`;
  const stationIds = input.passPrinters.map((p) => p.stationId);
  const stations = stationIds.length
    ? await tx<{ id: number; name: string; parentId: number | null }[]>`SELECT id, name, parent_id FROM kitchen_stations WHERE id IN ${tx(stationIds)} ORDER BY id`
    : [];
  for (const p of input.passPrinters) {
    const s = stations.find((x) => Number(x.id) === p.stationId);
    if (!s) throw notFound('档口不存在，请刷新后重选');
    if (s.parentId !== null) throw unprocessable('STATION_PARENT_INVALID', `「${s.name}」是分档口，传菜口打印机只配给总档口`);
  }
  // 新配或换了的才核对（已经配着的打印机后来停用了，不拦着改别的；打不出来厨房屏顶上照常提示）
  const changed = [...input.passPrinters.filter((p) => !had.has(`s${p.stationId}:${p.deviceId}`)), ...input.areaPrinters.filter((p) => !had.has(`a${p.area}:${p.deviceId}`))];
  for (const id of [...new Set(changed.map((p) => p.deviceId))].sort((a, b) => a - b)) await assertStationPrinter(tx, id);
  await tx`DELETE FROM kitchen_pass_printers WHERE store_id = ${store}`;
  for (const p of input.passPrinters) {
    await tx`INSERT INTO kitchen_pass_printers (store_id, station_id, device_id, updated_by) VALUES (${store}, ${p.stationId}, ${p.deviceId}, ${ctx.actor.id})`;
  }
  await tx`DELETE FROM kitchen_area_printers WHERE store_id = ${store}`;
  for (const p of input.areaPrinters) {
    await tx`INSERT INTO kitchen_area_printers (store_id, area, device_id, updated_by) VALUES (${store}, ${p.area}, ${p.deviceId}, ${ctx.actor.id})`;
  }
  const deviceIds = [...new Set([...input.passPrinters, ...input.areaPrinters].map((p) => p.deviceId))];
  const names = new Map((deviceIds.length ? await tx<{ id: number; name: string }[]>`SELECT id, name FROM devices WHERE id IN ${tx(deviceIds)}` : []).map((d) => [Number(d.id), d.name]));
  const pass = input.passPrinters.map((p) => `${stations.find((s) => Number(s.id) === p.stationId)!.name}→${names.get(p.deviceId)}`);
  const area = input.areaPrinters.map((p) => `${p.area || KITCHEN_AREA_OTHER_LABEL}→${names.get(p.deviceId)}`);
  const summary = [
    `传菜方案 ${KITCHEN_PASS_MODE_LABELS[before!.mode]} → ${KITCHEN_PASS_MODE_LABELS[input.mode]}`,
    pass.length ? `传菜口：${pass.join('、')}` : '',
    area.length ? `区域：${area.join('、')}` : '',
  ]
    .filter(Boolean)
    .join('；');
  await writeAudit(tx, { staffId: ctx.actor.id, action: 'kitchen_pass_saved', targetType: 'store', targetId: store, detail: { summary: summary.slice(0, 200) }, ip: ctx.ip });
}
