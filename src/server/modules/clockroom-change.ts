// 换项目 / 换工种、超时退技师（8.2.2，《技师排班系统需求沟通会》，docs/V8222_TECHNICIANS.md 第 3、4 节）。
//
// 换项目：上钟不满规定分钟数（钟房规则「上钟后多少分钟内可以换项目」，默认 15；还没上钟的随时可以换），客人要换一个项目：
//   · 同一位技师能做新项目——原来的明细作废（原因「换项目：…」），按新项目挂一条（价格、技师能不能做都走前台挂账的核对），
//     钟单改成新项目、钟数与计划时长按新项目算，不另建钟单、不动排位、上钟时刻照旧；
//   · 原技师做不了新项目（换工种：中医换采耳之类），或者店员另选了技师——原钟单收尾（没上钟的记取消、上了钟的记被退，原因「换工种：…」），
//     原技师回到派这一钟之前的排位（queue_key_before），不算被退钟的次数；新技师按派钟的规矩上（轮钟要轮到他、跳过要写原因），原来在钟上的马上上钟。
//   两种都在 technician_session_changes 留一条记录，看板上钟单标「换过项目」。
// 锁（与退钟、转钟同一个顺序，docs/LOCKING.md 第 1 节钟房）：来访 → 账单 → 原明细（id 升序）→ 技师队列 → 原钟单 → 技师状态 →（新挂的明细、钟单）。
// 带操作编号（记成挂账 bill_post，查回、确认作废与派钟相同），超时后原样重提返回原结果。
//
// 超时退技师：退钟、取消派钟原来只有「作废与撤销」的岗位，或者本人在本人挂的 15 分钟内能做；超时的提示「请由店主处理」。
// 8.2.2 加一项权限「超时退技师」（默认值班经理及以上，后台岗位权限可改），有的直接退；没有的提示改走退项（写清楚去哪做）。

import { z } from 'zod';
import { can } from '@shared/permissions';
import { CALL_TYPES, type CallType } from '@shared/technicians';
import type { FrontdeskRules } from '@shared/frontdesk';
import type { Tx } from '../db';
import type { Actor, Deps, OpContext } from '../lib/context';
import { AppError, conflict, notFound, unprocessable } from '../lib/errors';
import { NO_REASON, optionalReason, parse, positiveCents } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, loadBills, lockVisits, runIdempotent } from './frontdesk';
import { clockroomBoard, loadClockroomRules, lockQueue, logEvent, offStatus, signOutIfDone, statusMap, writeStatus, type SessionLine } from './clockroom';
import { locateSessionEnd, locateSignOut } from './locations';
import { writeAudit } from '../lib/audit';
import { endPauseLocked } from './clockroom-pause';

// ───────────────────────── 超时退技师 ─────────────────────────

/** 退项去哪做（没有「超时退技师」的人超时后看到的提示） */
export const VOID_LATE_HINT = '请当班管理层（值班经理及以上）在钟房退钟；或者走退项：在收银台打开这张手牌的账单，把这一项作废并写原因（要值班经理及以上确认），已经结账的开退款单';

/**
 * 退钟 / 取消派钟能不能做：有「超时退技师」或「作废与撤销」的随时可以；其他人只能退自己挂的，上钟后规定分钟内（与前台更正同一个时限），
 * 自己挂的还没上过钟的随时可以取消。店主 2026-12-04「按需求方」（FL6，房12）：时限从上钟算，不再按「这一笔挂了多久」；
 * 「只能退自己挂的」照旧（Codex 安全审查 21cc63d：别人挂的也能退等于绕过管理层更正，可以反复少收）。
 * firstStartedAt 是这张钟单连同它转来、换来的那几张里最早的上钟时刻（voidAnchor）：换技师、转钟以后回到「已派」重新计时，
 * 退的时限仍照客人最早上钟那一刻算，不能借转钟绕过超时退钟；转钟、换技师挂的明细照原来的挂账人，也不能借转钟退别人挂的
 */
