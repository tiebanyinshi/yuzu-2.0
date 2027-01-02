// 平板坐下来这一步（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 第 2、5 节）。都只读、不开台、不加锁，开台在下单那一刻（core.ts）：
//   · 核对手牌与桌（不用密码）：在店、没锁牌外出、这张桌能用。只回是哪张手牌，不带消费——平板在客人手上，谁都能试手牌号；
//   · 员工密码直进、看已下单（路由里先核对点单密码）：这张桌的手牌、人数和已经点了什么。

import { z } from 'zod';
import { MAX_TABLE_NAME } from '@shared/dining';
import type { TabletOrdered, TabletResume, TabletSeatCheck } from '@shared/emenu-menus';
import { normalizeTagCode } from '@shared/frontdesk';
import type { Db } from '../../db';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { sessionKindFor } from '../buffet-tables';
import { assertNotAwayLocked } from '../frontdesk/away-lock';
import { assertTablesEnabled } from '../tables';
import { assertTableUsable } from '../tables-v8115';
import { openTagTableOf } from '../tag-tables';
import { emenuEnabled, findOpenTag, orderedLinesOf } from './core';
import { buffetTags, openSessionAt, taggedOrders, tableRevisionOf } from './tablet-tables';

type TabletTableRow = Parameters<typeof assertTableUsable>[0] & { id: number; area: string };

async function tabletTable(db: Db, tableId: number): Promise<TabletTableRow> {
  const [t] = await db<(TabletTableRow & { active: boolean; roomTypeId: number | null })[]>`
    SELECT id, name, area, active, state, maintenance_reason, room_type_id FROM dining_tables WHERE id = ${tableId} AND store_id = ${currentStoreId()} AND deleted_at IS NULL`;
  if (!t) throw notFound('这张桌不存在，请刷新选桌页');
  if (!t.active) throw conflict('TABLE_INACTIVE', `桌 ${t.name} 已停用，请换一张桌`, { field: 'table' });
  if (t.roomTypeId !== null) throw conflict('TABLE_IS_ROOM', `「${t.name}」是包房，请在收银台开台`, { field: 'table' });
  return { ...t, id: Number(t.id) };
}

const cashierOpened = (name: string) => conflict('TABLE_CASHIER_OPENED', `桌 ${name} 是收银开的收费台，平板上不能点：请在点单页点`, { field: 'table' });

const VerifyInput = z.object({
  tag: z.string('请输入手牌号').trim().min(1, '请输入手牌号').max(16, '手牌号太长'),
  tableId: z.coerce.number('请先选桌').int().positive('请先选桌'),
});

/**
 * 核对手牌与桌（GET /api/emenu/guest/verify）：和下单时同一套规则（core.ts 的 seatForOrder），早一步告诉服务员，不用点完菜才知道。
 * 这一步以后还会变（结账、换牌、别人先开了台），下单时锁住再核对一遍
 */
export async function verifySeat(db: Db, raw: unknown): Promise<TabletSeatCheck> {
  if (!(await emenuEnabled(db))) throw unprocessable('EMENU_DISABLED', '平板点餐没有开启');
  const input = parse(VerifyInput, raw);
  await assertTablesEnabled(db);
  const t = await tabletTable(db, input.tableId);
  const checkedAt = new Date().toISOString();
  // 先取版本再读开台：读到一半这张桌清了台的，下单时版本对不上、不记
  const tableRevision = await tableRevisionOf(db, t.id, checkedAt);
  const open = await openSessionAt(db, t.id);
  if (open?.kind === 'regular') throw cashierOpened(t.name);
  if (!open) assertTableUsable(t, '开台');
  const tag = await findOpenTag(db, input.tag);
  await assertNotAwayLocked(db, tag.visitId, tag.code);
  const buffet = open ? open.kind === 'buffet' : (await sessionKindFor(db, t.area)) === 'buffet';
  if (!buffet) {
    if (open && open.visitId !== tag.visitId) {
      throw conflict('TABLE_TAG_CHANGED', `桌 ${t.name} 现在是别的手牌在用，不是 ${tag.code}：请核对手牌，或请服务员换手牌、清台`, { field: 'table' });
    }
    // 不说是哪张桌（没输密码）；从这张桌换走的那次开台照给，菜跟着新桌走
    const seated = open ? null : await openTagTableOf(db, tag.visitId);
    if (seated) throw conflict('TAG_SEATED', `手牌 ${tag.code} 还开着另一张桌：先把那张桌清台，或请前台换台`, { field: 'tag' });
  }
  return { visitId: tag.visitId, tagCode: tag.code, tableId: t.id, tableName: t.name, buffet, open: !!open, guests: open?.guests ?? null, checkedAt, tableRevision };
}

/** 已经点了什么（调用方核对过点单密码）：自助桌这次开台的自助菜品，和这张手牌上的餐饮（别处点的也在，DC11） */
async function orderedOf(db: Db, a: { visitId: number; tagCode: string; billId: number }, table: { name: string; billId: number | null } | null): Promise<TabletOrdered> {
  const lines = await orderedLinesOf(db, a.billId);
  return {
    at: new Date().toISOString(),
    table: table ? { name: table.name, lines: table.billId === null ? [] : await orderedLinesOf(db, table.billId) } : null,
    tag: { visitId: a.visitId, tagCode: a.tagCode, lines, total: lines.reduce((n, l) => n + l.amount, 0), due: lines.reduce((n, l) => n + l.due, 0) },
  };
}

