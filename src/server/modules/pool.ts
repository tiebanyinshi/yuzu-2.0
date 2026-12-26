// 8.2.27 男汤 / 女汤泡池（docs/V82227_POOL.md；走场「泡池面板：输单，先刷客人手牌、再刷技师手牌，服务计入技师业绩明细」）。
//   · 下单就是钟房的「派钟」（/api/clockroom/dispatch：挂账、建钟单、立即上钟，一个操作编号），这里只给泡池面板认人：
//     刷到的芯片号先认手牌（客人）、再认技师工牌；手输的按牌号（客人）或工号（技师）；
//   · 技师工牌：技师管理的岗位在泡池面板上给技师绑芯片号（technicians.card_uid，同一门店不重复，不能是手牌的芯片号）。
//   · 「泡池」权限（technician.pool，店主 2026-12-16，docs/POSITIONS_V8118.md 第 6 节）：男宾部、女宾部看泡池、不看钟房与房态。
//     没有「钟房派钟」只有这一项的账号：看板只给泡池的钟（poolClockBoard），派钟只放助浴的项目、不选房间、不按预约（assertPoolDispatch），
//     上钟、下钟只放泡池的钟（assertPoolSession）；钟房的其他接口照旧要「钟房派钟」。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeTagCode } from '@shared/frontdesk';
import { CARD_UID_PATTERN, normalizeCardUid } from '@shared/frontdesk-risk';
import type { ClockroomBoard } from '@shared/clockroom';
import { can } from '@shared/permissions';
import { POOL_CATEGORY, type PoolGuest, type PoolTechnician } from '@shared/pool';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { lockCardBindings } from '../lib/card-bindings';
import { auditOp } from '../lib/op-audit';
import { currentStoreId } from '../lib/store-context';
import type { Actor } from '../lib/context';
import { takenAs } from '../lib/taken';
import { idParam, parse } from '../lib/validate';
import { awayLockBriefOf } from './frontdesk/index';

const Lookup = z.object({ code: z.string().trim().max(32).optional(), uid: z.string().trim().max(64).optional() }).refine((q) => !!q.code || !!q.uid, '请刷卡或输入号码');

/** 刷到 / 输入的客人：芯片号按手牌的芯片号查，手输的按牌号；只认在店的 */
export async function poolGuest(db: Db, q: { code?: string; uid?: string }): Promise<PoolGuest> {
  const uid = q.uid ? normalizeCardUid(q.uid) : null;
  const code = q.code ? normalizeTagCode(q.code) : null;
  const [r] = await db<{ visitId: number; tagCode: string; zone: string; ticketName: string | null; checkedInAt: string }[]>`
    SELECT v.id AS visit_id, t.code AS tag_code, v.zone, tt.name AS ticket_name, v.checked_in_at
    FROM hand_tags t JOIN visits v ON v.tag_id = t.id AND v.status = 'open'
    LEFT JOIN ticket_types tt ON tt.id = v.ticket_type_id
    WHERE t.store_id = ${currentStoreId()} AND ${uid ? db`t.card_uid = ${uid}` : db`t.code = ${code}`}
    ORDER BY v.id DESC LIMIT 1`;
  if (!r) throw notFound(uid ? '这张卡不是在店客人的手牌（技师工牌请在下一步刷）' : `手牌 ${code} 没有在店客人，请核对牌号`);
  // 8.3.47（池4）：刷手牌那一步就说锁牌外出（与餐厅入口的预览同一个查询）；派钟时照旧在挂账里拦
  const awayLock = await awayLockBriefOf(db, Number(r.visitId));
  return { visitId: Number(r.visitId), tagCode: r.tagCode, zone: r.zone, ticketName: r.ticketName, checkedInAt: r.checkedInAt, awayLock };
}

/** 刷到 / 输入的技师：芯片号按工牌查，手输的按工号；停用的不认 */
export async function poolTechnician(db: Db, q: { code?: string; uid?: string }): Promise<PoolTechnician> {
  const uid = q.uid ? normalizeCardUid(q.uid) : null;
  const code = q.code?.trim() ?? '';
  const [r] = await db<PoolTechnician[]>`
    SELECT id, tech_no, name, nickname FROM technicians
    WHERE store_id = ${currentStoreId()} AND active AND ${uid ? db`card_uid = ${uid}` : db`lower(tech_no) = lower(${code})`}
    LIMIT 1`;
  if (!r) throw notFound(uid ? '这张卡还没绑技师（技师管理的岗位可以在泡池面板上「绑工牌」）' : `没有工号 ${code} 的在职技师`);
  return { ...r, id: Number(r.id) };
}

