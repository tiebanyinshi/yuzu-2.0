// 转钟（8.0.8，B05）：从 clockroom.ts 拆出来（技师板块第 3 批，那个文件到 1500 行了），并把锁住以后的那一段（transferLockedTx）
// 给接单超时自动改派（clockroom-mobile-timeout.ts）共用：两条路都是 来访 → 账单 → 原明细（id 升序）→ 技师队列 → 原钟单 → 房间（共享锁）
// → 技师状态 → 技师预约咨询锁，同一个顺序。

import { z } from 'zod';
import { CALL_TYPES, technicianText, type CallType, type Technician } from '@shared/technicians';
import type { PriceTier } from '@shared/catalog';
import type { Tx } from '../db';
import { writeAudit } from '../lib/audit';
import type { Actor, Deps, OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { parse } from '../lib/validate';
import { assertBillUnlocked, assertOpen, businessDate, hashRequest, lockVisits, runIdempotent, saveKey } from './frontdesk';

/** 锁住的来访（frontdesk 的 lockVisits 给的那一行） */
export type LockedVisit = Awaited<ReturnType<typeof lockVisits>> extends Map<number, infer V> ? V : never;
import { assertSessionRoom, attachSessions, checkTechnicianForLine, clockroomBoard, lockQueue, lockSession, logEvent, syncSessionAfterVoid } from './clockroom';
import { mixedSessionMinutes } from './clockroom-change';
import { locateSession } from './locations';

const lineTier = (tier: PriceTier | null): PriceTier => tier ?? 'standard';

/** 钟单上还有效的明细（已锁）：转钟作废它们、给新技师照抄 */
export interface TransferLine {
  id: number;
  itemId: number;
  name: string;
  tier: PriceTier | null;
  unitPrice: number;
  quantity: number;
  amount: number;
  postedBy: number;
  postedAt: string;
  businessDate: string;
  clockExtension: boolean;
  plannedMinutes: number | null;
  clockExtendMode: string | null;
}

/** 按 id 升序锁住这张钟单上有效的明细（调用方已经锁了来访、账单） */
export async function lockTransferLines(tx: Tx, sessionId: number): Promise<TransferLine[]> {
  return tx<TransferLine[]>`
    SELECT id, item_id, name, tier, unit_price, quantity, amount, posted_by, posted_at, business_date, clock_extension, planned_minutes, clock_extend_mode
    FROM bill_lines WHERE session_id = ${sessionId} AND status = 'active' ORDER BY id FOR UPDATE`;
}

export const TransferInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  technicianId: z.number().int().positive(),
  callType: z.enum(CALL_TYPES, '上钟方式应为轮钟、点钟或扩钟'),
  reason: z.string().trim().min(2, '请填写转钟原因（至少 2 个字）').max(100, '原因最多 100 字'),
  skipReason: z.string().trim().max(100, '原因最多 100 字').optional(),
});

/**
 * 转钟（8.0.8，B05）：待上钟、上钟中的钟单转给另一位技师，一个事务里：原钟单的明细作废（原因「转钟：…」）、
 * 给新技师挂同项目同价格档同钟数的明细（金额不变）、建新钟单（回到「已派」、房间照旧，新技师上钟时重新计时：店主 2026-12-04 FL6），原技师按退钟 / 取消派钟的规则回到原位。
 * 带操作编号（新明细的挂账编号），超时重提返回原结果；同一张钟单只能转出一次（部分唯一索引兜底）。
 * 锁：来访 → 账单 → 原明细（id 升序）→ 技师队列 → 原钟单 → 房间（共享锁）→ 技师状态 → 技师预约咨询锁。
 */
