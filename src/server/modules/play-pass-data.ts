// 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）：规则与每位客人的畅玩券相关明细（只读，不加锁）。
// 按实际定票种（frontdesk/ticket-pick.ts）、娱乐结束挂账（usages.ts）、挂账（frontdesk/bills.ts）都经这里读；
// 只引用很轻的几样（设置、项目价），不引前台、开单即占用的模块，免得绕成环（前台的票价算法要用它）。
//
//   · 规则生效：开着、有畅玩券项目（规则里选的，或价目表「畅玩卷」那一项）且价大于 0；不生效时什么都不做，娱乐照价收。
//   · 随门票结（WQ5、WQ6、WQ16）：选了票种的客人，休闲娱乐里「免费」的那几类结束时挂的几行、新生乐园门票那一行，记原价、同一笔里自动折成 0
//     （自动折扣规则 play_pass、档 auto，与餐厅入口的「随门票结」同一个做法）；结账时按每张票有没有畅玩券定另收什么。
//   · 已随门票结、结账时规则不生效了（关了开关，「畅玩卷」停用 / 改名 / 改分类 / 价改成 0，重新导入认不出那一项，2026-12-11）：
//     那几行照价收（随票娱乐费），不能因为读不到就当没有（原来会把它们全免掉）。新生乐园门票那一项换了、停了也照样认已折成 0 的那几行。
//   · 单独买的畅玩券买单时核算（店主 2026-12-11，WQ15）：挂上时同样折成 0（原因记 MANUAL_PASS_REASON，按原因认，不看此刻哪一项是畅玩卷），
//     结账时那张票收一张、并进门票；按套餐收的不另收。升级前照价挂了的那一行（没折成 0）照旧当「已收了钱的券」（manualPaid）。
//     manual 里每一行是一份：分几次挂、转单转过来的落在同一张票里，一张票只配一张，多出来的结账时照价收（ticket-pick.ts 的 passOf）。
//   · 团队套餐清单每人配了「畅玩卷」的（店主 2026-12-11，WQ19）：规则生效时，从入场起每份一张（team），玩不玩都收；
//     由团队分账（frontdesk/team-leave.ts）从门票里拆出来、按清单判给主手牌。

import { defaultTier, tierPrice } from '@shared/catalog';
import { DEFAULT_PLAY_PASS_RULES, type PlayPassRules } from '@shared/play-pass';
import type { PickPlayPass } from '@shared/ticket-pick';
import type { Db, Tx } from '../db';
import { currentStoreId } from '../lib/store-context';
import { settingRow } from '../lib/store-settings';
import { loadPricedItems } from './pricing';

export const PLAY_PASS_KEY = 'play_pass_rules';
/** 随门票结的自动折扣原因：娱乐、新生乐园门票 */
export const PLAY_PASS_REASON = '随门票结';
/** 单独买的畅玩券（随门票结、买单时核算，WQ15）：结账时按这个原因认出来 */
export const MANUAL_PASS_REASON = '单独买的畅玩券，买单时核算';

export async function loadPlayPassRules(db: Db): Promise<PlayPassRules> {
  const row = await settingRow<Partial<PlayPassRules>>(db, PLAY_PASS_KEY);
  return { ...DEFAULT_PLAY_PASS_RULES, ...row?.value };
}

export interface PlayPassItem {
  id: number;
  name: string;
  price: number;
}

/** 规则 + 认出来的畅玩券、新生乐园门票项目 + 随门票结的业态 */
export interface PlayPassConfig {
  rules: PlayPassRules;
  passItem: PlayPassItem | null;
  parkItem: PlayPassItem | null;
  /** 休闲娱乐页上的业态 */
  leisureTypes: string[];
  /** 随门票结的业态（规则选的，不选 = 休闲娱乐页上的全部） */
  freeTypes: string[];
  /** 规则生效（开着、有畅玩券项目且价大于 0） */
  active: boolean;
}

