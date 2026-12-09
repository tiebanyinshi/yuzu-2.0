// 餐厅第 3 批（docs/DINING_BUFFET_ROOM.md 第 5.2 节）· 自助桌：
//   · 后台「电子菜单 → 设置」里一个「自助餐」开关（全店一个，ZB18），勾哪几个桌台区域是自助餐区（ZB19）；
//   · 自助餐区的桌开台就是自助桌（table_sessions.kind = 'buffet'，开台时定、之后不变，ZB24）；
//   · 自助桌只点餐厅的菜（ZB22），照价记明细、同一笔里自动折成 0「自助」（与进门登记过这一餐的手牌客人同一条规则，ZB23）；
//   · 吃完「清台」：账单与开台一起结束（不生成结账单、不进收银），还有没上的菜时列出来，写原因全部退掉才能清（ZB13、ZB25）；
//     分次上菜上了几份的只退没上的那几份（明细留着、沽清只加回没上的，#332）。
//
// 加锁（docs/LOCKING.md 第 1 节）：清台与桌台动作同一个外壳（操作编号的咨询锁），之后 桌台 → 开台 → 账单 → 明细（id 升序）→
// 出品单 → 子项单 → 沽清（lockKitchenForVoid，与退菜同一个顺序），没有反过来的路径。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { diningSlotOf } from '@shared/dining';
import type { TableActionResult } from '@shared/dining-v8115';
import { DEFAULT_EMENU_RULES, type EmenuRules } from '@shared/emenu';
import type { Db, Tx } from '../db';
import { guard } from '../auth/guard';
import { writeAudit } from '../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { conflict, notFound, unprocessable } from '../lib/errors';
import { hashRequest } from '../lib/idempotency';
import { currentStoreId } from '../lib/store-context';
import { settingRow } from '../lib/store-settings';
import { idParam, parse } from '../lib/validate';
import { cancelKitchenItem, loadDiningRules, lockKitchenForVoid } from './dining';
import { loadDiningOutlets } from './dining-v8139';
import { businessDate, insertAutoDiscount } from './frontdesk';
import { actionResult, assertSessionsStayed, insertEvent, lockTablesOfSessions, runTableOp } from './tables-v8115';

export type SessionKind = 'regular' | 'buffet';

/**
 * 现在生效的自助餐区：「自助餐」开关开着、餐饮功能与桌台点单都开着时是勾的那几个区域，否则为空。
 * 设置存在电子菜单的设置里（emenu_rules），这里直接读那一行（不经 emenu/core.ts，免得互相引用）
 */
export async function activeBuffetAreas(db: Db): Promise<string[]> {
  const row = await settingRow<Partial<EmenuRules>>(db, 'emenu_rules');
  const enabled = row?.value?.buffetEnabled ?? DEFAULT_EMENU_RULES.buffetEnabled;
  const areas = row?.value?.buffetAreas ?? DEFAULT_EMENU_RULES.buffetAreas;
  if (!enabled || areas.length === 0) return [];
  const dining = await loadDiningRules(db);
  return dining.enabled && dining.tablesEnabled ? areas : [];
}

/** 这张桌开台是哪一种（ZB24）：桌在自助餐区的是自助桌 */
export async function sessionKindFor(db: Db, area: string): Promise<SessionKind> {
  return area !== '' && (await activeBuffetAreas(db)).includes(area) ? 'buffet' : 'regular';
}

/** 自助桌只点餐厅的菜（ZB22）：水吧、果吧（以及没归到餐厅的）要收钱，请记到手牌上 */
export async function assertBuffetDishes(tx: Tx, itemIds: number[]) {
  if (itemIds.length === 0) return;
  const slots = await loadDiningOutlets(tx);
  const items = await tx<{ id: number; name: string; category: string; diningOutlet: string | null; diningGroup: string; stationName: string | null }[]>`
    SELECT i.id, i.name, i.category, i.dining_outlet, i.dining_group, s.name AS station_name
    FROM service_items i LEFT JOIN kitchen_stations s ON s.id = i.station_id WHERE i.id IN ${tx([...new Set(itemIds)])} ORDER BY i.id`;
  const paid = items.filter((i) => diningSlotOf({ outlet: i.diningOutlet, group: i.diningGroup, category: i.category, stationName: i.stationName }, slots).outlet !== 'restaurant');
  if (paid.length) {
    throw unprocessable('BUFFET_DISH_NOT_RESTAURANT', `${paid.map((i) => `「${i.name}」`).join('')}不是餐厅的菜，自助桌不能点（要收钱的请记到客人的手牌上）`, {
      items: paid.map((i) => i.name),
    });
  }
}

