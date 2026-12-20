/**
 * CRM 房态流程优化 P02 需求 2（店主 2026-12-08《CRM房态流程优化需求开发文档1》，docs/CRM_ROOM_FLOW.md 第 5 节）：
 * 技师下钟后，房里登记了的客人钟都做完了，过后台「房态中心规则」设的分钟数（默认 20，0 不自动）自动按退房收尾、房间转待清。
 *
 *   · 过夜的客人（登记时记了过夜）不动，保持原状到第二天由前台退房；休息大厅的床位、客房、派对房不在这里（各有各的规矩）。
 *   · 倒计时从最后一个下钟起算；期间又上了钟（续钟、再点一项）、加了客人、排了钟的，条件不满足就取消，下一次全部下钟再重新起算。
 *   · 改了分钟数只影响之后的房间：每分钟的任务第一次看到「钟都做完了」时，把起算时刻与到点时刻记在房态行上（迁移 980），到点按记下的算。
 *   · 自动退房与前台退房一样：登记单按退房结束（记下手牌上还没结的金额，客人带着手牌继续在店、离店时在收银台结），并房关系解除，
 *     房态版本号加一，记房间事件（detail.auto）与审计，经办人「系统」。
 *
 *   · 店主 2026-12-11 追加第 3 条：自动退房时房费照前台退房一样按规则结（按导入的房间价格或规则里的房费设置），记进先登记的那位客人的消费；
 *     那位客人锁了单的不记（留给收银台结账时收）。
 *
 * 加锁顺序与前台退房（room-center-ops.ts checkoutRoom）一样：房态行（id 升序，带并房的几间）→ 来访（id 升序）→ 账单 → 登记单（id 升序）。
 */
import { randomUUID } from 'node:crypto';
import { roomKindOf } from '@shared/room-center';
import { autoDirtyDue, newRoomFeeUsed } from '@shared/room-center-rules';
import type { Sql, Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps } from '../lib/context';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { setTxTimeouts } from '../lib/tx';
import { businessDate } from './frontdesk';
import { lockVisits } from './frontdesk';
import { autoDirtyLastEnd, bumpRoomVersion, loadRoomFacts, logRoomEvent, statusOfFacts, type RoomFacts } from './room-center-core';
import { openRooms, roomOf } from './room-center-ops';
import { chargeRoomEndFeeTx, loadRoomCenterRules, quoteRoomFee } from './room-center-fees';
import { massageConfirmRooms } from './room-fee-confirm';
import { endIdleFeeRunsTx, runningFeeRun, runningFeeRuns } from './room-fee-runs-core';
import { systemStaffId } from './system-staff';
import { loadUsageRules } from './usages';

/** 这几位客人里有还排着的钟（8.3.57 FL3）：到点要派进这间房，不自动退房 */
async function queuedVisits(db: Sql | Tx, visitIds: number[]): Promise<Set<number>> {
  if (visitIds.length === 0) return new Set();
  const rows = await db<{ visitId: number }[]>`SELECT DISTINCT visit_id FROM queued_clocks WHERE visit_id IN ${db(visitIds)} AND status = 'queued'`;
  return new Set(rows.map((r) => Number(r.visitId)));
}

const visitIdsOf = (f: RoomFacts) => f.guests.map((g) => Number(g.visit.id));

/**
 * 本店一遍：记下（或清掉）倒计时，到点的自动退房。返回自动退了几间。
 * 记倒计时不加版本号（不改房间能做什么，只是看板上多一个倒计时）；条件不满足的清掉旧记录
 */
