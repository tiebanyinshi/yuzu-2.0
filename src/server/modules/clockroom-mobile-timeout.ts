// 康美部开房派单 → 汤崎 OA 技师手机端接钟与超时处理（2026-12-15《技师需求开发》需求 3，迁移 686–687；
// 技师板块第 3 批 2026-12-16，docs/TECH_1216.md 第 3.2 节，JF3–JF5）：
//   1. 派单触发（armMobileDispatchTx）：带房间且待上钟的派单，若技师已关联员工账号且技师手机端开启，
//      记 mobile_dispatch_status = 'pending'、mobile_accept_deadline = at + 接单时限（后台「钟房提醒」，默认 5 分钟），并写同步流水与通知；
//   2. 接单超时（sweepMobileDispatchTimeouts 分支 A）：到期仍为 waiting + pending 时置 expired、记 mobile_expired_at，原技师排到队尾、写钟房日志（to_end）。
//      轮钟单且设置为「自动改派」（默认）：同一笔事务里转给同工种排第一的空闲技师（pickReassignTarget）并叫号，钟房日志记改派原因、经办「系统」；
//      没人可派：钟单留在原技师名下待接（照改之前），钟房日志记「缺技师」、提醒钟房。点钟、扩钟（call 钟）是客人指定的，不改派、只提醒钟房；
//   3. 起钟超时（分支 B）：接单后到期没在对应终端起钟（mobile_start_deadline）记 mobile_start_overdue_at；没开手机端的钟单按「叫号 → 到房」
//      算起钟时限（JF5）。超时写一次钟房日志（call，auto = mobile_start_overdue / start_overdue）并提醒钟房，之后每隔几分钟再提醒，最多几次（start_overdue_repeat）。
// 锁顺序（docs/LOCKING.md 第 12 节）：每张独立事务。自动改派与转钟同一个顺序：来访 → 账单 → 原明细（id 升序）→ 技师队列 → 原钟单 → …；
// 只提醒的照旧：技师队列 → 钟单（FOR UPDATE）。在锁里重读状态与有没有处理过，同一张钟单不会被处理两次（转钟另有「只能转出一次」的唯一索引兜底）。

import { randomUUID } from 'node:crypto';
import { maskTag } from '@shared/room-terminal';
import { spaceLabel } from '@shared/spaces';
import { CALL_TYPE_LABELS, type CallType, type Technician } from '@shared/technicians';
import { START_OVERDUE_FIRST, type ClockroomAlerts } from '@shared/clockroom-alerts';
import type { Sql, Tx } from '../db';
import type { Actor, Deps } from '../lib/context';
import { currentStoreId, forEachStore } from '../lib/store-context';
import { eachIsolated } from '../lib/throttle';
import { AppError } from '../lib/errors';
import { withTx } from '../lib/tx';
import { businessDate, lockVisits } from './frontdesk';
import { checkTechnicianForLine, lockQueue, logEvent, offStatus, statusMap, writeStatus } from './clockroom';
import { queueOrderSharing } from './clockroom-order';
import { lockTransferLines, transferLockedTx, type LockedVisit, type TransferLine } from './clockroom-transfer';
import { loadClockroomAlerts } from './clockroom-alerts';
import { bookedTechnicianIds } from './booking-guard';
import { loadTechnicians } from './technicians';
import { notify } from './oa';
import { loadTechMobileSettings, storeRecipientsFor } from './tech-mobile';