const billOfSession = async (db: Db, sessionId: number) => Number((await db<{ billId: number }[]>`SELECT bill_id FROM table_sessions WHERE id = ${sessionId}`)[0]!.billId);

const OrderedInput = z.object({
  visitId: z.number('请重新填手牌').int().positive('请重新填手牌'),
  tagCode: z.string('请重新填手牌').trim().min(1, '请重新填手牌').max(16),
  tableName: z.string('请重新选桌').trim().min(1, '请重新选桌').max(MAX_TABLE_NAME),
});

/** 看已下单（POST /api/emenu/ordered，路由里先核对点单密码） */
export async function tabletOrdered(db: Db, raw: unknown): Promise<TabletOrdered> {
  const input = parse(OrderedInput, raw);
  const [v] = await db<{ billId: number; code: string; status: string }[]>`
    SELECT v.bill_id, h.code, v.status FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${input.visitId} AND v.store_id = ${currentStoreId()}`;
  if (!v || v.status !== 'open') throw conflict('VISIT_CLOSED', `手牌 ${normalizeTagCode(input.tagCode)} 的客人已经结账离店，请回选桌页重新点这张桌`, { field: 'tag' });
  if (normalizeTagCode(v.code) !== normalizeTagCode(input.tagCode)) throw conflict('TAG_CHANGED', `这位客人现在用的是手牌 ${v.code}，请回选桌页重新点这张桌`, { field: 'tag' });
  const [t] = await db<{ id: number; name: string; area: string }[]>`
    SELECT id, name, area FROM dining_tables WHERE store_id = ${currentStoreId()} AND name = ${input.tableName} AND active AND deleted_at IS NULL`;
  const open = t ? await openSessionAt(db, Number(t.id)) : null;
  const buffet = !!t && (open ? open.kind === 'buffet' : (await sessionKindFor(db, t.area)) === 'buffet');
  return orderedOf(db, { visitId: input.visitId, tagCode: v.code, billId: Number(v.billId) }, buffet ? { name: t!.name, billId: open ? await billOfSession(db, open.id) : null } : null);
}

/**
 * 员工密码直进（MU7；路由里先核对点单密码，不看「点单密码」开关）：给这张桌的手牌、人数和已经点了什么，接着往那张牌上点
 * （#615 安全审查 P1：列表上只露末两位）。自助桌可能几张手牌同桌，也可能还没记过（收银先开的），空着的接着填手牌
 */
export async function tabletResume(db: Db, tableId: number): Promise<TabletResume> {
  const t = await tabletTable(db, tableId);
  const checkedAt = new Date().toISOString();
  const tableRevision = await tableRevisionOf(db, t.id, checkedAt);
  const s = await openSessionAt(db, t.id);
  if (s?.kind === 'regular') throw cashierOpened(t.name);
  const key = t.name.trim().toLowerCase();
  // 2027-01-02 以前在这张桌下过单、没开台的，按单认
  const mine = s ? [] : (await taggedOrders(db)).filter((x) => x.tableKey === key);
  const seats: { visitId: number; code: string }[] =
    s?.kind === 'buffet'
      ? await buffetTags(db, [s.id])
      : s
        ? await db<{ visitId: number; code: string }[]>`
            SELECT v.id AS visit_id, h.code FROM visits v JOIN hand_tags h ON h.id = v.tag_id WHERE v.id = ${s.visitId} AND v.status = 'open'`
        : [...new Map(mine.map((x) => [Number(x.visitId), { visitId: Number(x.visitId), code: x.code }])).values()];
  if (s?.kind === 'tag' && seats.length === 0) throw conflict('TABLE_NOT_DINING', `桌 ${t.name} 的客人已经结账离店：请先清台`, { field: 'table' });
  if (!s && seats.length === 0) throw conflict('TABLE_NOT_DINING', `桌 ${t.name} 现在没有客人在用餐，请刷新选桌页`, { field: 'table' });
  const buffet = s ? s.kind === 'buffet' : (await sessionKindFor(db, t.area)) === 'buffet';
  const table = buffet ? { name: t.name, billId: s ? await billOfSession(db, s.id) : null } : null;
  const bills = new Map(
    (await db<{ id: number; billId: number }[]>`SELECT id, bill_id FROM visits WHERE id = ANY(${seats.map((x) => x.visitId)}::bigint[])`).map((v) => [Number(v.id), Number(v.billId)]),
  );
  const tags: TabletResume['tags'] = [];
  for (const x of seats) {
    const visitId = Number(x.visitId);
    tags.push({ visitId, code: x.code, ordered: await orderedOf(db, { visitId, tagCode: x.code, billId: bills.get(visitId)! }, table) });
  }
  return { tableName: t.name, buffet, guests: s ? s.guests : (mine.at(-1)?.guests ?? null), tags, checkedAt, tableRevision };
}
