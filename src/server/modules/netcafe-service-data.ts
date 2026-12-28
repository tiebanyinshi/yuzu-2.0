import { isDeepStrictEqual } from 'node:util';
import { partyPlansOf, type UsagePriceSnapshot } from './usage-price';
import { z } from 'zod';
import { powerCheck, SERVICES, type Choice, type Ticket, type Desk, type PowerAction, type StaffTicket, type Feature } from '@shared/netcafe-services';
import { netcafeIndicator, type NetcafeReport } from '@shared/netcafe-monitor';
import type { Db, Tx } from '../db';
import { currentStoreId } from '../lib/store-context';
import { conflict, notFound } from '../lib/errors';
import type { Deps } from '../lib/context';
import { enabledStore } from './netcafe-admin';
import { netcafeTariff, usageFeeViews, loadUsageRules } from './usages';

export const id = z.number().int().positive().safe();
export const seatOp = z.object({ bindingVersion: id, usageId: id }).strict();
export const command = seatOp
  .extend({
    offer: z.object({ clientKey: z.uuid() }).strict(),
    body: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('service'), category: z.enum(SERVICES) }).strict(),
      z.object({ kind: z.literal('food') }).strict(),
      z.object({ kind: z.literal('transfer'), target: id, version: id }).strict(),
    ]),
  })
  .strict();
export const action = z.object({ clientKey: z.uuid(), id, version: id, action: z.enum(['accept', 'finish', 'cancel']) }).strict();
export const power = z
  .object({
    clientKey: z.uuid(),
    direction: z.enum(['wake', 'shutdown']),
    machines: z
      .array(z.object({ id, version: id }).strict())
      .min(1)
      .max(200),
  })
  .strict();
