// 电子菜单第 E3 批第三步「平板手牌开台」（店主 2026-12-14 MU6「就是系统里的开台」、MU18、MU21，docs/EMENU_MENUS.md 第 7 节，迁移 919）：
// 平板选桌页上动开台的几样，都要服务员的点单密码（路由里核对），同一个编号原样重提拿回原结果。
//   · 清台（MU21）：手牌开台 = 撤掉这次开台（桌台账单是空的，菜在手牌上）；收银桌台页 F9 也行（MU37）。自助桌也能清（MU41），
//     还有没上的菜的不清、到收银桌台页处理。自助桌上另收费的酒水在客人手牌上，清台不动它（店主 2027-01-02 MX6）；
//   · 改人数、换手牌（MU20）：换手牌只在收费区的桌、这次开台还没下过单时；自助桌只改人数（MX11）；
//   · 开台：店主 2027-01-02（MX3）起新页面在下单那一刻才开台（core.ts 的 seatForOrder），tabletOpenTable 留给升级时还开着的旧页面。
//     收费区的桌是手牌开台（table_sessions.kind = tag，连上那张手牌的来访），自助餐区的桌是自助桌。
// 写入照 docs/LOCKING.md「平板手牌开台」：操作编号 → 桌台 FOR UPDATE → 开台 → 来访，与平板下单同一个方向。

import { z } from 'zod';
import { EMENU_MAX_GUESTS } from '@shared/emenu';
import { normalizeTagCode } from '@shared/frontdesk';
import type { TabletOpened } from '@shared/emenu-menus';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps, OpContext } from '../../lib/context';
import { conflict, notFound } from '../../lib/errors';
import { isUniqueViolation } from '../../db';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { businessDate, hashRequest, runIdempotent, saveKey, setTxTimeouts } from '../frontdesk';
import { activeBuffetAreas } from '../buffet-tables';
import { assertTablesEnabled, lockTableForOpen, openSessionTx } from '../tables';
import { assertTableUsable, insertEvent } from '../tables-v8115';
import { emenuEnabled } from './core';
import { tabletMenuById } from './tablet-tables';

const OpenInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请重新开台'),
  /** 服务员这一餐选的菜单：这张桌要在这份菜单所在的位置 */
  menuId: z.number('请先选菜单').int().positive('请先选菜单'),
  /** 服务员开台时核对过的手牌（GET /api/emenu/guest，MU43）；0 = 自助餐区的桌不填手牌 */
  visitId: z.number('请先输入手牌').int().min(0, '请先输入手牌'),
  tagCode: z.string().trim().max(16).default(''),
  guests: z.number('请填写人数').int('人数是整数').min(1, '人数至少 1 位').max(EMENU_MAX_GUESTS, `人数最多 ${EMENU_MAX_GUESTS} 位`),
});