/** 派单后挂上手机端接单倒计时（在 attachSessions 同一事务里调用，不额外加锁） */
export async function armMobileDispatchTx(
  tx: Tx,
  args: {
    sessionId: number;
    sessionNo: string;
    technicianId: number;
    itemName: string;
    clocks: number;
    callType: CallType;
    tagCode: string;
    roomLabel: string;
    staffId: number;
    at: Date;
  },
): Promise<boolean> {
  const settings = await loadTechMobileSettings(tx);
  if (!settings.enabled || !settings.dispatchAcceptEnabled) return false;
  const [tech] = await tx<{ id: number; storeId: number; staffId: number | null; techNo: string; name: string }[]>`
    SELECT id, store_id, staff_id, tech_no, name FROM technicians WHERE id = ${args.technicianId} AND active`;
  if (!tech || tech.staffId === null) return false;
  const { acceptMinutes } = await loadClockroomAlerts(tx);
  const deadline = new Date(args.at.getTime() + acceptMinutes * 60_000);
  await tx`
    UPDATE technician_sessions
    SET mobile_dispatch_status = 'pending',
        mobile_accept_deadline = ${deadline}
    WHERE id = ${args.sessionId}`;
  const maskedTag = maskTag(args.tagCode);
  const summary = `派单待接钟：${args.roomLabel} · ${args.itemName} × ${args.clocks}（${CALL_TYPE_LABELS[args.callType]} · 手牌 ${maskedTag}），请 ${acceptMinutes} 分钟内在手机端接钟`;
  await tx`
    INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
    VALUES (${tech.storeId}, ${tech.id}, 'dispatch', 'clockroom', 'mobile', ${args.sessionNo.slice(0, 40)}, ${summary.slice(0, 300)}, ${args.staffId})`;
  if (settings.notifyOnDispatch) {
    await notify(tx, [Number(tech.staffId)], {
      kind: 'system',
      title: `新派单待接钟：${args.roomLabel} · ${args.itemName}`,
      body: `手牌 ${maskedTag} · ${args.itemName} × ${args.clocks}（${CALL_TYPE_LABELS[args.callType]}），请 ${acceptMinutes} 分钟内在汤崎 OA 手机端接钟，超时${args.callType === 'rotation' ? '将改派给下一位并' : '将'}自动倒牌。`,
      link: '/pages/tech-mobile/index',
      ref: { type: 'tech_dispatch_pending', id: args.sessionId },
    });
  }
  return true;
}

type DueRow = { id: number; createdBy: number };

/** 系统自动处理时的经办人：照改之前，记这张钟单的派单人（钟房日志另记 operator = 系统） */
async function dispatcherActor(tx: Tx, staffId: number): Promise<Actor> {
  const [s] = await tx<{ username: string; displayName: string }[]>`SELECT username, display_name FROM staff WHERE id = ${staffId}`;
  return { id: staffId, username: s?.username ?? '', displayName: s?.displayName ?? '', role: 'clerk', duties: [], mustChangePassword: false, permissions: [] };
}

interface LockedDue {
  id: number;
  storeId: number;
  sessionNo: string;
  technicianId: number;
  visitId: number;
  callType: CallType;
  minutes: number;
  status: string;
  mobileDispatchStatus: string | null;
  mobileAcceptDeadline: Date | string | null;
  visitOpen: boolean;
  memberId: number | null;
  staffId: number | null;
  techNo: string;
  techName: string;
  itemName: string;
  tagCode: string;
  spaceCode: string | null;
  spaceName: string | null;
}

/**
 * 接单超时改派给谁（JF3）：第 4 批（JF1）起按总队的先后，找和原技师有共同工种（主或兼做）的在岗技师——与派轮钟核对
 * 「排在前面的人」同一个口径（clockroom-order.ts 的 queueOrderSharing），从前往后，第一位不在钟上（派了没上的也算在忙）、没停牌、挂了牌、没记「下钟后下牌」、
 * 这一钟的时段没有别的客人的预约、能做这张钟单上每一条明细（项目与价格档）的。找不到返回 null。在技师队列锁里调用
 */