export type Machine = { id: number; spaceId: number | null; bindingVersion: number };
export type Job = Ticket & {
  spaceId: number;
  machineId: number;
  bindingVersion: number;
  usageId: number;
  visitId: number;
  version: number;
  targetId: number | null;
  targetVersion: number | null;
  targetSpaceId: number | null;
  lockedAt: string | null;
  staffId: number | null;
};
export function policy(deps: Deps, kind?: Feature) {
  const site = enabledStore(deps);
  if (site.storeId !== currentStoreId() || !site.features?.length || (kind && !site.features.includes(kind))) throw notFound('本店未开放这项联测');
  return { ...site, features: site.features };
}
export const changed = () => conflict('NETCAFE_STALE', '机位、手牌或申请状态已变，请刷新核对');
type Position = Choice & NetcafeReport & { spaceId: number; businessType: string; occupied: boolean; blocked: boolean };
export async function positions(tx: Tx): Promise<Position[]> {
  const types = (await loadUsageRules(tx)).leisureTypes ?? [];
  if (!types.length) return [];
  return tx<Position[]>`SELECT m.id,m.binding_version AS version,s.code,s.business_type,s.id AS space_id,m.last_seen_at,m.last_state,m.conflict_at,
 EXISTS(SELECT 1 FROM space_usages u WHERE u.space_id=s.id AND u.store_id=s.store_id AND u.status='open') AS occupied,
 (coalesce(st.maintenance,false) OR st.blocked_at IS NOT NULL OR EXISTS(
   SELECT 1 FROM netcafe_requests r JOIN space_usages u ON u.id=r.usage_id AND u.store_id=r.store_id AND u.status='open'
   WHERE r.store_id=m.store_id AND r.kind='transfer' AND r.status IN ('accepted','done') AND (r.machine_id=m.id OR r.target_id=m.id))) AS blocked
 FROM netcafe_machines m JOIN spaces s ON s.id=m.space_id AND s.store_id=m.store_id
 LEFT JOIN space_room_states st ON st.space_id=s.id AND st.store_id=s.store_id
 WHERE m.store_id=${currentStoreId()} AND s.business_type IN ${tx(types)} AND s.active AND s.sellable ORDER BY s.code`;
}
export async function eligible(tx: Tx, machineId: number, target?: number) {
  const rows = await positions(tx);
  const from = rows.find((r) => r.id === machineId);
  if (!from || from.lastState !== 'active' || !from.occupied || from.blocked || netcafeIndicator(from, true, Date.now()) !== 'online') return [];
  const choices = rows.filter(
    (r) =>
      r.id !== machineId &&
      (!target || r.id === target) &&
      r.businessType === from.businessType &&
      !r.occupied &&
      !r.blocked &&
      r.lastState === 'locked' &&
      netcafeIndicator(r, false, Date.now()) === 'online',
  );
  if (!choices.length) return [];
  const same = await sameZone(
    tx,
    from.spaceId,
    choices.map((r) => r.spaceId),
  );
  return choices.filter((r) => same(r.spaceId));
}
// 对照整份开台计费快照、价区和现行规则。不能凭格式化后的价格文案判定同价。
async function sameZone(tx: Tx, from: number, targets: number[]) {
  const [usage] = await tx<{ price: UsagePriceSnapshot | null }[]>`SELECT price FROM space_usages WHERE store_id=${currentStoreId()} AND space_id=${from} AND status='open'`;
  const plans = await partyPlansOf(tx, [from, ...targets], (await loadUsageRules(tx)).leisureTypes ?? []);
  const price = usage?.price;
  if (usage && !price && !plans.has(from)) {
    // 旧单由相同业态的统一规则计费，另有按房号计价的台不可混用。
    const { catalog } = await usageFeeViews(
      tx,
      [from, ...targets].map((spaceId) => ({ spaceId })),
    );
    return (target: number) => !plans.has(target) && !catalog.has(from) && !catalog.has(target);
  }
  if (!price || price.plan.mode === 'person' || !isDeepStrictEqual(price, plans.get(from))) return () => false;
  return (target: number) => isDeepStrictEqual(price, plans.get(target));
}
export async function checkPrice(tx: Tx, from: number, to: number, quoted?: string) {
  const price = await netcafeTariff(tx, from);
  if (!(await sameZone(tx, from, [to]))(to) || !price || price !== (await netcafeTariff(tx, to)) || (quoted !== undefined && quoted !== price))
    throw conflict('NETCAFE_PRICE', '只允许同类型、同价目换机，请核对价格');
  return price;
}
export async function powerRows(tx: Tx, direction: PowerAction) {
  const now = Date.now();
  return (await positions(tx)).map((row) => {
    const reason = powerCheck({ ...row, bound: true }, direction, now);
    return { id: row.id, version: row.version, code: row.code, direction, eligible: !reason, reason };
  });
}
export async function board(tx: Tx, deps: Deps, staffId: number, canPower: boolean): Promise<Desk> {
  const features = policy(deps).features.filter((f) => f !== 'power' || canPower);
  const now = new Date();
  const tickets = await tx<StaffTicket[]>`SELECT r.id,r.version,r.kind,r.status,r.details,r.created_at,s.code,
 CASE WHEN v.status='open' AND r.status IN ('waiting','accepted') THEN t.code ELSE NULL END AS tag,
 coalesce(r.staff_id=${staffId},false) AS mine,r.locked_at IS NOT NULL AS locked,
 (m.binding_version<>r.binding_version OR v.status<>'open'
 OR (u.status IS DISTINCT FROM 'open')
 OR (r.kind='transfer' AND dest.binding_version IS DISTINCT FROM r.target_version)) AS stale
 FROM netcafe_requests r JOIN netcafe_machines m ON m.id=r.machine_id AND m.store_id=r.store_id JOIN spaces s ON s.id=r.space_id AND s.store_id=r.store_id
 JOIN visits v ON v.id=r.visit_id AND v.store_id=r.store_id JOIN hand_tags t ON t.id=v.tag_id AND t.store_id=r.store_id
 LEFT JOIN netcafe_machines dest ON dest.id=r.target_id AND dest.store_id=r.store_id LEFT JOIN space_usages u ON u.id=r.usage_id AND u.store_id=r.store_id
 WHERE r.store_id=${currentStoreId()} AND (r.status IN ('waiting','accepted') OR r.updated_at>now()-interval '1 hour')
 ORDER BY (r.status IN ('waiting','accepted')) DESC,r.updated_at DESC LIMIT 300`;
  const history = features.includes('power')
    ? await tx<Desk['history']>`SELECT id,code,direction,reason,eligible,created_at FROM netcafe_power_events WHERE store_id=${currentStoreId()} ORDER BY id DESC LIMIT 30`
    : [];
  return {
    features,
    history,
    remindMinutes: policy(deps).remindMinutes ?? 5,
    serverTime: now.toISOString(),
    tickets,
    power: features.includes('power') ? [...(await powerRows(tx, 'wake')), ...(await powerRows(tx, 'shutdown'))] : [],
  };
}
export async function currentUsage(db: Db, usageId: number) {
  const [u] = await db<{ visitId: number; spaceId: number }[]>`SELECT visit_id,space_id FROM space_usages WHERE id=${usageId} AND store_id=${currentStoreId()} AND status='open'`;
  if (!u) throw changed();
  return u;
}
