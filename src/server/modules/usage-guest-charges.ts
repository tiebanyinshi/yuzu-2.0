// 房间价格表 5e-3b-2（店主 2026-12-17 JG44，docs/ROOM_PRICE_TABLE.md 第 4.5 节）：电竞房、拼豆房按人按小时，每位客人那份记在自己的手牌上。
//   · 一段一条房费（space_usage_charges.guest_id，迁移 1012）：这位手牌上有门票、来访还开着 → 挂他自己的手牌账单，按他自己的门票随票结（WQ5）；
//     手牌上没有门票（或已经离店）→ 照价挂付费人，不随付费人的票折（付费人自己那一段照付费人的票）；
//   · 什么时候挂：带门票的同伴「移出」时挂上他那一段；结束使用时挂还没挂的每一段；结账时带门票、还在房里的同伴要先移出（USAGE_GUEST_UNCHARGED）；
//   · 要一个人请客：结账时几张手牌一起结或代付（前台原来的做法），这里不另做。
// 调用方已按「来访 → 账单 → 使用单」的顺序锁好要挂的那几位的来访、账单与使用单。
import { usageLineName, type UsageGuestView } from '@shared/usages';
import type { RoomPricePlanFull } from '@shared/room-price-plan';
import type { Db, Tx } from '../db';
import { conflict } from '../lib/errors';
import { assertBillUnlocked } from './frontdesk/index';
import { loadPlayPass, zeroForPlayPass } from './play-pass-data';
import { personPriceQuote } from './usage-price';

/** 按人按小时使用单里的一段，带这位手牌有没有门票、来访开没开、这一段挂过房费没有 */
export interface UsageBand extends Pick<UsageGuestView, 'visitId' | 'tagCode' | 'payer'> {
  id: number;
  joinedAt: Date;
  leftAt: Date | null;
  charged: boolean;
  ticket: boolean;
  visitOpen: boolean;
}