/** 价目表「畅玩卷」那一项（分类 ent.pass、名字带「畅玩」的第一个在用项目）；没有为 null */
export async function defaultPassItemId(db: Db): Promise<number | null> {
  const [row] = await db<{ id: number }[]>`
    SELECT id FROM service_items
    WHERE active AND catalog_category_code = 'ent.pass' AND name LIKE '%畅玩%'
    ORDER BY catalog_sort NULLS LAST, id LIMIT 1`;
  return row ? Number(row.id) : null;
}

/** 本店价格表里设为「按人按小时」的在用房型对应的业态（电竞房、拼豆房等归在房型里、不进台位 leisureTypes，仍参与畅玩券与「同时只开一台」，JG42/JG44） */
export async function personRoomTypesOf(db: Db): Promise<string[]> {
  const store = currentStoreId();
  const rows = await db<{ businessType: string }[]>`
    SELECT DISTINCT t.business_type
    FROM room_category_fee_plans p
    JOIN room_categories c ON c.id = p.category_id AND c.store_id = ${store} AND c.active AND c.deleted_at IS NULL
    LEFT JOIN room_groups g ON g.id = c.group_id AND g.store_id = ${store} AND g.deleted_at IS NULL
    CROSS JOIN LATERAL (
      SELECT unnest(c.business_types) AS business_type
      UNION
      SELECT s.business_type FROM spaces s WHERE s.store_id = ${store} AND s.active AND s.room_category_id = c.id
      UNION
      SELECT g.business_type WHERE g.business_type IS NOT NULL AND btrim(g.business_type) <> ''
    ) t
    WHERE p.store_id = ${store} AND p.price_mode = 'person' AND btrim(t.business_type) <> ''
    ORDER BY 1`;
  return rows.map((r) => r.businessType);
}

/** 休闲娱乐畅玩券与「一张手牌同时只开一台」覆盖的业态：台位（usage_rules.leisureTypes）∪ 价格表「按人按小时」房型业态 */
export async function leisureExclusiveTypesOf(db: Db, tableTypes: readonly string[]): Promise<string[]> {
  const personTypes = await personRoomTypesOf(db);
  return [...new Set([...tableTypes, ...personTypes])];
}

/**
 * 读规则与认出来的项目。规则关着时结账、挂账都用不上项目，不去读（也免得碰价目表、价格表的列，兼容早期迁移升级测试）；
 * 后台设置页、统计、重提回读要看关着时认出来的是哪一项，传 withItems
 */
export async function loadPlayPass(db: Db, opts: { withItems?: boolean } = {}): Promise<PlayPassConfig> {
  const rules = await loadPlayPassRules(db);
  const usage = await settingRow<{ leisureTypes?: string[] }>(db, 'usage_rules');
  const tableTypes = usage?.value.leisureTypes ?? [];
  if (!rules.enabled && !opts.withItems) {
    const freeTypes = rules.freeTypes === null ? tableTypes : rules.freeTypes.filter((t) => tableTypes.includes(t));
    return { rules, passItem: null, parkItem: null, leisureTypes: tableTypes, freeTypes, active: false };
  }
  const leisureTypes = await leisureExclusiveTypesOf(db, tableTypes);
  const freeTypes = rules.freeTypes === null ? leisureTypes : rules.freeTypes.filter((t) => leisureTypes.includes(t));
  const passId = rules.passItemId ?? (await defaultPassItemId(db));
  const ids = [passId, rules.parkItemId].filter((id): id is number => id !== null);
  const items = await loadPricedItems(db, ids);
  const itemOf = (id: number | null): PlayPassItem | null => {
    const it = id === null ? undefined : items.get(id);
    if (!it || !it.active) return null;
    const tier = defaultTier(it.prices);
    const price = tier ? tierPrice(it.prices, tier) : null;
    return price === null ? null : { id: Number(it.id), name: it.name, price };
  };
  const passItem = itemOf(passId);
  const parkItem = itemOf(rules.parkItemId);
  return { rules, passItem, parkItem, leisureTypes, freeTypes, active: rules.enabled && !!passItem && passItem.price > 0 };
}

/** 这位客人选了票种没有（随门票结只给选了票种的，WQ16）；调用方已锁来访 */
async function hasTicket(tx: Tx, visitId: number): Promise<boolean> {
  const [v] = await tx<{ ticketTypeId: number | null }[]>`SELECT ticket_type_id FROM visits WHERE id = ${visitId}`;
  return !!v && v.ticketTypeId !== null;
}