export function assertCanVoidSession(actor: Actor, lines: { postedBy: number }[], firstStartedAt: string | null, rules: FrontdeskRules, now: Date) {
  if (can(actor, 'technician.voidLate') || can(actor, 'frontdesk.correct')) return;
  if (lines.some((l) => Number(l.postedBy) !== actor.id)) throw new AppError(403, 'VOID_LATE', `这张钟单不是你挂的账，不能直接退：${VOID_LATE_HINT}`);
  if (!firstStartedAt) return;
  const minutes = (now.getTime() - new Date(firstStartedAt).getTime()) / 60_000;
  if (minutes <= rules.selfVoidMinutes) return;
  throw new AppError(403, 'VOID_LATE', `这张钟单上钟已超过 ${rules.selfVoidMinutes} 分钟，不能直接退：${VOID_LATE_HINT}`);
}

/** 这张钟单连同转钟（transferred_from）、换工种（technician_session_changes）转来的前几张里，最早的上钟时刻；都没上过钟为 null */
export async function voidAnchor(tx: Tx, sessionId: number): Promise<string | null> {
  const [r] = await tx<{ startedAt: string | null }[]>`
    WITH RECURSIVE chain (id, started_at, depth) AS (
      SELECT id, started_at, 0 FROM technician_sessions WHERE id = ${sessionId}
      UNION ALL
      SELECT p.id, p.started_at, ch.depth + 1
      FROM chain ch
      JOIN technician_sessions cur ON cur.id = ch.id
      JOIN technician_sessions p ON p.id = coalesce(
        cur.transferred_from,
        (SELECT c.session_id FROM technician_session_changes c WHERE c.new_session_id = ch.id ORDER BY c.id LIMIT 1))
      WHERE ch.depth < 50
    )
    SELECT min(started_at) AS started_at FROM chain`;
  return r?.startedAt ?? null;
}

// ───────────────────────── 换项目：挂账时改钟单（attachSessions 调用） ─────────────────────────

/**
 * 同一位技师换项目：在挂新明细的事务里（来访、账单、技师队列都已锁好），把钟单改成新项目。
 * 只认一条新明细、同一位技师、同一位客人；钟单要还没结束
 */