export async function transferSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext, roomSwap?: { spaceId: number; minutes: number }) {
  const input = parse(TransferInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ sessionId, ...payload });
  const [peek] = await deps.sql<{ visitId: number }[]>`SELECT visit_id FROM technician_sessions WHERE id = ${sessionId}`;
  if (!peek) throw notFound('钟单不存在');
  await runIdempotent(deps, { key, opType: 'bill_post', requestHash }, async (tx) => {
    const at = ctx.at ?? new Date();
    const visit = (await lockVisits(tx, [peek.visitId])).get(peek.visitId)!;
    assertOpen(visit);
    // 8.3.27 结账锁单：转钟作废原明细、挂新明细，锁着的先解锁
    assertBillUnlocked(visit);
    const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
    if (bill!.status !== 'open') throw conflict('BILL_CLOSED', '账单已结束，不能再转钟');
    const [cur] = await tx<{ status: string; sessionNo: string; technicianId: number }[]>`
      SELECT status, session_no, technician_id FROM technician_sessions WHERE id = ${sessionId}`;
    if (cur!.status !== 'waiting' && cur!.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${cur!.sessionNo} 已结束，不能再转钟`);
    if (Number(cur!.technicianId) === input.technicianId) throw unprocessable('TRANSFER_SAME', '转给的是同一位技师，请换一位');
    const lines = await lockTransferLines(tx, sessionId);
    if (lines.length === 0) throw conflict('SESSION_NO_LINES', `钟单 ${cur!.sessionNo} 没有有效的挂账，不能转钟（请刷新）`);
    const t = await checkTechnicianForLine(tx, { itemId: Number(lines[0]!.itemId), tier: lines[0]!.tier, name: lines[0]!.name }, input.technicianId);
    for (const l of lines.slice(1)) await checkTechnicianForLine(tx, { itemId: Number(l.itemId), tier: l.tier, name: l.name }, input.technicianId);
    await transferLockedTx(tx, deps, { visit, sessionId, lines, t, callType: input.callType, reason: input.reason, skipReason: input.skipReason, roomSwap, key, actor: ctx.actor, ip: ctx.ip, at });
    await saveKey(tx, key, 'bill_post', requestHash, visit.id, ctx.actor.id);
    return visit.id;
  });
  return clockroomBoard(deps.sql, deps);
}

/**
 * 转钟锁住以后的那一段（来访、账单、原明细已经锁了，t 已按明细核对过能做）：作废原明细 → 技师队列 → 原钟单收尾 → 给新技师建钟单（叫号）
 * → 照抄明细 → 钟房日志与审计。返回新钟单编号。auto 是系统自己转的（接单超时自动改派），记进两边的钟房日志
 */
export async function transferLockedTx(
  tx: Tx,
  deps: Deps,
  a: {
    visit: LockedVisit;
    sessionId: number;
    lines: TransferLine[];
    t: Technician;
    callType: CallType;
    reason: string;
    skipReason?: string;
    key: string;
    actor: Actor;
    ip?: string;
    at: Date;
    auto?: string;
    roomSwap?: { spaceId: number; minutes: number };
  },
): Promise<number> {
  const { visit, sessionId, lines, t, at } = a;
  const text = `转钟：${a.reason}`;
  // 挂了不同项目的钟单（2026-12-15 以前房态中心加钟能另选项目，PC27；留下的旧钟单照旧）：新钟单照各项目的时长合计，预约冲突也按它查（Codex 审查 9101d88）
  const [sessItem] = await tx<{ itemId: number }[]>`SELECT item_id FROM technician_sessions WHERE id = ${sessionId}`;
  const mixedMinutes = await mixedSessionMinutes(tx, sessionId, Number(sessItem!.itemId));
  for (const l of lines) {
    await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${text}, voided_by = ${a.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
  }
  // 原钟单收尾（技师队列锁在这里拿）：明细都作废了，按退钟（在钟上）/ 取消派钟（还没上钟）的规则让原技师回到原位
  await lockQueue(tx);
  const old = (await lockSession(tx, sessionId))!;
  if (a.roomSwap) {
    assertSessionRoom(old, a.roomSwap.spaceId);
    if (a.roomSwap.minutes <= 0) throw unprocessable('SWAP_OFF', '门店已关闭换技师');
    if (old.status === 'serving' && old.startedAt && at.getTime() - new Date(old.startedAt).getTime() > a.roomSwap.minutes * 60000)
      throw unprocessable('SWAP_TOO_LATE', `已超过换技师时限（${a.roomSwap.minutes} 分钟），不能更换`);
  }
  // 钟单不锁来访、账单（上钟、下钟只锁技师队列与钟单）：锁住以后再核对一次还没结束，结束了整笔回滚
  if (old.status !== 'waiting' && old.status !== 'serving') throw conflict('SESSION_CLOSED', `钟单 ${old.sessionNo} 刚刚已经结束，不能再转钟`);
  await syncSessionAfterVoid(tx, deps, sessionId, text, a.actor, at);
  const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE id = ${visit.tagId}`;
  const date = await businessDate(tx, deps, at);
  const quantity = lines.reduce((n, l) => n + l.quantity, 0);
  const [newId] = await attachSessions(tx, deps, {
    visitId: visit.id,
    tagCode: tag!.code,
    lines: [{ itemId: Number(old.itemId), quantity, technicianId: t.id, callType: a.callType }],
    date,
    at,
    actor: a.actor,
    options: {
      dispatch: {
        // 店主 2026-12-04「按需求方」（FL6，房12；与店主 11-28「从新技师上钟重新计时」一致）：换完回到「已派」，
        // 新技师到房（房态派的要核对手牌）或钟房点上钟时重新计时，不再接着原来的计时
        startNow: false,
        skipReason: a.skipReason,
        spaceId: old.spaceId ?? undefined,
        bookingId: old.bookingId ?? undefined,
        fixedTier: lineTier(lines[0]!.tier),
        excludeId: Number(old.technicianId),
        // 8.2.37：房态派的钟（要到房核对），换了技师的新技师到房照样要核对，核对通过才开始计时
        ...(old.tagCheck ? { tagCheck: true } : {}),
        itemChecked: true, // 需求 4：同一个项目换技师，进房时核对过
        ...(mixedMinutes !== null ? { minutes: mixedMinutes } : {}),
      },
    },
  });
  await tx`UPDATE technician_sessions SET transferred_from = ${sessionId} WHERE id = ${newId!}`;
  // 新明细照原来的挂账人、挂账时间与营业日（只换技师）：转钟不受「本人 15 分钟内」的限制，但之后作废新明细、新钟单
  // 照旧按原来那一笔的挂账人与时间核对，不能借转钟绕过更正权限（Codex 审查 9470097）。
  // 加单钟（半个项目）那一行的计划时长与加钟方式也照抄：不抄的话转过去的钟单作废这一行、再转一次都按整钟的时长算（2026-12-15）
  for (const l of lines) {
    await tx`
      INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at,
                              technician_id, call_type, session_id, clock_extension, tech_star, planned_minutes, clock_extend_mode)
      VALUES (${visit.billId}, 'therapist', ${l.itemId}, ${l.tier}, ${l.name}, ${l.unitPrice}, ${l.quantity}, ${l.amount}, ${a.key}, ${l.businessDate},
              ${l.postedBy}, ${l.postedAt}, ${t.id}, ${a.callType}, ${newId!}, ${l.clockExtension}, ${t.star}, ${l.plannedMinutes}, ${l.clockExtendMode})`;
  }
  const [from] = await tx<{ techNo: string; name: string }[]>`SELECT tech_no, name FROM technicians WHERE id = ${old.technicianId}`;
  const [news] = await tx<{ sessionNo: string }[]>`SELECT session_no FROM technician_sessions WHERE id = ${newId!}`;
  await logEvent(tx, {
    technicianId: old.technicianId,
    sessionId,
    kind: 'transfer',
    detail: { to: `${t.techNo} 号 ${t.name}`, reason: a.reason, sessionNo: news!.sessionNo, ...(a.auto ? { auto: a.auto } : {}) },
    staffId: a.actor.id,
    businessDate: date,
    at,
  });
  await logEvent(tx, {
    technicianId: t.id,
    sessionId: newId!,
    kind: 'transfer',
    detail: { from: `${from!.techNo} 号 ${from!.name}`, reason: a.reason, sessionNo: old.sessionNo, ...(a.auto ? { auto: a.auto } : {}) },
    staffId: a.actor.id,
    businessDate: date,
    at,
  });
  const amount = lines.reduce((n, l) => n + l.amount, 0);
  await writeAudit(tx, {
    staffId: a.actor.id,
    action: 'clock_transfer',
    targetType: 'visit',
    targetId: visit.id,
    detail: {
      visitNo: visit.visitNo,
      from: `${from!.techNo} 号 ${from!.name}`,
      to: technicianText({ ...t, callType: a.callType }),
      sessions: [old.sessionNo, news!.sessionNo],
      quantity,
      amount,
      reason: a.reason,
    },
    ip: a.ip,
    businessDate: date,
  });
  // 实时位置：新技师马上上钟的到钟单的房间（原技师回休息区已在原钟单收尾时记）
  await locateSession(tx, newId!, 'session_start', { at, staffId: a.actor.id });
  return newId!;
}