/**
 * 随门票结（WQ5、WQ6）：把这几行记成自动折扣（折成 0，规则 play_pass、档 auto），结账时按每张票有没有畅玩券定另收什么。
 * 调用方已锁来访、账单，在挂账的同一个事务里。规则不生效、没选票种的什么都不做（照价收）
 */
export async function zeroForPlayPass(
  tx: Tx,
  cfg: PlayPassConfig,
  a: { visitId: number; billId: number; date: string; at: Date; opKey: string; staffId: number; lines: { lineId: number; amount: number }[]; reason?: string },
): Promise<number> {
  if (!cfg.active || a.lines.length === 0 || !(await hasTicket(tx, a.visitId))) return 0;
  // 按需加载前台的自动折扣（静态引用会与前台绕成环）
  const { insertAutoDiscount } = await import('./frontdesk/index');
  let n = 0;
  for (const l of a.lines) {
    if (l.amount <= 0) continue;
    await insertAutoDiscount(tx, {
      lineId: l.lineId,
      billId: a.billId,
      amount: l.amount,
      rule: 'play_pass',
      reason: a.reason ?? PLAY_PASS_REASON,
      staffId: a.staffId,
      opKey: a.opKey,
      date: a.date,
      at: a.at,
    });
    n++;
  }
  return n;
}

/**
 * 每位客人随门票结的娱乐、新生乐园门票、单独卖的畅玩卷（按时间分到每张票）。
 * 规则不生效时只放已随门票结（折成 0）的那几行、off 为 true：结账照价收（随票娱乐费）；一行都没有的客人不放
 */
export type PlayActivity = Pick<PickPlayPass, 'leisure' | 'parks' | 'manual' | 'manualPaid' | 'team' | 'off'>;

