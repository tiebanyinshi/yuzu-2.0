// 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）：后台「价目与套餐 → 畅玩券」页的规则、统计，娱乐接待台录新生乐园门票。
// 价钱只在价目表「畅玩卷」那一行管（WQ11）；规则与每位客人的明细在 play-pass-data.ts，算法在 @shared/ticket-pick。
//
//   · 录新生乐园门票（POST /api/leisure/park-tickets，操作编号类型 bill_post，「结果待确认」与前台挂账同一套）：
//     锁来访 → 核对还是这张牌、选了票种、没有开着的休闲娱乐设备（一张手牌同时只一个项目，WQ10）→ 挂账（postChargesTx：账单 → …）；
//     挂上的那一行随门票结（postChargesTx 里按后台设的项目折成 0）。加锁顺序与前台挂账一样：来访 → 账单。
//   · 统计（WQ12）：一段营业日里结了账的（没反结账的）结账单上记的每张票的畅玩券、随门票结的娱乐、随票娱乐费、新生乐园门票。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeTagCode } from '@shared/frontdesk';
import type { PlayPassRules, PlayPassSource, PlayPassStats, PlayPassView } from '@shared/play-pass';
import { cardPassAmounts } from '@shared/ticket-pick';
import { defaultTier, tierPrice } from '@shared/catalog';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { badRequest, conflict, unprocessable } from '../lib/errors';
import { checkDateRange } from '../lib/dates';
import { saveRuleSetting } from '../lib/rule-settings';
import { currentStoreId } from '../lib/store-context';
import { parse } from '../lib/validate';
import { assertOpen, hashRequest, loadBills, lockVisits, runIdempotent } from './frontdesk/index';
import { loadPlayPass, loadPlayPassRules, PLAY_PASS_KEY } from './play-pass-data';
import { loadPricedItems } from './pricing';

// ───────────────────────── 规则 ─────────────────────────

const RulesInput = z.object({
  enabled: z.boolean('开关不正确'),
  freeTypes: z.array(z.string().trim().min(1).max(8), '请选择哪几类娱乐免费').max(20).nullable(),
  passItemId: z.number('畅玩券项目不正确').int().positive().nullable(),
  parkItemId: z.number('新生乐园门票项目不正确').int().positive().nullable(),
  autoSwap: z.boolean('自动换开关不正确'),
});

/** 可选当畅玩券、新生乐园门票的项目：在用的、不要技师的、不是房费餐饮的（娱乐类的排前面） */
async function pickableItems(db: Db): Promise<PlayPassView['items']> {
  const rows = await db<{ id: number; category: string; code: string | null }[]>`
    SELECT id, category, catalog_category_code AS code FROM service_items
    WHERE active AND NOT technician_required AND category NOT IN ('餐饮', '入场') ORDER BY (catalog_category_code LIKE 'ent.%') DESC NULLS LAST, category, sort_order, id LIMIT 200`;
  const priced = await loadPricedItems(
    db,
    rows.map((r) => Number(r.id)),
  );
  return rows.flatMap((r) => {
    const it = priced.get(Number(r.id));
    const tier = it ? defaultTier(it.prices) : null;
    const price = it && tier ? tierPrice(it.prices, tier) : null;
    return it && price !== null ? [{ id: Number(it.id), name: it.name, price, category: r.category || '其他' }] : [];
  });
}

export async function playPassView(db: Db): Promise<PlayPassView> {
  const cfg = await loadPlayPass(db, { withItems: true });
  return { rules: cfg.rules, passItem: cfg.passItem, parkItem: cfg.parkItem, leisureTypes: cfg.leisureTypes, items: await pickableItems(db), active: cfg.active };
}