export async function applyItemChange(
  tx: Tx,
  a: { sessionId: number; visitId: number; lines: SessionLine[]; perClock: (itemId: number) => number; actor: Actor; today: string; at: Date },
): Promise<number[]> {
  const [s] = await tx<{ id: number; sessionNo: string; technicianId: number; visitId: number; status: string }[]>`
    SELECT id, session_no, technician_id, visit_id, status FROM technician_sessions WHERE id = ${a.sessionId} AND store_id = ${currentStoreId()} FOR UPDATE`;
  if (!s) throw notFound('钟单不存在');
  const l = a.lines[0];
  if (a.lines.length !== 1 || !l || Number(s.visitId) !== a.visitId || Number(s.technicianId) !== l.technicianId) {
    throw conflict('SESSION_MISMATCH', '换项目的技师或客人与钟单不一致，请刷新后重试');
  }
  if (s.status !== 'waiting' && s.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${s.sessionNo} 已结束，不能再换项目`);
  await tx`
    UPDATE technician_sessions SET item_id = ${l.itemId}, clocks = ${l.quantity}, minutes = ${Math.max(1, a.perClock(l.itemId) * l.quantity)}
    WHERE id = ${s.id}`;
  return [s.id];
}

// ───────────────────────── 换项目 / 换工种 ─────────────────────────

export const ChangeItemInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  itemId: z.number('请选换成哪个项目').int().positive('请选换成哪个项目'),
  tier: z.enum(['standard', 'professional', 'premium']).optional(),
  quantity: z.number().int().min(1, '钟数至少为 1').max(9, '一次最多 9 个钟'),
  /** 换给的技师：不带是原技师（同一位技师换项目）；带了别人就是换工种 */
  technicianId: z.number().int().positive().optional(),
  callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟').optional(),
  /** 选填（店主 2026-12-04 FL6）：能换的都在时限内（上钟满时限的拒绝），不写记「未写原因」 */
  reason: optionalReason(100),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
  expectedTotal: positiveCents('本次合计'),
});

export async function changeSessionItem(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext) {
  const parsed = parse(ChangeItemInput, raw);
  const input = { ...parsed, reason: parsed.reason || NO_REASON };
  const { clientKey: key, ...payload } = parsed;
  const requestHash = hashRequest({ op: 'session_change', sessionId, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${sessionId} AND store_id = ${currentStoreId()}`;
  if (!peek) throw notFound('钟单不存在');
  const { PostInput, postChargesTx } = await loadBills();
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [Number(peek.visitId)])).get(Number(peek.visitId))!;
    assertOpen(visit);
    // 8.3.27 结账锁单：换项目作废原明细、挂新明细，锁着的先解锁
    assertBillUnlocked(visit);
    const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再换项目');
    const lines = await tx<{ id: number; name: string; quantity: number; amount: number }[]>`
      SELECT id, name, quantity, amount FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id FOR UPDATE`;
    await lockQueue(tx);
    const [old] = await tx<
      {
        id: number;
        sessionNo: string;
        technicianId: number;
        itemId: number;
        callType: CallType;
        status: string;
        startedAt: string | null;
        queueKeyBefore: string | null;
        spaceId: number | null;
        bookingId: number | null;
        tagCheck: boolean;
        tagCheckedAt: string | null;
      }[]
    >`
      SELECT id, session_no, technician_id, item_id, call_type, status, started_at, queue_key_before, space_id, booking_id, tag_check, tag_checked_at
      FROM technician_sessions WHERE id = ${sessionId} FOR UPDATE`;
    if (old!.status !== 'waiting' && old!.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${old!.sessionNo} 已结束，不能再换项目`);
    if (lines.length === 0) throw conflict('SESSION_NO_LINES', `钟单 ${old!.sessionNo} 没有有效的挂账，不能换项目（请刷新）`);
    const rules = await loadClockroomRules(tx);
    if (old!.status === 'serving' && old!.startedAt) {
      const minutes = Math.floor((at.getTime() - new Date(old!.startedAt).getTime()) / 60_000);
      if (minutes >= rules.changeItemMinutes) {
        throw unprocessable('CHANGE_TOO_LATE', `钟单 ${old!.sessionNo} 已上钟 ${minutes} 分钟，上钟满 ${rules.changeItemMinutes} 分钟不能换项目：要换请先退钟（超时退钟要当班管理层），再重新派`);
      }
    }
    const oldTech = Number(old!.technicianId);
    const newTech = input.technicianId ?? oldTech;
    const sameTech = newTech === oldTech;
    if (sameTech && input.itemId === Number(old!.itemId)) throw unprocessable('CHANGE_SAME', '换成的还是原来的项目，请选另一个项目');
    const [items] = await tx<{ fromName: string; toName: string }[]>`
      SELECT (SELECT name FROM service_items WHERE id = ${old!.itemId}) AS from_name, (SELECT name FROM service_items WHERE id = ${input.itemId}) AS to_name`;
    if (!items?.toName) throw notFound('换成的项目不存在，请刷新');
    const today = await businessDate(tx, deps, at);

    // 原来的明细作废（金额从账单里减掉）
    for (const l of lines) {
      await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${`换项目：${input.reason}`}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
    }
    const total = lines.reduce((n, l) => n + l.amount, 0);
    await tx`UPDATE bills SET amount_cents = amount_cents - ${total}, line_count = line_count - ${lines.length} WHERE id = ${visit.billId}`;

    const [techs] = await tx<{ fromLabel: string; toLabel: string }[]>`
      SELECT (SELECT tech_no || ' 号 ' || name FROM technicians WHERE id = ${oldTech}) AS from_label,
             (SELECT tech_no || ' 号 ' || name FROM technicians WHERE id = ${newTech}) AS to_label`;
    if (!techs?.toLabel) throw notFound('换给的技师不存在，请刷新');
    if (!sameTech) {
      // 换工种：原钟单收尾，原技师回到派这一钟之前的排位（不算被退钟）
      const serving = old!.status === 'serving';
      // 包房终端暂停计时（迁移 990）：还在暂停的，这一次暂停一并结束
      if (serving) await endPauseLocked(tx, Number(old!.id), ctx.actor, at, '换工种时结束');
      await tx`
        UPDATE technician_sessions SET status = ${serving ? 'rejected' : 'cancelled'}, ended_at = ${at}, ended_by = ${ctx.actor.id}, void_reason = ${`换工种：${input.reason}`}
        WHERE id = ${old!.id}`;
      const st = (await statusMap(tx, today)).get(oldTech) ?? offStatus;
      if (st.state !== 'off' && old!.queueKeyBefore) await writeStatus(tx, oldTech, today, { ...st, queueKey: new Date(old!.queueKeyBefore) }, ctx.actor.id, at);
      await logEvent(tx, {
        technicianId: oldTech,
        sessionId: old!.id,
        kind: 'change',
        detail: { item: items.toName, to: techs.toLabel, reason: input.reason },
        staffId: ctx.actor.id,
        businessDate: today,
        at,
      });
      // 技师 12.02：原技师整班下班时记了「下钟后下牌」的，手上的钟都结束了就下牌（下钟即离店）
      const gone = await signOutIfDone(tx, oldTech, today, ctx.actor, at);
      if (serving) await locateSessionEnd(tx, [{ id: old!.id, technicianId: oldTech, spaceId: old!.spaceId, signedOut: gone }], { at, staffId: ctx.actor.id });
      else if (gone) await locateSignOut(tx, oldTech, { at, staffId: ctx.actor.id });
    }

    const post = parse(PostInput, {
      clientKey: key,
      lines: [{ itemId: input.itemId, quantity: input.quantity, tier: input.tier, technicianId: newTech, callType: input.callType ?? old!.callType }],
      expectedTotal: input.expectedTotal,
    });
    const posted = await postChargesTx(tx, deps, visit.id, post, { key, requestHash, backfill: null }, ctx, {
      session: sameTech
        ? { changeId: old!.id }
        : {
            dispatch: {
              // 店主 2026-12-04「按需求方」（FL6，房12）：换了技师的回到「已派」，新技师到房（或钟房点上钟）重新计时
              startNow: false,
              skipReason: input.skipReason,
              spaceId: old!.spaceId ?? undefined,
              bookingId: old!.bookingId ?? undefined,
              excludeId: oldTech,
              // 8.2.37：房态派的钟（要到房核对），换了技师的新技师到房照样要核对，核对通过才开始计时
              ...(old!.tagCheck ? { tagCheck: true } : {}),
            },
          },
    });
    const [line] = await tx<{ sessionId: number }[]>`SELECT session_id FROM bill_lines WHERE id = ${posted.lines[0]!.lineId}`;
    const newSessionId = sameTech ? null : Number(line!.sessionId);
    await tx`
      INSERT INTO technician_session_changes (session_id, new_session_id, kind, from_item_id, to_item_id, reason, created_by, created_at)
      VALUES (${old!.id}, ${newSessionId}, ${sameTech ? 'item' : 'technician'}, ${old!.itemId}, ${input.itemId}, ${input.reason}, ${ctx.actor.id}, ${at})`;
    if (sameTech) {
      await logEvent(tx, {
        technicianId: oldTech,
        sessionId: old!.id,
        kind: 'change',
        detail: { from: items.fromName, item: items.toName, reason: input.reason },
        staffId: ctx.actor.id,
        businessDate: today,
        at,
      });
    }
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'clock_change',
      targetType: 'visit',
      targetId: visit.id,
      detail: {
        visitNo: visit.visitNo,
        sessionNo: old!.sessionNo,
        kind: sameTech ? 'item' : 'technician',
        from: `${items.fromName}（${techs.fromLabel}）`,
        to: `${items.toName} × ${input.quantity}（${techs.toLabel}）`,
        voided: total,
        posted: posted.total,
        reason: input.reason,
      },
      ip: ctx.ip,
      businessDate: today,
    });
    return visit.id;
  });
  return clockroomBoard(deps.sql, deps);
}

/**
 * 钟单挂了不同项目时（房态中心加钟另选项目，PC27）按有效明细各自项目的时长合计；只挂过钟单本身那个项目的返回 null（照原来的算法）。
 * 「挂过」连已作废的明细一起看：作废了另选的那一行以后，剩下的也要按项目时长重算，不能再按平均每钟（Codex 审查 9101d88）。
 */
export async function mixedSessionMinutes(tx: Tx, sessionId: number, itemId: number): Promise<number | null> {
  const [mixed] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM bill_lines WHERE session_id = ${sessionId} AND item_id IS DISTINCT FROM ${itemId}`;
  if (!mixed || mixed.n === 0) return null;
  const rules = await loadClockroomRules(tx);
  const [r] = await tx<{ minutes: number }[]>`
    SELECT coalesce(sum(l.quantity * coalesce(i.duration_minutes, ${rules.defaultMinutes})), 0)::int AS minutes
    FROM bill_lines l LEFT JOIN service_items i ON i.id = l.item_id
    WHERE l.session_id = ${sessionId} AND l.status = 'active'`;
  return r!.minutes;
}