export async function loadPlayActivity(db: Db, cfg: PlayPassConfig, visitIds: number[]): Promise<Map<number, PlayActivity>> {
  const out = new Map<number, PlayActivity>();
  if (visitIds.length === 0) return out;
  const of = (id: number) => {
    let a = out.get(id);
    if (!a) out.set(id, (a = { leisure: [], parks: [], manual: [], manualPaid: [], team: [], ...(cfg.active ? {} : { off: true }) }));
    return a as { leisure: PlayActivity['leisure'][number][]; parks: PlayActivity['parks'][number][]; manual: PlayActivity['manual'][number][]; manualPaid: { at: Date }[]; team: { at: Date }[] };
  };
  // 随门票结的几行（自动折扣 play_pass 还在的）：娱乐按开台的时间（WQ14），新生乐园门票、单独买的畅玩券按挂上的时间。
  // 规则开没开都读：折成 0 的那几行结账时一定要有个去处（规则生效按每张票定畅玩券，不生效照价收）。
  // 转单转过来的（WQ21）顺着转单记录找回最初那一行：开台的使用单、挂上的时间都按它（使用单的计费只追加，不改指向）
  const zeroed = await db<{ visitId: number; amount: number; postedAt: Date; openedAt: Date | null; businessType: string | null; name: string; reason: string }[]>`
    WITH RECURSIVE z AS (
      SELECT v.id AS visit_id, l.id AS line_id, d.list_amount AS amount, l.name, d.reason
      FROM visits v
      JOIN bill_lines l ON l.bill_id = v.bill_id AND l.status = 'active'
      JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active' AND d.tier = 'auto' AND d.rule = 'play_pass'
      WHERE v.id IN ${db(visitIds)}
    ), src AS (
      SELECT z.line_id, z.line_id AS from_id, z.visit_id AS from_visit, 0 AS depth FROM z
      UNION ALL
      SELECT s.line_id, m.from_line_id, m.from_visit_id, s.depth + 1
      FROM src s JOIN bill_line_moves m ON m.to_visit_id = s.from_visit AND m.to_line_id = s.from_id
      WHERE s.depth < 20
    )
    SELECT z.visit_id, z.amount, z.name, z.reason, o.posted_at, u.opened_at, u.business_type
    FROM z
    CROSS JOIN LATERAL (SELECT l0.posted_at FROM src s JOIN bill_lines l0 ON l0.id = s.from_id WHERE s.line_id = z.line_id ORDER BY s.depth DESC LIMIT 1) o
    LEFT JOIN LATERAL (
      -- 按人按小时（5e-3b-2，迁移 1012）：一段一条的按这一位登记的时刻算（后加进来的不按开台算到前一张票上，Codex #796）
      SELECT coalesce(g.joined_at, su.opened_at) AS opened_at, sp.business_type
      FROM src s JOIN space_usage_charges uc ON uc.line_id = s.from_id JOIN space_usages su ON su.id = uc.usage_id JOIN spaces sp ON sp.id = su.space_id
        LEFT JOIN space_usage_guests g ON g.id = uc.guest_id
      WHERE s.line_id = z.line_id ORDER BY s.depth LIMIT 1
    ) u ON true
    ORDER BY o.posted_at, z.line_id`;
  for (const r of zeroed) {
    const a = of(Number(r.visitId));
    // 不是开台挂的那几行：单独买的畅玩券按原因认（WQ15），其余的是录新生乐园门票折的（frontdesk/bills.ts）——后来换了、停了那一项也照样算
    if (!cfg.active) a.leisure.push({ at: new Date(r.openedAt ?? r.postedAt), amount: Number(r.amount), type: r.openedAt ? r.businessType || '休闲娱乐' : r.name });
    else if (r.openedAt) a.leisure.push({ at: new Date(r.openedAt), amount: Number(r.amount), type: r.businessType || '休闲娱乐' });
    else if (r.reason === MANUAL_PASS_REASON) a.manual.push({ at: new Date(r.postedAt) });
    else a.parks.push({ at: new Date(r.postedAt) });
  }
  // 升级前单独卖、照价挂了的畅玩卷（没折成 0 的那一行，已经收了钱）：管它所在的那张票；规则不生效时那一行照价收、不再管别的
  if (cfg.active && cfg.passItem) {
    const sold = await db<{ visitId: number; postedAt: Date }[]>`
      SELECT v.id AS visit_id, l.posted_at FROM visits v JOIN bill_lines l ON l.bill_id = v.bill_id
      WHERE v.id IN ${db(visitIds)} AND l.status = 'active' AND l.item_id = ${cfg.passItem.id}
        AND NOT EXISTS (SELECT 1 FROM bill_line_discounts d WHERE d.line_id = l.id AND d.status = 'active' AND d.rule = 'play_pass')
      ORDER BY l.posted_at, l.id`;
    for (const r of sold) of(Number(r.visitId)).manualPaid.push({ at: new Date(r.postedAt) });
    // 团队套餐清单（1206-10，同行组抄来的 master_cover_rules.lines）里每人配的畅玩卷：从入场起每份一张（第 2 份起每 24 小时一张）
    const teams = await db<{ visitId: number; checkedInAt: Date; lines: { kind?: string; refId?: number; qty?: number }[] }[]>`
      SELECT v.id AS visit_id, v.checked_in_at, g.master_cover_rules -> 'lines' AS lines
      FROM visits v JOIN visit_groups g ON g.id = v.group_id
      WHERE v.id IN ${db(visitIds)} AND g.group_booking_id IS NOT NULL AND jsonb_typeof(g.master_cover_rules -> 'lines') = 'array'`;
    for (const r of teams) {
      const qty = teamPassQty(r.lines, cfg.passItem.id);
      for (let i = 0; i < qty; i++) of(Number(r.visitId)).team.push({ at: new Date(new Date(r.checkedInAt).getTime() + i * 86_400_000) });
    }
  }
  return out;
}

/** 团队套餐清单里每人配了几份畅玩卷（项目编号对得上的那几行，最多 10 份） */
export function teamPassQty(lines: readonly { kind?: string; refId?: number; qty?: number }[] | null | undefined, passItemId: number): number {
  const n = (lines ?? []).filter((l) => l.kind === 'item' && Number(l.refId) === passItemId).reduce((sum, l) => sum + Math.max(0, Math.floor(Number(l.qty) || 0)), 0);
  return Math.min(10, n);
}