async function savePlayPassRules(deps: Deps, raw: unknown, ctx: OpContext): Promise<PlayPassView> {
  const next = parse(RulesInput, raw);
  if (next.passItemId !== null && next.passItemId === next.parkItemId) throw badRequest('畅玩券与新生乐园门票不能是同一个项目');
  const items = await loadPricedItems(
    deps.sql,
    [next.passItemId, next.parkItemId].filter((id): id is number => id !== null),
  );
  for (const [id, what] of [
    [next.passItemId, '畅玩券'],
    [next.parkItemId, '新生乐园门票'],
  ] as const) {
    if (id === null) continue;
    const it = items.get(id);
    if (!it || !it.active) throw unprocessable('PLAY_PASS_ITEM', `选的${what}项目不存在或已停用，请重新选择`);
    if (it.technicianRequired) throw unprocessable('PLAY_PASS_ITEM', `「${it.name}」是技师项目，不能当${what}`);
  }
  await saveRuleSetting<PlayPassRules>(deps.sql, PLAY_PASS_KEY, loadPlayPassRules, () => ({ ...next, freeTypes: next.freeTypes === null ? null : [...new Set(next.freeTypes)] }), ctx);
  return playPassView(deps.sql);
}

// ───────────────────────── 统计 ─────────────────────────

const StatsQuery = z.object({ from: z.iso.date('开始日期不正确'), to: z.iso.date('结束日期不正确') });

type DetailCard = { pass?: { source: PlayPassSource; amount: number; extra?: { count: number; amount: number } } | null; leisure?: { amount: number; charged: number } | null };

export async function playPassStats(db: Db, from: string, to: string): Promise<PlayPassStats> {
  checkDateRange(from, to);
  const cfg = await loadPlayPass(db, { withItems: true });
  const store = currentStoreId();
  // 结了账、没反结账的结账单上记的每张票
  const details = await db<{ detail: { cards?: DetailCard[] } | null }[]>`
    SELECT cb.ticket_detail AS detail FROM checkout_bills cb JOIN checkouts c ON c.id = cb.checkout_id JOIN visits v ON v.id = cb.visit_id
    WHERE c.status = 'completed' AND c.business_date BETWEEN ${from} AND ${to} AND v.store_id = ${store} AND cb.ticket_detail IS NOT NULL`;
  const bySource = new Map<PlayPassSource, { count: number; amount: number }>();
  const add = (s: PlayPassSource, amount: number) => {
    const cur = bySource.get(s) ?? { count: 0, amount: 0 };
    bySource.set(s, { count: cur.count + 1, amount: cur.amount + amount });
  };
  for (const d of details) {
    for (const c of d.detail?.cards ?? []) {
      // 套餐含的按现在的券价折算（报表拆开看，WQ8）；单独买、买单时核算的（WQ15）、团队套餐含的（WQ19）按结账时收的算；
      // 单独买、按套餐收了的（收 0）算在套餐里；一张票配不下、多出来照价收的（extra）每张算一张单独买的
      const parts = cardPassAmounts(c);
      const extra = c.pass?.extra && c.pass.extra.count > 0 ? c.pass.extra.count : 0;
      const main = parts.length > extra ? parts[0]! : 0;
      if (c.pass?.source === 'package') add('package', cfg.passItem?.price ?? 0);
      else if (c.pass && c.pass.source !== 'manual') add(c.pass.source, main);
      else if (c.pass?.source === 'manual' && main > 0) add('manual', main);
      for (const amount of extra ? parts.slice(-extra) : []) add('manual', amount);
    }
  }
  if (cfg.passItem) {
    // 升级前单独卖、照价挂的那一行（没折成 0，挂上就收了钱）：按那一行的实收算
    const [sold] = await db<{ count: number; amount: number }[]>`
      SELECT count(*)::int AS count, coalesce(sum(l.amount), 0)::bigint AS amount
      FROM bill_lines l JOIN bills b ON b.id = l.bill_id
      WHERE l.item_id = ${cfg.passItem.id} AND l.status = 'active' AND l.business_date BETWEEN ${from} AND ${to} AND b.store_id = ${store}
        AND NOT EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'play_pass')`;
    const cur = bySource.get('manual') ?? { count: 0, amount: 0 };
    if (Number(sold!.count) > 0) bySource.set('manual', { count: cur.count + Number(sold!.count), amount: cur.amount + Number(sold!.amount) });
  }
  // 随门票结的娱乐（记原价的那几行，按业态）、随票娱乐费、新生乐园门票
  // 转单转过的（WQ21）顺着转单记录找回最初那一行的使用单
  const leisure = await db<{ businessType: string; count: number; amount: number }[]>`
    WITH RECURSIVE z AS (
      SELECT l.id AS line_id, v.id AS visit_id, d.list_amount AS amount
      FROM bill_line_discounts d JOIN bill_lines l ON l.id = d.line_id JOIN bills b ON b.id = l.bill_id JOIN visits v ON v.bill_id = l.bill_id
      WHERE d.rule = 'play_pass' AND d.status = 'active' AND l.status = 'active' AND l.business_date BETWEEN ${from} AND ${to} AND b.store_id = ${store}
    ), src AS (
      SELECT z.line_id, z.line_id AS from_id, z.visit_id AS from_visit, 0 AS depth FROM z
      UNION ALL
      SELECT s.line_id, m.from_line_id, m.from_visit_id, s.depth + 1
      FROM src s JOIN bill_line_moves m ON m.to_visit_id = s.from_visit AND m.to_line_id = s.from_id
      WHERE s.depth < 20
    )
    SELECT coalesce(nullif(u.business_type, ''), '休闲娱乐') AS business_type, count(DISTINCT u.usage_id)::int AS count, sum(z.amount)::bigint AS amount
    FROM z
    JOIN LATERAL (
      SELECT su.id AS usage_id, sp.business_type
      FROM src s JOIN space_usage_charges uc ON uc.line_id = s.from_id JOIN space_usages su ON su.id = uc.usage_id JOIN spaces sp ON sp.id = su.space_id
      WHERE s.line_id = z.line_id ORDER BY s.depth LIMIT 1
    ) u ON true
    GROUP BY 1 ORDER BY 3 DESC, 1`;
  const [extra] = await db<{ count: number; amount: number }[]>`
    SELECT count(*)::int AS count, coalesce(sum(l.amount), 0)::bigint AS amount FROM bill_lines l JOIN bills b ON b.id = l.bill_id
    WHERE l.charge_kind = 'leisure_extra' AND l.status = 'active' AND l.business_date BETWEEN ${from} AND ${to} AND b.store_id = ${store}`;
  const [parks] = cfg.parkItem
    ? await db<{ n: number }[]>`
        SELECT count(*)::int AS n FROM bill_lines l JOIN bills b ON b.id = l.bill_id
        WHERE l.item_id = ${cfg.parkItem.id} AND l.status = 'active' AND l.business_date BETWEEN ${from} AND ${to} AND b.store_id = ${store}`
    : [{ n: 0 }];
  const order: PlayPassSource[] = ['package', 'manual', 'team', 'auto', 'park'];
  return {
    from,
    to,
    sources: order.flatMap((s) => (bySource.has(s) ? [{ source: s, ...bySource.get(s)! }] : [])),
    leisure: leisure.map((r) => ({ businessType: r.businessType, count: Number(r.count), amount: Number(r.amount) })),
    leisureExtra: { count: Number(extra!.count), amount: Number(extra!.amount) },
    parkTickets: Number(parks!.n),
  };
}