const CardInput = z.object({ uid: z.string().trim().max(64).nullable() });

/** 给技师绑 / 解绑工牌芯片号 */
export async function bindTechnicianCard(deps: Deps, id: number, raw: unknown, ctx: OpContext): Promise<PoolTechnician> {
  const { uid: rawUid } = parse(CardInput, raw);
  const uid = rawUid ? normalizeCardUid(rawUid) : null;
  if (uid !== null && !CARD_UID_PATTERN.test(uid)) throw badRequest('芯片号要是 4–32 位数字或字母');
  return deps.sql.begin(async (tx) => {
    // 芯片号绑定锁在前（手牌那边绑卡、导入也拿它），再锁技师这一行
    await lockCardBindings(tx);
    const [t] = await tx<{ id: number; techNo: string; name: string; cardUid: string | null }[]>`
      SELECT id, tech_no, name, card_uid FROM technicians WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!t) throw notFound('技师不存在');
    if (uid) {
      const [tag] = await tx<{ code: string }[]>`SELECT code FROM hand_tags WHERE store_id = ${currentStoreId()} AND card_uid = ${uid}`;
      if (tag) throw conflict('CARD_IS_TAG', `这张卡是手牌 ${tag.code} 的芯片，不能当技师工牌`);
      // 8.3.29：员工当场授权的权限卡也不能当工牌
      const [auth] = await tx<{ displayName: string }[]>`SELECT display_name FROM staff WHERE auth_card_uid = ${uid}`;
      if (auth) throw conflict('CARD_IS_AUTH', `这张卡是${auth.displayName}的权限卡，不能当技师工牌`);
      const [unlockCard] = await tx<{ displayName: string }[]>`
        SELECT s.display_name FROM massage_unlock_cards c JOIN staff s ON s.id = c.staff_id
        WHERE c.store_id = ${currentStoreId()} AND c.card_uid = ${uid} AND c.active`;
      if (unlockCard) throw conflict('CARD_IS_AUTH', `这张卡是${unlockCard.displayName}的按摩下单权限卡，不能当技师工牌`);
      const [masterCard] = await tx<{ code: string; name: string }[]>`
        SELECT code, name FROM master_hand_tags
        WHERE store_id = ${currentStoreId()} AND card_uid = ${uid} AND deleted_at IS NULL`;
      if (masterCard) throw conflict('CARD_IS_MASTER', `这张卡是万能卡 ${masterCard.code}${masterCard.name ? `（${masterCard.name}）` : ''} 的芯片，不能当技师工牌`);
    }
    await tx`UPDATE technicians SET card_uid = ${uid}, updated_at = now() WHERE id = ${id}`.catch(
      takenAs('technicians_card_uid_uq', () => conflict('TECH_CARD_TAKEN', '这张卡已经绑给别的技师了，先在那位技师上解绑')),
    );
    await auditOp(tx, ctx, {
      action: 'technician_card_bound',
      targetType: 'technician',
      targetId: id,
      detail: { techNo: t.techNo, name: t.name, before: t.cardUid, after: uid },
    });
    const [r] = await tx<PoolTechnician[]>`SELECT id, tech_no, name, nickname FROM technicians WHERE id = ${id}`;
    return { ...r!, id: Number(r!.id) };
  });
}

/**
 * 泡池那一类项目（与页面 poolMenu 同一个认法：menuGroupOf——价目表的分类名优先，没有的看项目自己的分类，空的算「其他」）。
 * 只认要技师的项目（服务端派钟碰到不要技师的本来就拒）
 */
const poolItemWhere = (db: Db) => db`
  i.technician_required
  AND (CASE WHEN i.catalog_category_code IS NOT NULL AND btrim(coalesce(i.catalog_category_name, '')) <> '' THEN btrim(i.catalog_category_name)
            WHEN btrim(coalesce(i.category, '')) <> '' THEN btrim(i.category) ELSE '其他' END) = ${POOL_CATEGORY}`;

/** 钟房以外的岗位看技师：备注、停牌与暂离的原因、今天的轮次、上牌时刻与在牌上的分钟数不给 */
const withoutPrivate = <T extends ClockroomBoard['technicians'][number]>(t: T): T => ({
  ...t,
  note: '',
  suspendedReason: t.suspendedReason === null ? null : '',
  away: t.away ? { ...t.away, reason: '' } : null,
  rounds: undefined,
  signedInAt: undefined,
  onBoardMinutes: undefined,
});

/**
 * 只为「项目安排」出单来看钟房的（康美部，店主 2026-12-15「只开项目安排」）：只留排技师要的——技师名册、状态与排位、技师与钟房的规则；
 * 钟单（客人手牌、房间、项目、金额）、待派、叫号、今天的钟数都不给，技师的备注、停牌与暂离的原因也不给；
 * 技师板块第 1 批加的也不给：候排的客人（手牌、房间、项目）、各工种缺技师、每人今天的轮次、上牌时刻与在牌上的分钟数（泡池同，poolClockBoard）
 */
export function arrangeClockBoard(b: ClockroomBoard): ClockroomBoard {
  return {
    ...b,
    technicians: b.technicians.map(withoutPrivate),
    sessions: [],
    awaiting: undefined,
    shortage: undefined,
    startOverdueAlerts: undefined,
    earlyFinishAlerts: undefined,
    pending: [],
    today: { clocks: 0, designated: 0, rotation: 0, call: 0 },
    calls: [],
    announcer: null,
  };
}

/** 只有「泡池」、没有「钟房派钟」的账号（男宾部、女宾部）：泡池以外的钟一律不给看、不给动 */
export const poolOnly = (actor: Actor) => !can(actor, 'technician.dispatch') && can(actor, 'technician.pool');

/**
 * 只有「泡池」的看钟房看板：技师名册、状态与排位照给（泡池要挑技师、看谁空闲），钟单只给泡池的（不进房间的助浴项目）；待派、叫号、今天的钟数、技师的备注与停牌暂离的原因不给；
 * 技师板块第 1 批加的也不给：候排的客人（手牌、房间、项目）、各工种缺技师、每人今天的轮次、上牌时刻与在牌上的分钟数（同 arrangeClockBoard）
 */
export async function poolClockBoard(db: Db, b: ClockroomBoard): Promise<ClockroomBoard> {
  const ids = new Set((await db<{ id: number }[]>`SELECT i.id FROM service_items i WHERE ${poolItemWhere(db)}`).map((r) => Number(r.id)));
  const sessions = b.sessions.filter((s) => s.space === null && ids.has(s.itemId));
  const mine = new Set(sessions.map((s) => s.id));
  // 超时未起钟的提醒带钟单号、手牌、项目与房间：只留泡池的钟（顶层的提醒与技师牌上的那一条同一个口径）
  const alerts = (b.startOverdueAlerts ?? []).filter((a) => mine.has(a.sessionId));
  const alertOf = new Map<number, (typeof alerts)[number]>();
  for (const a of alerts) if (!alertOf.has(a.technicianId)) alertOf.set(a.technicianId, a);
  return {
    ...arrangeClockBoard(b),
    technicians: b.technicians.map((t) => ({ ...withoutPrivate(t), startOverdue: alertOf.get(t.id) ?? null })),
    sessions,
    ...(b.startOverdueAlerts ? { startOverdueAlerts: alerts } : {}),
  };
}

const POOL_ONLY_MESSAGE = '只有「泡池」权限的账号只能在泡池派、上、下助浴的钟；别的项目与房间里的钟到钟房、康美养生办';

/** 只有「泡池」的派钟：只放助浴的项目，不选房间、不按预约（派钟本身的核对照旧在挂账入口） */
export async function assertPoolDispatch(db: Db, d: { itemId: number; spaceId?: number | null; bookingId?: number | null }): Promise<void> {
  if (d.spaceId != null || d.bookingId != null) throw forbidden(POOL_ONLY_MESSAGE);
  const [ok] = await db<{ id: number }[]>`SELECT i.id FROM service_items i WHERE i.id = ${d.itemId} AND ${poolItemWhere(db)}`;
  if (!ok) throw forbidden(POOL_ONLY_MESSAGE);
}

/** 只有「泡池」的上钟、下钟：只放不进房间的助浴项目的钟 */
export async function assertPoolSession(db: Db, sessionId: number): Promise<void> {
  const [ok] = await db<{ id: number }[]>`
    SELECT s.id FROM technician_sessions s JOIN service_items i ON i.id = s.item_id
    WHERE s.id = ${sessionId} AND s.space_id IS NULL AND ${poolItemWhere(db)}`;
  if (!ok) throw forbidden(POOL_ONLY_MESSAGE);
}

export function registerPoolRoutes(app: FastifyInstance, deps: Deps) {
  const read = guardAny('technician.dispatch', 'frontdesk.operate');
  app.get('/api/pool/guest', { preHandler: read }, async (req) => poolGuest(deps.sql, parse(Lookup, req.query ?? {})));
  app.get('/api/pool/technician', { preHandler: read }, async (req) => poolTechnician(deps.sql, parse(Lookup, req.query ?? {})));
  app.put('/api/technicians/:id/card', { preHandler: guard('technician.manage') }, async (req) => bindTechnicianCard(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
}