/** 这张使用单的每一段（按登记先后）。不加锁：结束、移出在锁了使用单以后再读一次核对 */
export async function bandsOf(db: Db, usageId: number): Promise<UsageBand[]> {
  const rows = await db<(Omit<UsageBand, 'id' | 'visitId'> & { id: number; visitId: number })[]>`
    SELECT g.id, g.visit_id, h.code AS tag_code, g.payer, g.joined_at, g.left_at,
           EXISTS (SELECT 1 FROM space_usage_charges c WHERE c.guest_id = g.id) AS charged,
           v.ticket_type_id IS NOT NULL AS ticket, v.status = 'open' AS visit_open
    FROM space_usage_guests g JOIN visits v ON v.id = g.visit_id JOIN hand_tags h ON h.id = v.tag_id
    WHERE g.usage_id = ${usageId} ORDER BY g.joined_at, g.id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), visitId: Number(r.visitId), joinedAt: new Date(r.joinedAt), leftAt: r.leftAt ? new Date(r.leftAt) : null }));
}

/** 这一段挂在谁的账单上（JG44）：手牌上有门票、来访还开着的挂他自己；否则挂付费人 */
export const bandOwnerOf = (b: Pick<UsageBand, 'visitId' | 'ticket' | 'visitOpen'>, payerVisitId: number): number => (b.ticket && b.visitOpen ? b.visitId : payerVisitId);

/** 结束使用要锁哪几位的来访、账单：付费人，加上还没挂房费的段里挂自己的那几位（id 升序） */
export function bandTargets(bands: readonly UsageBand[], payerVisitId: number): number[] {
  return [...new Set([payerVisitId, ...bands.filter((b) => !b.charged).map((b) => bandOwnerOf(b, payerVisitId))])].sort((a, b) => a - b);
}

export interface BandBill {
  billId: number;
  billLockedAt: Date | null;
  visitNo: string;
}

/**
 * 把几段（都已停：leftAt 不为空、还没挂过）按人算、各记一条挂到该挂的账单上：明细、space_usage_charges（带 guest_id）、账单合计；
 * 「免费」那几类休闲娱乐随门票折成 0 只折挂在自己账单上的那几段（没门票挂付费人的照价）。返回挂了多少、按几小时计
 */
export async function chargeBandsTx(
  tx: Tx,
  a: {
    usage: { id: number; spaceCode: string; businessType: string };
    plan: RoomPricePlanFull;
    bands: readonly UsageBand[];
    payerVisitId: number;
    bills: ReadonlyMap<number, BandBill>;
    at: Date;
    date: string;
    key: string;
    staffId: number;
  },
): Promise<{ amount: number; chargedMinutes: number; text: string }> {
  const posted = new Map<number, { lineId: number; amount: number; own: boolean }[]>();
  const texts: string[] = [];
  let amount = 0;
  let chargedMinutes = 0;
  for (const b of a.bands) {
    if (b.charged || b.leftAt === null) continue;
    const q = await personPriceQuote(tx, a.plan, [{ tagCode: b.tagCode, joinedAt: b.joinedAt, leftAt: b.leftAt }], a.at);
    if (typeof q === 'string') throw conflict('USAGE_PRICE_PLAN', `${a.usage.spaceCode}：${q}`);
    const line = q.lines.find((l) => l.kind === 'person');
    if (!line || q.amount <= 0) continue;
    const target = bandOwnerOf(b, a.payerVisitId);
    const bill = a.bills.get(target);
    if (!bill) throw conflict('USAGE_GUESTS_MOVED', `${a.usage.spaceCode} 房里的客人刚有变动，请刷新后再试`);
    assertBillUnlocked(bill);
    const minutes = Math.max(0, Math.floor((b.leftAt.getTime() - b.joinedAt.getTime()) / 60_000));
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
      VALUES (${bill.billId}, 'other', NULL, NULL, ${usageLineName(a.usage.businessType, a.usage.spaceCode, `房费（${b.tagCode} 按人）`)}, ${q.amount}, 1, ${q.amount},
              ${a.key}, ${a.date}, ${a.staffId}, ${a.at})
      RETURNING id`;
    await tx`
      INSERT INTO space_usage_charges (usage_id, kind, line_id, minutes, charged_minutes, guest_id)
      VALUES (${a.usage.id}, 'fee', ${row!.id}, ${minutes}, ${line.count * 60}, ${b.id})`;
    const list = posted.get(target) ?? [];
    list.push({ lineId: Number(row!.id), amount: q.amount, own: target === b.visitId });
    posted.set(target, list);
    amount += q.amount;
    chargedMinutes += line.count * 60;
    texts.push(target === b.visitId ? line.text : `${line.text}（没门票，挂付费人）`);
  }
  if (posted.size === 0) return { amount: 0, chargedMinutes: 0, text: '' };
  const pass = await loadPlayPass(tx);
  for (const [visitId, lines] of [...posted].sort((x, y) => x[0] - y[0])) {
    const bill = a.bills.get(visitId)!;
    const total = lines.reduce((s, l) => s + l.amount, 0);
    await tx`UPDATE bills SET amount_cents = amount_cents + ${total}, line_count = line_count + ${lines.length} WHERE id = ${bill.billId}`;
    // 畅玩券（WQ5）：只折挂在自己账单上的那几段，按这位自己的门票（没门票挂付费人的照价收，JG44）
    const own = lines.filter((l) => l.own);
    if (pass.active && pass.freeTypes.includes(a.usage.businessType) && own.length) {
      await zeroForPlayPass(tx, pass, { visitId, billId: bill.billId, date: a.date, at: a.at, opKey: a.key, staffId: a.staffId, lines: own });
    }
  }
  return { amount, chargedMinutes, text: texts.join('；').slice(0, 400) };
}

/**
 * 结账预览：到 at 这一刻这张使用单里挂到 visitId 账单上的那几段还没挂的房费（付费人：自己那段加没门票的；带门票的同伴：他自己那段）。只读
 */
export async function bandShareOf(db: Db, plan: RoomPricePlanFull, usageId: number, payerVisitId: number, visitId: number, at: Date): Promise<number | null> {
  let sum = 0;
  for (const b of await bandsOf(db, usageId)) {
    if (b.charged || bandOwnerOf(b, payerVisitId) !== visitId) continue;
    const q = await personPriceQuote(db, plan, [{ tagCode: b.tagCode, joinedAt: b.joinedAt, leftAt: b.leftAt }], at);
    if (typeof q === 'string') return null;
    sum += q.amount;
  }
  return sum;
}

/** 锁这几位的账单（来访已锁、按账单 id 升序），没开着的拒绝；返回按来访 id 找的账单 */
export async function lockBandBills(tx: Tx, visits: readonly { id: number; billId: number; billLockedAt: Date | null; visitNo: string }[]): Promise<Map<number, BandBill>> {
  const out = new Map<number, BandBill>();
  if (!visits.length) return out;
  const bills = await tx<{ id: number; status: string }[]>`
    SELECT id, status FROM bills WHERE id IN ${tx(visits.map((v) => Number(v.billId)))} ORDER BY id FOR UPDATE`;
  const status = new Map(bills.map((b) => [Number(b.id), b.status]));
  for (const v of visits) {
    if (status.get(Number(v.billId)) !== 'open') throw conflict('BILL_CLOSED', `来访 ${v.visitNo} 的账单已结束，不能再挂房费，请刷新`);
    out.set(Number(v.id), { billId: Number(v.billId), billLockedAt: v.billLockedAt, visitNo: v.visitNo });
  }
  return out;
}