/** 平板开台（服务员在选桌页填好人数、收费区的桌连手牌，点「开台，交给客人」，MU43） */
export async function tabletOpenTable(deps: Deps, tableId: number, raw: unknown, ctx: OpContext): Promise<TabletOpened> {
  const input = parse(OpenInput, raw);
  if ((input.visitId === 0) !== (input.tagCode === '')) throw conflict('TAG_REQUIRED', '请先输入手牌', { field: 'tag' });
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ tableId, ...payload });
  const run = await runIdempotent(deps, { key, opType: 'table_open', requestHash }, async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    if (!(await emenuEnabled(tx))) throw conflict('EMENU_DISABLED', '平板点餐没有开启');
    await assertTablesEnabled(tx);
    // ① 桌台：锁住、启用、空闲、不是包房（包房在收银开台，MU11）、在这份菜单所在的位置
    const t = await lockTableForOpen(tx, tableId);
    const [extra] = await tx<{ roomTypeId: number | null }[]>`SELECT room_type_id FROM dining_tables WHERE id = ${t.id}`;
    if (extra!.roomTypeId !== null) throw conflict('TABLE_IS_ROOM', `「${t.name}」是包房，请在收银台开台`);
    const menu = await tabletMenuById(tx, input.menuId);
    const [zone] = await tx<{ id: number }[]>`SELECT id FROM dining_zones WHERE store_id = ${currentStoreId()} AND active AND name = ${t.area}`;
    if (!menu.allZones && !(zone && menu.zoneIds.includes(Number(zone.id)))) throw conflict('TABLE_NOT_IN_MENU', `桌「${t.name}」不在「${menu.name}」管的位置，请换一份菜单或换一张桌`);
    const [busy] = await tx<{ sessionNo: string }[]>`SELECT session_no FROM table_sessions WHERE table_id = ${t.id} AND status = 'open' AND parked_at IS NULL AND NOT shared`;
    if (busy) throw conflict('TABLE_TAKEN', `桌「${t.name}」刚刚开了台（${busy.sessionNo}），请回选桌页刷新`);
    assertTableUsable(t, '开台');
    // ② 手牌：收费区的桌要手牌；核对还是这张牌、客人在店、没在别的桌开着台
    const buffet = (await activeBuffetAreas(tx)).includes(t.area);
    let tag: { visitId: number; code: string } | null = null;
    if (!buffet) {
      if (input.visitId === 0) throw conflict('TAG_REQUIRED', `桌「${t.name}」不在自助餐区，请输入手牌`, { field: 'tag' });
      const [v] = await tx<{ status: string; code: string }[]>`
        SELECT v.status, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${input.visitId} AND v.store_id = ${currentStoreId()} FOR SHARE OF v`;
      if (!v || v.status !== 'open') throw notFound(`手牌 ${normalizeTagCode(input.tagCode)} 现在没有在店客人，请核对牌号`);
      if (v.code !== normalizeTagCode(input.tagCode)) throw conflict('TAG_CHANGED', '这位客人刚换了手牌，请重新输入手牌');
      const [seated] = await tx<{ name: string }[]>`
        SELECT d.name FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id
         WHERE s.visit_id = ${input.visitId} AND s.status = 'open' AND s.kind = 'tag' LIMIT 1`;
      if (seated) throw conflict('TAG_SEATED', `手牌 ${v.code} 已经在桌「${seated.name}」开着台：请到那张桌接着点，或先在那张桌清台`);
      tag = { visitId: input.visitId, code: v.code };
    }
    const opened = await openSessionTx(
      tx,
      deps,
      t,
      { guests: input.guests, guestLabel: tag ? `手牌 ${tag.code}` : '', openKey: key, ...(tag ? { visitId: tag.visitId } : {}) },
      { actor: ctx.actor, at },
    ).catch((e: unknown) => {
      // 两台平板同时给同一张手牌开两张桌：后到的撞上「一张手牌只开一张桌」的唯一索引（迁移 919）
      if (tag && isUniqueViolation(e, 'table_sessions_open_tag_uq')) throw conflict('TAG_SEATED', `手牌 ${tag.code} 刚刚在别的桌开了台：请到那张桌接着点`);
      throw e;
    });
    await saveKey(tx, key, 'table_open', requestHash, opened.id, ctx.actor.id);
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'table_open',
      targetType: 'table_session',
      targetId: opened.id,
      detail: { sessionNo: opened.sessionNo, table: t.name, guests: input.guests, tablet: true, menuId: menu.id, ...(tag ? { tag: tag.code } : { buffet: true }) },
      ip: ctx.ip,
      businessDate: opened.date,
    });
    return opened.id;
  });
  const [s] = await deps.sql<{ tableName: string; guests: number; kind: string; visitId: number | null; code: string | null }[]>`
    SELECT d.name AS table_name, s.guests, s.kind, s.visit_id, h.code
      FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id
      LEFT JOIN visits v ON v.id = s.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id
     WHERE s.id = ${run.refId}`;
  return {
    sessionId: run.refId,
    tableName: s!.tableName,
    guests: s!.guests,
    buffet: s!.kind === 'buffet',
    tag: s!.visitId === null ? null : { visitId: Number(s!.visitId), code: s!.code! },
  };
}

const ClearInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请重新清台'),
  /** 确认时看到的那次开台（选桌页的 sessionId）：清的是它，桌上换了一拨客人的拒绝（#634 审查 P1） */
  sessionId: z.number('请刷新选桌页后再清台').int().positive('请刷新选桌页后再清台'),
});