export async function settleAutoDirty(deps: Pick<Deps, 'sql' | 'config'>, at = new Date()): Promise<number> {
  const db = deps.sql as Sql;
  const store = currentStoreId();
  const rules = await loadRoomCenterRules(db);
  if (rules.autoDirtyMinutes <= 0) {
    await db`UPDATE space_room_states SET auto_dirty_from = NULL, auto_dirty_at = NULL WHERE store_id = ${store} AND auto_dirty_from IS NOT NULL`;
    return 0;
  }
  const today = await businessDate(db, deps as Deps, at);
  const [facts, usage] = await Promise.all([loadRoomFacts(db, today), loadUsageRules(db)]);
  const queued = await queuedVisits(db, [...facts.values()].flatMap(visitIdsOf));
  // 第 3 批 3b（FJ5）：计费中的房不自动转待清（客人续着房，前台退房时结房费）
  const billing = await runningFeeRuns(db, [...facts.keys()]);
  // 5e-2a（JG3）：「新房费计价」打开以后开的、按摩后计时的房到点不自动转待清，进右栏「待确认」由前台点「还在」或「已走」
  const confirm = newRoomFeeUsed(rules) ? await massageConfirmRooms(db, rules, facts) : new Map();
  let n = 0;
  // 一间退不了房（整笔回滚、下一分钟重来）不耽误后面的
  await eachIsolated(
    facts,
    async ([id, f]) => {
      const service = roomKindOf(f.space.businessType, usage.businessTypes) === 'service';
      const lastEnd = statusOfFacts(f).inUse && !billing.has(id) && !confirm.has(id) && !visitIdsOf(f).some((v) => queued.has(v)) ? autoDirtyLastEnd(f, service) : null;
      const stamped = { from: f.state?.autoDirtyFrom ?? null, at: f.state?.autoDirtyAt ?? null };
      if (lastEnd === null) {
        if (stamped.from) await db`UPDATE space_room_states SET auto_dirty_from = NULL, auto_dirty_at = NULL WHERE space_id = ${id} AND auto_dirty_from = ${stamped.from}`;
        return;
      }
      const due = autoDirtyDue(lastEnd, rules.autoDirtyMinutes, stamped)!;
      if (!stamped.from || new Date(stamped.from).getTime() !== new Date(lastEnd).getTime()) {
        await db`UPDATE space_room_states SET auto_dirty_from = ${new Date(lastEnd)}, auto_dirty_at = ${new Date(due)} WHERE space_id = ${id}`;
      }
      if (new Date(due).getTime() <= at.getTime()) n += await autoCheckout(deps, id, at, today, rules.autoDirtyMinutes);
    },
    ([id]) => `房间 ${id}`,
  );
  return n;
}