// ───────────────────────── 录新生乐园门票 ─────────────────────────

const ParkInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  tagCode: z.string('请先刷手牌').trim().min(1, '请先刷手牌').max(32),
});

export interface ParkTicketResult {
  visitId: number;
  tagCode: string;
  name: string;
  /** 记的原价（随门票结，折成 0） */
  amount: number;
}

export async function recordParkTicket(deps: Deps, raw: unknown, ctx: OpContext): Promise<ParkTicketResult> {
  const input = parse(ParkInput, raw);
  const tagCode = normalizeTagCode(input.tagCode);
  const requestHash = hashRequest({ op: 'park_ticket', tagCode });
  let result!: ParkTicketResult;
  await runIdempotent(deps, { key: input.clientKey, opType: 'bill_post', requestHash }, async (tx) => {
    const cfg = await loadPlayPass(tx);
    if (!cfg.active) throw unprocessable('PLAY_PASS_OFF', '畅玩券规则没开或还没配置（后台「价目与套餐 → 畅玩券」），不能录新生乐园门票');
    const park = cfg.parkItem;
    if (!park) throw unprocessable('PARK_ITEM_UNSET', '还没设哪一项是新生乐园门票（后台「价目与套餐 → 畅玩券」）');
    // 这张牌上在店的客人；锁来访（与挂账同一个顺序：来访 → 账单），锁住以后再核对牌、票种、有没有开着的设备
    const [peek] = await tx<{ id: number }[]>`
      SELECT v.id FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE t.code = ${tagCode} AND v.status = 'open' AND t.store_id = ${currentStoreId()}`;
    if (!peek) throw conflict('TAG_NOT_IN_STORE', `手牌 ${tagCode} 没有在店客人，请核对牌号`);
    const visit = (await lockVisits(tx, [Number(peek.id)])).get(Number(peek.id))!;
    assertOpen(visit);
    const [now] = await tx<{ code: string; ticketTypeId: number | null }[]>`
      SELECT t.code, v.ticket_type_id FROM visits v JOIN hand_tags t ON t.id = v.tag_id WHERE v.id = ${visit.id}`;
    if (normalizeTagCode(now?.code ?? '') !== tagCode) throw conflict('VISIT_CHANGED', `手牌 ${tagCode} 现在是另一位客人了，请重新刷牌`);
    if (now!.ticketTypeId === null) throw unprocessable('TICKET_REQUIRED', `手牌 ${now!.code} 还没选票种：新生乐园门票随门票结，先在前台选票种`);
    // 一张手牌同时只一个项目（WQ10）：还有开着的休闲娱乐台位或按人按小时房型的先结束 / 移出那一台
    const [open] = await tx<{ code: string }[]>`
      SELECT sp.code FROM space_usages u JOIN spaces sp ON sp.id = u.space_id
      WHERE u.status = 'open'
        AND (${cfg.leisureTypes.length ? tx`sp.business_type IN ${tx(cfg.leisureTypes)} OR` : tx``} (u.price->'plan'->>'mode') = 'person')
        AND (
          EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id AND g.visit_id = ${visit.id} AND g.left_at IS NULL)
          OR (u.visit_id = ${visit.id} AND NOT EXISTS (SELECT 1 FROM space_usage_guests g WHERE g.usage_id = u.id))
        )
      LIMIT 1`;
    if (open) throw conflict('TAG_USAGE_OPEN', `手牌 ${now!.code} 还在用 ${open.code}，一张手牌同时只能一个项目：先结束那一台，再录新生乐园门票`);
    const { postChargesTx, PostInput } = await loadBills();
    await postChargesTx(
      tx,
      deps,
      visit.id,
      parse(PostInput, { clientKey: input.clientKey, lines: [{ itemId: park.id, quantity: 1 }], customLines: [], expectedTotal: park.price }),
      { key: input.clientKey, requestHash, backfill: null },
      ctx,
    );
    result = { visitId: visit.id, tagCode: now!.code, name: park.name, amount: park.price };
    return visit.id;
  });
  if (!result) {
    // 原样重提：上一次已经录上了，照这一刻的设置回给页面
    const cfg = await loadPlayPass(deps.sql, { withItems: true });
    const [v] = await deps.sql<{ id: number }[]>`SELECT ref_id AS id FROM idempotency_keys WHERE key = ${input.clientKey}`;
    result = { visitId: Number(v?.id ?? 0), tagCode, name: cfg.parkItem?.name ?? '新生乐园门票', amount: cfg.parkItem?.price ?? 0 };
  }
  return result;
}

export function registerPlayPassRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 后台「价目与套餐 → 畅玩券」：与价目表同一组岗位
  app.get('/api/admin/play-pass', { preHandler: guardAny('catalog.manage', 'settings.manage') }, async () => playPassView(sql));
  app.put('/api/admin/play-pass', { preHandler: guard('catalog.manage') }, async (req) => savePlayPassRules(deps, req.body, ctxOf(req)));
  app.get('/api/admin/play-pass/stats', { preHandler: guardAny('catalog.manage', 'settings.manage', 'report.executive') }, async (req) => {
    const q = parse(StatsQuery, req.query);
    return playPassStats(sql, q.from, q.to);
  });
  // 娱乐接待台：开单、结束沿用「客房入住、退房」（usages.ts）；看能不能录、录新生乐园门票
  app.get('/api/leisure/park', { preHandler: guardAny('room.operate', 'frontdesk.read') }, async () => {
    const cfg = await loadPlayPass(sql);
    return { active: cfg.active, parkItem: cfg.parkItem, passPrice: cfg.passItem?.price ?? null };
  });
  app.post('/api/leisure/park-tickets', { preHandler: guard('frontdesk.operate') }, async (req) => recordParkTicket(deps, req.body, ctxOf(req)));
}