export async function pickReassignTarget(
  tx: Tx,
  s: Pick<LockedDue, 'id' | 'technicianId' | 'minutes' | 'memberId' | 'visitId'>,
  lines: TransferLine[],
  today: string,
  at: Date,
): Promise<Technician | null> {
  const statuses = await statusMap(tx, today);
  const techs = await loadTechnicians(tx);
  const order = queueOrderSharing(statuses, techs, Number(s.technicianId)).filter((id) => id !== Number(s.technicianId) && techs.has(id));
  if (order.length === 0) return null;
  const busy = new Set(
    (
      await tx<{ technicianId: number }[]>`
        SELECT DISTINCT s.technician_id FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
        WHERE s.status IN ('waiting', 'serving') AND v.status = 'open' AND v.store_id = ${currentStoreId()}`
    ).map((r) => Number(r.technicianId)),
  );
  const free = order.filter((id) => {
    const t = techs.get(id)!;
    return !busy.has(id) && !t.suspendedAt && t.listed && !statuses.get(id)?.offAfter;
  });
  const booked = await bookedTechnicianIds(tx, { technicianIds: free, from: at.getTime(), to: at.getTime() + Number(s.minutes) * 60_000, visitId: Number(s.visitId), memberId: s.memberId });
  for (const id of free) {
    if (booked.has(id)) continue;
    try {
      let t: Technician | null = null;
      for (const l of lines) t = await checkTechnicianForLine(tx, { itemId: Number(l.itemId), tier: l.tier, name: l.name }, id);
      if (t) return t;
    } catch (e) {
      // 做不了这个项目、价格档对不上的：看下一位（只读的核对，没写东西，不用撤）
      if (e instanceof AppError) continue;
      throw e;
    }
  }
  return null;
}

const roomOf = (s: Pick<LockedDue, 'spaceCode' | 'spaceName'>) => (s.spaceCode ? spaceLabel(s.spaceCode, s.spaceName ?? '') : '');
const whereText = (s: Pick<LockedDue, 'spaceCode' | 'spaceName' | 'tagCode' | 'itemName'>, masked = false) => {
  const room = roomOf(s);
  const tag = masked ? maskTag(s.tagCode) : s.tagCode;
  return room ? `（${room} · 手牌 ${tag} · ${s.itemName}）` : `（手牌 ${tag} · ${s.itemName}）`;
};

type AcceptOutcome = 'none' | 'expired' | 'reassigned';