/** 自助桌的菜写完明细后同一笔里折成 0（单项打折表里的「自助」，ZB23）：台账照价列出，应收为 0 */
export async function zeroBuffetLines(tx: Tx, a: { billId: number; lines: { lineId: number; amount: number }[]; opKey: string; staffId: number; date: string; at: Date }) {
  for (const l of a.lines) {
    await insertAutoDiscount(tx, { lineId: l.lineId, billId: a.billId, amount: l.amount, rule: 'buffet', reason: '自助', staffId: a.staffId, opKey: a.opKey, date: a.date, at: a.at });
  }
}

/** 自助桌不经收银（ZB23）：结账、转挂账、并台都拒绝 */
export function assertNotBuffet(sessions: { kind: SessionKind; sessionNo: string }[], what: '结账' | '转挂账' | '并台') {
  const hit = sessions.find((s) => s.kind === 'buffet');
  if (!hit) return;
  const why = what === '并台' ? '自助桌不用并台' : '自助桌的菜不收钱，吃完在桌台页点「清台」就行';
  throw conflict('BUFFET_TABLE', `${hit.sessionNo} 是自助桌，不能${what}：${why}`);
}

/** 换台（ZB24）：自助桌只能换到自助餐区的桌，收费台只能换到收费区的桌 */
export async function assertSameKindTable(tx: Tx, kind: SessionKind, to: { name: string; area: string }) {
  const target = await sessionKindFor(tx, to.area);
  if (target === kind) return;
  throw conflict('BUFFET_TABLE', kind === 'buffet' ? `桌台「${to.name}」不在自助餐区，自助桌只能换到自助餐区的桌` : `桌台「${to.name}」在自助餐区，收费台不能换过去（自助桌不收钱）`);
}

// ───────────────────────── 清台 ─────────────────────────

const MAX_CLEAR_REASON = 60;
const ClearInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  /** 还有没上的菜时：写原因全部退掉再清台（ZB13、ZB25，不用授权）；没有没上的菜时不用带 */
  voidReason: z.string().trim().min(2, '请写退菜原因（至少 2 个字）').max(MAX_CLEAR_REASON, `原因最多 ${MAX_CLEAR_REASON} 字`).optional(),
});

interface ClearSession {
  id: number;
  sessionNo: string;
  billId: number;
  tableId: number;
  tableName: string;
  status: string;
  kind: SessionKind;
  mergedInto: number | null;
}

/**
 * 自助桌清台：账单与开台一起结束（状态记「已结」，不生成结账单），桌台直接可用。
 * 还有没上的菜（下了单、出餐了没上桌的都算）不带原因时拒绝，列出来让服务员先去上菜，或者写原因全部退掉：
 * 退掉的明细作废、出品单改已退、扣过的沽清加回、打过的厨房单各出一张退菜小单（与退菜一样），不用授权（自助桌的菜不收钱）
 */