/**
 * 选桌页清台（MU21；店主 2026-12-16 MU41 加自助桌）：服务员凭点单密码（路由里核对），同一个编号原样重提拿回原结果。
 *   · 平板手牌开的台：撤掉这次开台（桌台账单是空的，菜在手牌上）；
 *   · 自助桌（平板或收银开的）：与收银桌台页的自助桌清台一样，账单与开台一起结束（不生成结账单）。还有没上的菜不清，
 *     列出几道、请服务员先上菜或到收银桌台页写原因退掉再清——退菜只在收银台做（MU41）。
 * 记一条桌台「清台」记录，操作编号记它的编号：前台「结果待确认」按编号查回的就是这一条（#661）。
 * 锁：编号 → 桌台 → 这次开台 → 账单（docs/LOCKING.md 第 1 节，与收银桌台页清台同一个顺序）
 */
export async function tabletClearTable(deps: Deps, tableId: number, raw: unknown, ctx: OpContext, authorize: () => Promise<Actor>): Promise<{ tableName: string }> {
  const { clientKey: key, sessionId } = parse(ClearInput, raw);
  const requestHash = hashRequest({ action: 'tablet_clear', tableId, sessionId });
  const run = await runIdempotent(deps, { key, opType: 'table_state', requestHash }, async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    // 点单密码只在第一次核对：同一编号原样重提先查回（runIdempotent），不再核对会变的东西（改了密码也拿回原结果）
    const waiter = await authorize();
    const t = await lockTableForOpen(tx, tableId);
    // 只清确认时看到的那一次开台：别的平板刚清了、又给下一拨客人开了，不能把新开的清掉
    const [s] = await tx<{ id: number; sessionNo: string; billId: number; tableId: number; status: string; kind: string }[]>`
      SELECT id, session_no, bill_id, table_id, status, kind FROM table_sessions WHERE id = ${sessionId} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!s || Number(s.tableId) !== t.id || (s.kind !== 'tag' && s.kind !== 'buffet')) {
      throw conflict('TABLE_NOT_DINING', `桌「${t.name}」没有这次开的台，请刷新选桌页；收银开的收费台在收银桌台页清台`);
    }
    if (s.status !== 'open') throw conflict('TABLE_CHANGED', `桌「${t.name}」的这拨客人已经清台了，请刷新选桌页`);
    const [bill] = await tx<{ lineCount: number }[]>`SELECT line_count FROM bills WHERE id = ${s.billId} FOR UPDATE`;
    const buffet = s.kind === 'buffet';
    if (buffet) {
      // 没上的菜与收银桌台页的自助桌清台同一个口径（buffet-tables.ts）：排队、在做、出了没上桌的都算，分次上菜只算没上的份数
      const unserved = await tx<{ name: string; quantity: number; status: string }[]>`
        SELECT l.name, k.quantity - k.served_qty AS quantity, k.status
          FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id
         WHERE k.table_session_id = ${s.id} AND k.status IN ('queued', 'cooking', 'done') ORDER BY k.id`;
      if (unserved.length) {
        throw conflict('BUFFET_UNSERVED', `桌「${t.name}」还有 ${unserved.length} 道菜没上：先去上菜，或到收银桌台页写原因退掉再清台`, {
          dishes: unserved.map((d) => ({ name: d.name, quantity: Number(d.quantity), status: d.status })),
        });
      }
      await tx`UPDATE bills SET status = 'settled', closed_at = ${at} WHERE id = ${s.billId}`;
      await tx`UPDATE table_sessions SET status = 'settled', closed_at = ${at}, closed_by = ${waiter.id}, close_reason = '自助桌清台' WHERE id = ${s.id}`;
    } else {
      if (bill!.lineCount > 0) throw conflict('BILL_UNSETTLED', `桌「${t.name}」的桌台账单上有消费，请到收银台处理`);
      await tx`UPDATE bills SET status = 'cancelled', closed_at = ${at} WHERE id = ${s.billId}`;
      await tx`UPDATE table_sessions SET status = 'cancelled', closed_at = ${at}, closed_by = ${waiter.id}, close_reason = '平板清台' WHERE id = ${s.id}`;
    }
    const date = await businessDate(tx, deps, at);
    const eventId = await insertEvent(tx, { tableId: t.id, kind: 'clear', sessionId: s.id }, { key, actorId: waiter.id, date, at });
    await saveKey(tx, key, 'table_state', requestHash, eventId, waiter.id);
    await writeAudit(tx, {
      staffId: waiter.id,
      action: buffet ? 'table_clear' : 'table_cancel',
      targetType: 'table_session',
      targetId: Number(s.id),
      detail: buffet ? { table: t.name, sessionNo: s.sessionNo, buffet: true, tablet: true } : { sessionNo: s.sessionNo, reason: '平板清台', table: t.name, tablet: true },
      ip: ctx.ip,
      businessDate: date,
    });
    return eventId;
  });
  // 编号记的是那条清台记录（核对是这个编号记的）；这一版以前清的台编号记的是开台号，原样重提照那样查回
  const [e] = await deps.sql<{ tableName: string }[]>`
    SELECT d.name AS table_name FROM table_events e JOIN dining_tables d ON d.id = e.table_id WHERE e.id = ${run.refId} AND e.op_key = ${key} AND e.kind = 'clear'`;
  if (e) return { tableName: e.tableName };
  const [r] = await deps.sql<{ tableName: string }[]>`SELECT d.name AS table_name FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id WHERE s.id = ${run.refId}`;
  return { tableName: r!.tableName };
}

const EditInput = z
  .object({
    clientKey: z.uuid('缺少有效的操作编号，请重新改'),
    /** 改的是确认时看到的那次开台（换了一拨客人的拒绝） */
    sessionId: z.number('请刷新选桌页后再改').int().positive('请刷新选桌页后再改'),
    guests: z.number('人数是整数').int('人数是整数').min(1, '人数至少 1 位').max(EMENU_MAX_GUESTS, `人数最多 ${EMENU_MAX_GUESTS} 位`).optional(),
    /** 换手牌（下第一单之前，MU20）：欢迎页那样核对过的手牌 */
    visitId: z.number().int().positive().optional(),
    tagCode: z.string().trim().max(16).optional(),
  })
  .refine((v) => v.guests !== undefined || v.visitId !== undefined, '要改人数或手牌')
  .refine((v) => (v.visitId === undefined) === (v.tagCode === undefined), '换手牌要带手牌号');

/**
 * 选桌页改人数、换手牌（第 E3 批，MU20）：服务员点单密码（只在第一次核对，原样重提先查回）。自助桌只能改人数（店主 2027-01-02 MX11）：
 * 哪张手牌都能在上面点，不用换。收费区的桌换手牌只在这次开台下第一单之前——下过单的菜已经记在原来那张手牌上。
 * 锁：编号 → 桌台 → 这次开台 →（换手牌）来访
 */
export async function tabletEditTable(
  deps: Deps,
  tableId: number,
  raw: unknown,
  ctx: OpContext,
  authorize: () => Promise<Actor>,
): Promise<{ tableName: string; guests: number; tag: { visitId: number; code: string } | null }> {
  const input = parse(EditInput, raw);
  const { clientKey: key, ...payload } = input;
  const requestHash = hashRequest({ action: 'tablet_edit', tableId, ...payload });
  const run = await runIdempotent(deps, { key, opType: 'table_state', requestHash }, async (tx) => {
    await setTxTimeouts(tx);
    const at = ctx.at ?? new Date();
    const waiter = await authorize();
    const t = await lockTableForOpen(tx, tableId);
    const [s] = await tx<{ id: number; sessionNo: string; tableId: number; status: string; kind: string; guests: number; visitId: number | null; openedAt: string }[]>`
      SELECT id, session_no, table_id, status, kind, guests, visit_id, opened_at FROM table_sessions WHERE id = ${input.sessionId} AND store_id = ${currentStoreId()} FOR UPDATE`;
    if (!s || Number(s.tableId) !== t.id || s.kind === 'regular') throw conflict('TABLE_NOT_DINING', `桌「${t.name}」没有这次平板能改的台，请刷新选桌页`);
    if (s.kind === 'buffet' && input.visitId !== undefined) throw conflict('TAG_NOT_BOUND', `桌「${t.name}」是自助桌，不用换手牌：直接用那张手牌继续点就行，酒水记在点的那张上`);
    if (s.status !== 'open') throw conflict('TABLE_CHANGED', `桌「${t.name}」的这拨客人已经清台了，请刷新选桌页`);
    const patch: { guests?: number; visitId?: number; code?: string } = {};
    if (input.guests !== undefined && input.guests !== s.guests) patch.guests = input.guests;
    if (input.visitId !== undefined && input.visitId !== Number(s.visitId)) {
      // 下第一单之前才能换：这次开台以后这张手牌在平板上下过单的，菜已经记在它上面。
      // 先锁原来那张手牌的来访（平板带手牌下单也锁它）：正在下的第一单等它提交了再数，数得到（#643 审查 P1）。
      // 新旧两张按编号从小到大一次锁：两张桌互换手牌、团队一起结账时不会反着等（docs/LOCKING.md）
      await tx`SELECT id FROM visits WHERE id IN ${tx([Number(s.visitId), input.visitId])} ORDER BY id FOR UPDATE`;
      const [cnt] = await tx<{ n: number }[]>`
        SELECT count(*)::int AS n FROM emenu_orders WHERE visit_id = ${s.visitId} AND table_session_id IS NULL AND created_at >= ${s.openedAt}`;
      const n = cnt?.n ?? 0;
      if (n > 0) throw conflict('TAG_LOCKED', `桌「${t.name}」已经下过 ${n} 单，菜记在原来那张手牌上，不能换手牌：请清台后用新手牌重新开台`);
      const [v] = await tx<{ status: string; code: string }[]>`
        SELECT v.status, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${input.visitId} AND v.store_id = ${currentStoreId()}`;
      if (!v || v.status !== 'open') throw notFound(`手牌 ${normalizeTagCode(input.tagCode!)} 现在没有在店客人，请核对牌号`);
      if (v.code !== normalizeTagCode(input.tagCode!)) throw conflict('TAG_CHANGED', '这位客人刚换了手牌，请重新输入手牌');
      patch.visitId = input.visitId;
      patch.code = v.code;
    }
    if (patch.guests === undefined && patch.visitId === undefined) throw conflict('NOTHING_CHANGED', '人数、手牌都没变');
    await tx`
      UPDATE table_sessions
         SET guests = ${patch.guests ?? s.guests},
             visit_id = ${patch.visitId ?? s.visitId},
             guest_label = CASE WHEN ${patch.code ?? null}::text IS NULL THEN guest_label ELSE '手牌 ' || ${patch.code ?? ''} END
       WHERE id = ${s.id}`.catch((e: unknown) => {
      if (isUniqueViolation(e, 'table_sessions_open_tag_uq')) throw conflict('TAG_SEATED', `手牌 ${patch.code} 已经在别的桌开着台：请到那张桌接着点`);
      throw e;
    });
    // 编号记这次开台：改人数、换手牌不记桌台记录（table_events 没有这一种），前台按编号查回时照开台给回这张桌（tables-v8115.ts 的 tableActionOf，#661）
    await saveKey(tx, key, 'table_state', requestHash, Number(s.id), waiter.id);
    await writeAudit(tx, {
      staffId: waiter.id,
      action: 'table_update',
      targetType: 'table_session',
      targetId: Number(s.id),
      detail: {
        sessionNo: s.sessionNo,
        table: t.name,
        tablet: true,
        ...(patch.guests !== undefined ? { guests: { from: s.guests, to: patch.guests } } : {}),
        ...(patch.code ? { tag: { toVisit: patch.visitId, to: patch.code } } : {}),
      },
      ip: ctx.ip,
      businessDate: await businessDate(tx, deps, at),
    });
    return Number(s.id);
  });
  const [r] = await deps.sql<{ tableName: string; guests: number; visitId: number | null; code: string | null }[]>`
    SELECT d.name AS table_name, s.guests, s.visit_id, h.code
      FROM table_sessions s JOIN dining_tables d ON d.id = s.table_id LEFT JOIN visits v ON v.id = s.visit_id LEFT JOIN hand_tags h ON h.id = v.tag_id
     WHERE s.id = ${run.refId}`;
  return { tableName: r!.tableName, guests: r!.guests, tag: r!.visitId === null ? null : { visitId: Number(r!.visitId), code: r!.code! } };
}