async function handleAcceptTimeout(deps: Pick<Deps, 'sql' | 'config'>, d: DueRow, now: Date, alerts: ClockroomAlerts): Promise<AcceptOutcome> {
  const [peek] = await deps.sql<{ visitId: number; callType: CallType }[]>`SELECT visit_id, call_type FROM technician_sessions WHERE id = ${d.id}`;
  if (!peek) return 'none';
  const wantReassign = alerts.rotationAcceptTimeout === 'reassign' && peek.callType === 'rotation';
  return withTx(deps.sql, async (tx) => {
    // 要改派的照转钟的顺序先锁来访 → 账单 → 原明细，再拿技师队列
    let visit: LockedVisit | undefined;
    let lines: TransferLine[] = [];
    let billOpen = false;
    if (wantReassign) {
      visit = (await lockVisits(tx, [Number(peek.visitId)])).get(Number(peek.visitId));
      if (visit) {
        const [bill] = await tx<{ status: string }[]>`SELECT status FROM bills WHERE id = ${visit.billId} FOR UPDATE`;
        billOpen = bill?.status === 'open';
        lines = await lockTransferLines(tx, d.id);
      }
    }
    await lockQueue(tx);
    const [s] = await tx<LockedDue[]>`
      SELECT s.id, s.store_id, s.session_no, s.technician_id, s.visit_id, s.call_type, s.minutes, s.status, s.mobile_dispatch_status, s.mobile_accept_deadline,
             (v.status = 'open') AS visit_open, v.member_id, t.staff_id, t.tech_no, t.name AS tech_name,
             i.name AS item_name, h.code AS tag_code, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name
      FROM technician_sessions s
      JOIN visits v ON v.id = s.visit_id
      JOIN hand_tags h ON h.id = v.tag_id
      JOIN technicians t ON t.id = s.technician_id
      JOIN service_items i ON i.id = s.item_id
      LEFT JOIN spaces sp ON sp.id = s.space_id
      WHERE s.id = ${d.id} AND s.store_id = ${currentStoreId()} FOR UPDATE OF s`;
    // 在锁里再核对：还在等接单、到期了（技师刚接了、钟房刚转走、上一轮已处理过的都不动）
    if (!s || !s.visitOpen || s.status !== 'waiting' || s.mobileDispatchStatus !== 'pending' || !s.mobileAcceptDeadline) return 'none';
    if (new Date(s.mobileAcceptDeadline).getTime() > now.getTime()) return 'none';

    const today = await businessDate(tx, deps as Deps, now);
    const staffId = Number(d.createdBy);
    const where = whereText(s);
    const whereMasked = whereText(s, true);
    const old = `${s.techNo} 号 ${s.techName}`;
    await tx`UPDATE technician_sessions SET mobile_dispatch_status = 'expired', mobile_expired_at = ${now} WHERE id = ${s.id}`;

    // 轮钟单：改派给同工种排第一的空闲技师（同一笔事务；中途出错整笔回滚，下一分钟照样扫到）
    const canTransfer = wantReassign && s.callType === 'rotation' && visit !== undefined && billOpen && !visit.billLockedAt && visit.status === 'open' && lines.length > 0;
    const target = canTransfer ? await pickReassignTarget(tx, s, lines, today, now) : null;
    let newSessionId: number | null = null;
    if (target) {
      newSessionId = await transferLockedTx(tx, deps as Deps, {
        visit: visit!,
        sessionId: Number(s.id),
        lines,
        t: target,
        callType: 'rotation',
        reason: `接单超时自动改派：${old}满 ${alerts.acceptMinutes} 分钟没接单`,
        skipReason: '接单超时自动改派',
        key: randomUUID(),
        actor: await dispatcherActor(tx, staffId),
        at: now,
        auto: 'accept_timeout_reassign',
      });
    }

    // 原技师排到队尾（照改之前；改派时转钟先让他回了原位，这里再排到队尾）
    const statuses = await statusMap(tx, today);
    const st = statuses.get(Number(s.technicianId)) ?? offStatus;
    if (st.state === 'on') await writeStatus(tx, Number(s.technicianId), today, { ...st, queueKey: now }, staffId, now);
    const to = target ? `${target.techNo} 号 ${target.name}` : '';
    const shortage = wantReassign && s.callType === 'rotation' && !target;
    const formatAcceptReason = (w: string) =>
      target
        ? `手机端派单满 ${alerts.acceptMinutes} 分钟未接单，系统已改派给 ${to}并排到队尾${w}`
        : shortage
          ? `手机端派单满 ${alerts.acceptMinutes} 分钟未接单，系统自动倒牌；没有空闲的同工种技师可改派（缺技师），钟单仍在原技师名下${w}`
          : s.callType === 'rotation'
            ? `手机端派单满 ${alerts.acceptMinutes} 分钟未接单，系统自动倒牌${w}`
            : `手机端派单满 ${alerts.acceptMinutes} 分钟未接单（${CALL_TYPE_LABELS[s.callType]}是客人指定的，不改派），系统自动倒牌，请钟房处理${w}`;
    const reason = formatAcceptReason(where);
    const mobileReason = formatAcceptReason(whereMasked);
    const room = roomOf(s);
    await logEvent(tx, {
      technicianId: Number(s.technicianId),
      sessionId: Number(s.id),
      kind: 'to_end',
      detail: {
        auto: 'mobile_accept_timeout',
        operator: '系统',
        reason,
        callType: s.callType,
        ...(room ? { room } : {}),
        tag: s.tagCode,
        item: s.itemName,
        ...(target ? { reassignedTo: to, newSessionId } : {}),
        ...(shortage ? { shortage: true } : {}),
      },
      staffId,
      businessDate: today,
      at: now,
    });
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${Number(s.storeId)}, ${Number(s.technicianId)}, 'dispatch', 'system', 'clockroom', ${s.sessionNo.slice(0, 40)}, ${mobileReason.slice(0, 300)}, ${staffId})`;
    if (s.staffId !== null) {
      await notify(tx, [Number(s.staffId)], {
        kind: 'system',
        title: target ? `派单超时已改派：${s.itemName}` : `派单超时已自动倒牌：${s.itemName}`,
        body: `你在 ${alerts.acceptMinutes} 分钟内未在手机端接钟（${room ? `${room} · ` : ''}手牌 ${maskTag(s.tagCode)}），${target ? '这一钟已改派给别的技师，' : ''}系统已自动将你的排位倒至队尾。`,
        link: '/pages/tech-mobile/index',
        ref: { type: 'tech_dispatch_expired', id: Number(s.id) },
      });
    }
    // 提醒钟房：改派了（谁换谁）、缺技师、点钟扩钟超时（只提醒）
    const recipients = await storeRecipientsFor(tx, Number(s.storeId), 'technician.dispatch');
    if (recipients.length) {
      await notify(tx, recipients, {
        kind: 'system',
        title: target ? `${s.techNo} 号超时没接，改派 ${to}` : shortage ? `${s.techNo} 号超时没接，缺技师` : `${s.techNo} 号超时没接（${CALL_TYPE_LABELS[s.callType]}）`,
        body: reason,
        link: '/crm/clockroom',
        ref: { type: target ? 'tech_dispatch_reassigned' : 'tech_dispatch_expired_clockroom', id: Number(s.id) },
      });
    }
    return target ? 'reassigned' : 'expired';
  });
}

// ───────────────────────── 起钟超时（JF4、JF5） ─────────────────────────

const START_OVERDUE_ALL = [...START_OVERDUE_FIRST, 'start_overdue_repeat'];

interface StartRow {
  id: number;
  storeId: number;
  sessionNo: string;
  technicianId: number;
  status: string;
  mobileDispatchStatus: string | null;
  mobileStartDeadline: Date | string | null;
  mobileStartOverdueAt: Date | string | null;
  tagCheckedAt: Date | string | null;
  visitOpen: boolean;
  techNo: string;
  techName: string;
  itemName: string;
  tagCode: string;
  spaceCode: string | null;
  spaceName: string | null;
  /** 没开手机端的：起钟时限从哪一刻算（叫号 / 派钟、手上前一钟下钟里最晚的） */
  calledFrom: Date | string;
  /** 已经提醒过几次（首次 + 再提醒）、最后一次的时刻 */
  alerts: number;
  lastAlertAt: Date | string | null;
}

/** 锁住钟单一行，连同起钟时限要用的几样（在技师队列锁之后） */
async function lockStartRow(tx: Tx, id: number): Promise<StartRow | undefined> {
  const [s] = await tx<StartRow[]>`
    SELECT s.id, s.store_id, s.session_no, s.technician_id, s.status, s.mobile_dispatch_status, s.mobile_start_deadline, s.mobile_start_overdue_at, s.tag_checked_at,
           (v.status = 'open') AS visit_open, t.tech_no, t.name AS tech_name,
           i.name AS item_name, h.code AS tag_code, coalesce(sp.bed_no, sp.code) AS space_code, sp.display_name AS space_name,
           greatest(s.created_at,
                    (SELECT max(c.created_at) FROM technician_calls c WHERE c.session_id = s.id),
                    (SELECT max(o.ended_at) FROM technician_sessions o WHERE o.technician_id = s.technician_id AND o.id <> s.id AND o.ended_at > s.created_at)) AS called_from,
           (SELECT count(*)::int FROM technician_events e WHERE e.session_id = s.id AND e.kind = 'call' AND e.detail->>'auto' IN ${tx(START_OVERDUE_ALL)}) AS alerts,
           (SELECT max(e.created_at) FROM technician_events e WHERE e.session_id = s.id AND e.kind = 'call' AND e.detail->>'auto' IN ${tx(START_OVERDUE_ALL)}) AS last_alert_at
    FROM technician_sessions s
    JOIN visits v ON v.id = s.visit_id
    JOIN hand_tags h ON h.id = v.tag_id
    JOIN technicians t ON t.id = s.technician_id
    JOIN service_items i ON i.id = s.item_id
    LEFT JOIN spaces sp ON sp.id = s.space_id
    WHERE s.id = ${id} AND s.store_id = ${currentStoreId()} FOR UPDATE OF s`;
  return s;
}

/** 这位技师手上有没有正在上的钟（排在后面等他做完的钟单不算起钟超时） */
const technicianServing = async (tx: Tx, technicianId: number) =>
  (
    await tx<{ n: number }[]>`
      SELECT count(*)::int AS n FROM technician_sessions s JOIN visits v ON v.id = s.visit_id
      WHERE s.technician_id = ${technicianId} AND s.status = 'serving' AND v.status = 'open'`
  )[0]!.n > 0;

type StartOutcome = 'none' | 'first' | 'repeat';

async function handleStartOverdue(deps: Pick<Deps, 'sql' | 'config'>, d: DueRow, now: Date, alerts: ClockroomAlerts): Promise<StartOutcome> {
  return withTx(deps.sql, async (tx) => {
    await lockQueue(tx);
    const s = await lockStartRow(tx, d.id);
    if (!s || !s.visitOpen || s.status !== 'waiting' || s.tagCheckedAt !== null) return 'none';
    const mobile = s.mobileDispatchStatus === 'accepted';
    if (s.mobileDispatchStatus !== null && !mobile) return 'none';
    // 起钟截止：手机端接了单的按接单时记下的截止；没开手机端的按叫号（派钟、重叫、前一钟下钟）+ 起钟时限
    const deadline = mobile ? (s.mobileStartDeadline ? new Date(s.mobileStartDeadline) : null) : new Date(new Date(s.calledFrom).getTime() + alerts.startMinutes * 60_000);
    if (!deadline || deadline.getTime() > now.getTime()) return 'none';
    // 技师手上仍有正在服务的上一钟时（无论是否手机端已接单），都不对下一钟报起钟超时
    if (await technicianServing(tx, Number(s.technicianId))) return 'none';
    const first = s.alerts === 0;
    if (!first) {
      // 再提醒：最多 startRepeatTimes 次，间隔 startRepeatMinutes
      if (s.alerts - 1 >= alerts.startRepeatTimes) return 'none';
      if (s.lastAlertAt && new Date(s.lastAlertAt).getTime() + alerts.startRepeatMinutes * 60_000 > now.getTime()) return 'none';
    }
    const today = await businessDate(tx, deps as Deps, now);
    const staffId = Number(d.createdBy);
    const where = whereText(s);
    const whereMasked = whereText(s, true);
    const room = roomOf(s);
    const late = Math.max(1, Math.round((now.getTime() - deadline.getTime()) / 60_000));
    const formatStartReason = (w: string) =>
      first
        ? mobile
          ? `手机端接单满 ${alerts.startMinutes} 分钟未在对应终端起钟${w}，钟房已标红并弹窗提醒`
          : `叫号满 ${alerts.startMinutes} 分钟还没到房起钟${w}`
        : `起钟超时第 ${s.alerts} 次再提醒：已超 ${late} 分钟还没起钟${w}`;
    const reason = formatStartReason(where);
    const mobileReason = formatStartReason(whereMasked);
    if (first && mobile) await tx`UPDATE technician_sessions SET mobile_start_overdue_at = ${now} WHERE id = ${s.id}`;
    await logEvent(tx, {
      technicianId: Number(s.technicianId),
      sessionId: Number(s.id),
      kind: 'call',
      detail: { auto: first ? (mobile ? 'mobile_start_overdue' : 'start_overdue') : 'start_overdue_repeat', operator: '系统', reason, ...(room ? { room } : {}), tag: s.tagCode, item: s.itemName },
      staffId,
      businessDate: today,
      at: now,
    });
    await tx`
      INSERT INTO tech_mobile_events (store_id, technician_id, kind, source_side, target_side, ref_no, summary, actor_id)
      VALUES (${Number(s.storeId)}, ${Number(s.technicianId)}, 'dispatch', 'system', 'clockroom', ${s.sessionNo.slice(0, 40)}, ${mobileReason.slice(0, 300)}, ${staffId})`;
    const recipients = await storeRecipientsFor(tx, Number(s.storeId), 'technician.dispatch');
    if (recipients.length) {
      await notify(tx, recipients, {
        kind: 'system',
        title: first ? `技师起钟超时：${s.techNo} 号 ${s.techName}` : `起钟超时再提醒：${s.techNo} 号 ${s.techName}`,
        body: `${s.techNo} 号 ${s.techName} ${reason}，请及时核查。`,
        link: '/crm/clockroom',
        ref: { type: 'tech_start_overdue', id: Number(s.id) },
      });
    }
    return first ? 'first' : 'repeat';
  });
}

/** 扫检接单超时（改派或倒牌）与起钟超时（首次与再提醒）；每分钟一次 */
export async function sweepMobileDispatchTimeouts(deps: Pick<Deps, 'sql' | 'config'>, now = new Date()): Promise<{ expired: number; reassigned: number; startOverdue: number; startRepeats: number }> {
  let expired = 0;
  let reassigned = 0;
  let startOverdue = 0;
  let startRepeats = 0;
  await forEachStore(deps.sql as Sql, async () => {
    const store = currentStoreId();
    const alerts = await loadClockroomAlerts(deps.sql);
    // 没开手机端的技师按叫号到房算起钟超时（JF5）：跟着「开房派单占屏接钟」开关走，开关关着的店照改之前，什么都不多做
    const mobileOn = await loadTechMobileSettings(deps.sql);
    const nonMobile = mobileOn.enabled && mobileOn.dispatchAcceptEnabled;
    const acceptDue = await deps.sql<DueRow[]>`
      SELECT s.id, s.created_by
      FROM technician_sessions s
      JOIN visits v ON v.id = s.visit_id AND v.status = 'open'
      WHERE s.store_id = ${store}
        AND s.status = 'waiting'
        AND s.mobile_dispatch_status = 'pending'
        AND s.mobile_accept_deadline IS NOT NULL
        AND s.mobile_accept_deadline <= ${now}
      ORDER BY s.id
      LIMIT 200`;
    await eachIsolated(
      acceptDue,
      async (d) => {
        const r = await handleAcceptTimeout(deps, d, now, alerts);
        if (r === 'expired') expired += 1;
        if (r === 'reassigned') reassigned += 1;
      },
      (d) => `派单接钟超时 ${d.id}`,
    );

    // 起钟超时：手机端接了单到期的，和没开手机端、叫号后还没到房的（泡池准备期的另有准备超时，不在这里）；
    // 先只读粗筛（叫号时刻在锁里再算），到期、提醒次数没满的逐张处理
    const startDue = await deps.sql<DueRow[]>`
      SELECT s.id, s.created_by
      FROM technician_sessions s
      JOIN visits v ON v.id = s.visit_id AND v.status = 'open'
      WHERE s.store_id = ${store}
        AND s.status = 'waiting'
        AND s.tag_checked_at IS NULL
        AND (
          (s.mobile_dispatch_status = 'accepted' AND s.mobile_start_deadline IS NOT NULL AND s.mobile_start_deadline <= ${now})
          OR (${nonMobile}::boolean AND s.mobile_dispatch_status IS NULL AND s.prep_until IS NULL AND s.created_at <= ${new Date(now.getTime() - alerts.startMinutes * 60_000)})
        )
        AND (SELECT count(*) FROM technician_events e WHERE e.session_id = s.id AND e.kind = 'call' AND e.detail->>'auto' IN ${deps.sql(START_OVERDUE_ALL)}) <= ${alerts.startRepeatTimes}
      ORDER BY s.id
      LIMIT 200`;
    await eachIsolated(
      startDue,
      async (d) => {
        const r = await handleStartOverdue(deps, d, now, alerts);
        if (r === 'first') startOverdue += 1;
        if (r === 'repeat') startRepeats += 1;
      },
      (d) => `起钟超时提醒 ${d.id}`,
    );
  });
  return { expired, reassigned, startOverdue, startRepeats };
}