/** 到点的一间：锁住以后按锁里的事实再核对一遍（这一分钟里前台可能已经退房、续了钟、加了人），还满足才退房 */
async function autoCheckout(deps: Pick<Deps, 'sql' | 'config'>, spaceId: number, at: Date, today: string, minutes: number): Promise<number> {
  const db = deps.sql as Sql;
  return db.begin(async (tx) => {
    await setTxTimeouts(tx);
    const x = roomOf(await openRooms(tx, today, [spaceId]), spaceId);
    if (x.kind !== 'service' || !x.st.inUse) return 0;
    const lastEnd = autoDirtyLastEnd(x.room, true);
    if (!lastEnd || (await queuedVisits(tx, visitIdsOf(x.room))).size > 0) return 0;
    // 第 3 批 3b：这一分钟里前台点了开始计费的不转（房态行已锁，开始计费也先锁它）
    if (await runningFeeRun(tx, spaceId)) return 0;
    // 5e-2a：锁里再看一遍是不是走「待确认」的房（这一分钟里开关刚打开、或房型刚改成按摩后计时）
    const rules = await loadRoomCenterRules(tx);
    if (newRoomFeeUsed(rules) && (await massageConfirmRooms(tx, rules, new Map([[spaceId, x.room]]))).has(spaceId)) return 0;
    const [state] = await tx<{ autoDirtyFrom: string | null; autoDirtyAt: string | null }[]>`
      SELECT auto_dirty_from, auto_dirty_at FROM space_room_states WHERE space_id = ${spaceId}`;
    const due = autoDirtyDue(lastEnd, minutes, { from: state?.autoDirtyFrom ?? null, at: state?.autoDirtyAt ?? null });
    if (!due || new Date(due).getTime() > at.getTime()) return 0;
    // 来访（id 升序）→ 账单（记房费的那一张）→ 登记单（id 升序）：与前台退房、撤房、收银台结账同一个顺序（店主 2026-12-11 追加第 3 条：房间结束就结房费）
    const visits = await lockVisits(
      tx,
      x.room.guests.filter((g) => g.registration).map((g) => Number(g.visit.id)),
    );
    // 房费：照退房一样按规则结（锁了单的客人不动：留给收银台结账时收）
    // 规则里的房费项目停用了（ROOM_FEE_ITEM，没有数据库错误）的不在这里卡住转待清：留给收银台结账时拦
    const fee = await quoteRoomFee(tx, x.room, at).catch(() => null);
    const payer = fee && fee.amount > 0 ? visits.get(fee.visitId) : undefined;
    if (payer && !payer.billLockedAt) await tx`SELECT id FROM bills WHERE id = ${payer.billId} FOR UPDATE`;
    const regs = await tx<{ id: number }[]>`SELECT id FROM room_registrations WHERE space_id = ${spaceId} AND status = 'open' ORDER BY id FOR UPDATE`;
    const guests = x.room.guests.filter((g) => g.registration && regs.some((r) => Number(r.id) === Number(g.registration!.id)));
    if (guests.length === 0 || guests.length !== x.room.guests.length) return 0;
    const staffId = await systemStaffId(tx);
    let feeAmount = 0;
    if (fee && payer && !payer.billLockedAt) {
      const reg = guests.find((g) => Number(g.visit.id) === fee.visitId)!;
      const charged = await chargeRoomEndFeeTx(tx, fee, {
        registrationId: Number(reg.registration!.id),
        spaceId,
        label: x.label,
        businessType: x.room.space.businessType,
        code: x.room.space.code,
        billId: Number(payer.billId),
        key: randomUUID(),
        at,
        today,
        staffId,
      });
      feeAmount = charged?.amount ?? 0;
    }
    const owedOf = (g: (typeof guests)[number]) => g.visit.billAmount + (fee && Number(g.visit.id) === fee.visitId ? feeAmount : 0);
    for (const g of guests) {
      await tx`
        UPDATE room_registrations SET status = 'closed', closed_at = greatest(opened_at, ${at}), closed_by = ${staffId}, close_kind = 'checkout',
               unpaid_cents = ${owedOf(g)}
        WHERE id = ${g.registration!.id}`;
    }
    const partners = await tx<{ spaceId: number }[]>`
      UPDATE space_room_states SET merged_into = NULL WHERE (space_id = ${spaceId} AND merged_into IS NOT NULL) OR merged_into = ${spaceId} RETURNING space_id`;
    await tx`UPDATE space_room_states SET auto_dirty_from = NULL, auto_dirty_at = NULL WHERE space_id = ${spaceId}`;
    await endIdleFeeRunsTx(tx, [spaceId], at, staffId);
    await bumpRoomVersion(tx, [spaceId, ...partners.map((p) => Number(p.spaceId))], staffId, at);
    for (const g of guests) {
      const detail = { room: x.label, tag: g.visit.tagCode, unpaid: owedOf(g), inHouse: owedOf(g) > 0, auto: true, minutes, clockOffAt: lastEnd };
      await logRoomEvent(tx, { spaceId, kind: 'checkout', registrationId: Number(g.registration!.id), detail, staffId, at });
    }
    await writeAudit(tx, {
      staffId,
      action: 'room_center_auto_checkout',
      targetType: 'space',
      targetId: spaceId,
      detail: {
        room: x.label,
        tags: guests.map((g) => g.visit.tagCode),
        minutes,
        clockOffAt: lastEnd,
        unpaid: guests.reduce((s, g) => s + owedOf(g), 0),
        ...(feeAmount > 0 ? { roomFee: feeAmount } : {}),
      },
      businessDate: today,
    });
    return 1;
  });
}

/** 每分钟的任务：各店一遍 */
export async function sweepAutoDirty(deps: Pick<Deps, 'sql' | 'config'>, at = new Date()): Promise<number> {
  let n = 0;
  await forEachStore(deps.sql as Sql, async () => {
    n += await settleAutoDirty(deps, at);
  });
  return n;
}