export async function clearBuffetSession(deps: Deps, sessionId: number, raw: unknown, ctx: OpContext): Promise<TableActionResult> {
  const input = parse(ClearInput, raw);
  const requestHash = hashRequest({ action: 'buffet_clear', sessionId, voidReason: input.voidReason ?? null });
  const run = await runTableOp(deps, ctx, { key: input.clientKey, opType: 'table_state', requestHash }, async (tx, at) => {
    // ① 桌台 → ② 开台
    const seen = await lockTablesOfSessions(tx, [sessionId]);
    const [s] = await tx<ClearSession[]>`
      SELECT s.id, s.session_no, s.bill_id, s.table_id, t.name AS table_name, s.status, s.kind, s.merged_into
      FROM table_sessions s JOIN dining_tables t ON t.id = s.table_id
      WHERE s.id = ${sessionId} AND s.store_id = ${currentStoreId()} FOR UPDATE OF s`;
    if (!s) throw notFound('开台记录不存在，请刷新后重试');
    assertSessionsStayed(seen, [s]);
    if (s.status !== 'open') throw conflict('TABLE_CLOSED', `开台 ${s.sessionNo} 已${s.status === 'settled' ? '结束' : '撤台'}，请刷新`);
    if (s.kind !== 'buffet') throw conflict('NOT_BUFFET_TABLE', `${s.sessionNo} 是收费台，要到收银台结账`);
    // ③ 账单
    await tx`SELECT id FROM bills WHERE id = ${s.billId} FOR UPDATE`;
    // 没上的菜按出品单算：排队、在做、出了没上桌的都算。赠送的那一行明细已作废、菜照出（tables.ts 退菜的 gift），也算——
    // 只按有效明细找会漏掉它，清台以后它还在厨房屏上、出餐时挂到下一桌的同一个桌号上（Codex 审查 #300）
    // 分次上菜（8.2.30）上了几份的只算剩下没上的份数（与包房结单同一个口径，#332 buffet-clear-partially-served）
    const unserved = await tx<{ lineId: number; name: string; quantity: number; status: string }[]>`
      SELECT k.bill_line_id AS line_id, l.name, k.quantity - k.served_qty AS quantity, k.status
      FROM kitchen_items k JOIN bill_lines l ON l.id = k.bill_line_id
      WHERE k.table_session_id = ${s.id} AND k.status IN ('queued', 'cooking', 'done') ORDER BY k.id`;
    if (unserved.length && !input.voidReason) {
      throw conflict('BUFFET_UNSERVED', `还有 ${unserved.length} 道菜没上：先去上菜，或者写原因全部退掉再清台`, {
        dishes: unserved.map((d) => ({ name: d.name, quantity: d.quantity, status: d.status })),
      });
    }
    const date = await businessDate(tx, deps, at);
    if (unserved.length) {
      // ④ 明细（id 升序）→ ⑤ 出品单、子项单、沽清（与退菜同一个顺序）
      const lineIds = [...new Set(unserved.map((d) => Number(d.lineId)))].sort((a, b) => a - b);
      const lines = await tx<{ id: number; amount: number; status: string }[]>`
        SELECT id, amount, status FROM bill_lines WHERE id IN ${tx(lineIds)} ORDER BY id FOR UPDATE`;
      await lockKitchenForVoid(
        tx,
        lines.map((l) => l.id),
      );
      const reason = `清台退菜：${input.voidReason!}`;
      // 出品单已锁：按锁住以后的样子再看一遍（读没上的菜到锁住之间，厨房屏可能刚上了几份或上齐了）
      const kitchen = await tx<{ lineId: number; servedQty: number; status: string }[]>`
        SELECT bill_line_id AS line_id, served_qty, status FROM kitchen_items WHERE bill_line_id IN ${tx(lineIds)} ORDER BY id`;
      const stateOf = new Map(kitchen.map((k) => [Number(k.lineId), k]));
      const open = (id: number) => ['queued', 'cooking', 'done'].includes(stateOf.get(id)?.status ?? '');
      // 上过几份的（分次上菜）那几份客人吃了：明细不作废、不冲减，只撤没上的那几份出品（沽清只加回没上的）；
      // 一份都没上的有效明细作废、冲减账单；赠送的那几行明细早已作废、账单早已冲减，只撤出品单
      const active = lines.filter((l) => l.status === 'active' && open(l.id) && Number(stateOf.get(l.id)!.servedQty) === 0);
      for (const l of lines) {
        if (!open(l.id)) continue;
        if (active.includes(l)) await tx`UPDATE bill_lines SET status = 'voided', void_reason = ${reason}, voided_by = ${ctx.actor.id}, voided_at = ${at} WHERE id = ${l.id}`;
        await cancelKitchenItem(tx, l.id, `退菜：${input.voidReason!}（清台）`, ctx.actor, at);
      }
      if (active.length) {
        const sum = active.reduce((n, l) => n + Number(l.amount), 0);
        await tx`UPDATE bills SET amount_cents = amount_cents - ${sum}, line_count = line_count - ${active.length} WHERE id = ${s.billId}`;
      }
    }
    await tx`UPDATE bills SET status = 'settled', closed_at = ${at} WHERE id = ${s.billId}`;
    await tx`UPDATE table_sessions SET status = 'settled', closed_at = ${at}, closed_by = ${ctx.actor.id}, close_reason = '自助桌清台' WHERE id = ${s.id}`;
    const voided = unserved.map((d) => `${d.name}×${d.quantity}`);
    const eventId = await insertEvent(
      tx,
      { tableId: s.tableId, kind: 'clear', sessionId: s.id, reason: voided.length ? `退了没上的菜：${input.voidReason!}`.slice(0, 100) : '' },
      { key: input.clientKey, actorId: ctx.actor.id, date, at },
    );
    await writeAudit(tx, {
      staffId: ctx.actor.id,
      action: 'table_clear',
      targetType: 'table_session',
      targetId: s.id,
      detail: { table: s.tableName, sessionNo: s.sessionNo, buffet: true, ...(voided.length ? { voided, reason: input.voidReason } : {}) },
      ip: ctx.ip,
      businessDate: date,
    });
    return eventId;
  });
  return actionResult(deps.sql, run);
}

export function registerBuffetTableRoutes(app: FastifyInstance, deps: Deps) {
  // 与清台、开台、撤台同一组权限：点单 + 前台挂账
  app.post('/api/dining/tables/sessions/:id/buffet-clear', { preHandler: guard('dining.order', 'frontdesk.operate') }, async (req) =>
    clearBuffetSession(deps, parse(idParam, req.params).id, req.body, ctxOf(req)),
  );
}
