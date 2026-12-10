// 6 小时浴票 + 畅玩券（店主 2026-12-10，WQ1–WQ18，docs/PLAY_PASS.md）：规则与每位客人的畅玩券相关明细（只读，不加锁）。
// 按实际定票种（frontdesk/ticket-pick.ts）、娱乐结束挂账（usages.ts）、挂账（frontdesk/bills.ts）都经这里读；
// 只引用很轻的几样（设置、项目价），不引前台、开单即占用的模块，免得绕成环（前台的票价算法要用它）。
//
//   · 规则生效：开着、有畅玩券项目（规则里选的，或价目表「畅玩卷」那一项）且价大于 0；不生效时什么都不做，娱乐照价收。
//   · 随门票结（WQ5、WQ6、WQ16）：选了票种的客人，休闲娱乐里「免费」的那几类结束时挂的几行、新生乐园门票那一行，记原价、同一笔里自动折成 0
//     （自动折扣规则 play_pass、档 auto，与餐厅入口的「随门票结」同一个做法）；结账时按每张票有没有畅玩券定另收什么。
//   · 已随门票结、结账时规则不生效了（关了开关，「畅玩卷」停用 / 改名 / 改分类 / 价改成 0，重新导入认不出那一项，2026-12-11）：
//     那几行照价收（随票娱乐费），不能因为读不到就当没有（原来会把它们全免掉）。新生乐园门票那一项换了、停了也照样认已折成 0 的那几行。

import { defaultTier, tierPrice } from '@shared/catalog';
import { DEFAULT_PLAY_PASS_RULES, type PlayPassRules } from '@shared/play-pass';
import type { PickPlayPass } from '@shared/ticket-pick';
import type { Db, Tx } from '../db';
import { settingRow } from '../lib/store-settings';
import { loadPricedItems } from './pricing';

export const PLAY_PASS_KEY = 'play_pass_rules';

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

/**
 * 读规则与认出来的项目。规则关着时结账、挂账都用不上项目，不去读（也免得碰价目表的列）；
 * 后台设置页、统计、重提回读要看关着时认出来的是哪一项，传 withItems
 */
export async function loadPlayPass(db: Db, opts: { withItems?: boolean } = {}): Promise<PlayPassConfig> {
  const rules = await loadPlayPassRules(db);
  const usage = await settingRow<{ leisureTypes?: string[] }>(db, 'usage_rules');
  const leisureTypes = usage?.value.leisureTypes ?? [];
  const freeTypes = rules.freeTypes === null ? leisureTypes : rules.freeTypes.filter((t) => leisureTypes.includes(t));
  if (!rules.enabled && !opts.withItems) return { rules, passItem: null, parkItem: null, leisureTypes, freeTypes, active: false };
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
  a: { visitId: number; billId: number; date: string; at: Date; opKey: string; staffId: number; lines: { lineId: number; amount: number }[] },
): Promise<number> {
  if (!cfg.active || a.lines.length === 0 || !(await hasTicket(tx, a.visitId))) return 0;
  // 按需加载前台的自动折扣（静态引用会与前台绕成环）
  const { insertAutoDiscount } = await import('./frontdesk/index');
  let n = 0;
  for (const l of a.lines) {
    if (l.amount <= 0) continue;
    await insertAutoDiscount(tx, { lineId: l.lineId, billId: a.billId, amount: l.amount, rule: 'play_pass', reason: '随门票结', staffId: a.staffId, opKey: a.opKey, date: a.date, at: a.at });
    n++;
  }
  return n;
}

/**
 * 每位客人随门票结的娱乐、新生乐园门票、单独卖的畅玩卷（按时间分到每张票）。
 * 规则不生效时只放已随门票结（折成 0）的那几行、off 为 true：结账照价收（随票娱乐费）；一行都没有的客人不放
 */
export type PlayActivity = Pick<PickPlayPass, 'leisure' | 'parks' | 'manual' | 'off'>;

export async function loadPlayActivity(db: Db, cfg: PlayPassConfig, visitIds: number[]): Promise<Map<number, PlayActivity>> {
  const out = new Map<number, PlayActivity>();
  if (visitIds.length === 0) return out;
  const of = (id: number) => {
    let a = out.get(id);
    if (!a) out.set(id, (a = { leisure: [], parks: [], manual: [], ...(cfg.active ? {} : { off: true }) }));
    return a as { leisure: PlayActivity['leisure'][number][]; parks: PlayActivity['parks'][number][]; manual: PlayActivity['manual'][number][] };
  };
  // 随门票结的几行（自动折扣 play_pass 还在的）：娱乐按开台的时间（WQ14），新生乐园门票按挂上的时间。
  // 规则开没开都读：折成 0 的那几行结账时一定要有个去处（规则生效按每张票定畅玩券，不生效照价收）
  const zeroed = await db<{ visitId: number; amount: number; postedAt: Date; openedAt: Date | null; businessType: string | null; name: string }[]>`
    SELECT v.id AS visit_id, d.list_amount AS amount, l.posted_at, su.opened_at, sp.business_type, l.name
    FROM visits v
    JOIN bill_lines l ON l.bill_id = v.bill_id AND l.status = 'active'
    JOIN bill_line_discounts d ON d.line_id = l.id AND d.status = 'active' AND d.tier = 'auto' AND d.rule = 'play_pass'
    LEFT JOIN space_usage_charges uc ON uc.line_id = l.id
    LEFT JOIN space_usages su ON su.id = uc.usage_id
    LEFT JOIN spaces sp ON sp.id = su.space_id
    WHERE v.id IN ${db(visitIds)}
    ORDER BY l.posted_at, l.id`;
  for (const r of zeroed) {
    const a = of(Number(r.visitId));
    // 不是开台挂的那几行只有录新生乐园门票会折成 0（frontdesk/bills.ts）：后来换了、停了那一项也照样算录过
    if (!cfg.active) a.leisure.push({ at: new Date(r.openedAt ?? r.postedAt), amount: Number(r.amount), type: r.openedAt ? r.businessType || '休闲娱乐' : r.name });
    else if (r.openedAt) a.leisure.push({ at: new Date(r.openedAt), amount: Number(r.amount), type: r.businessType || '休闲娱乐' });
    else a.parks.push({ at: new Date(r.postedAt) });
  }
  // 单独卖的畅玩卷（照价收的那一行，WQ15：管它所在的那张票）；规则不生效时那一行照价收、不再管别的
  if (cfg.active && cfg.passItem) {
    const sold = await db<{ visitId: number; postedAt: Date; quantity: number }[]>`
      SELECT v.id AS visit_id, l.posted_at, l.quantity FROM visits v JOIN bill_lines l ON l.bill_id = v.bill_id
      WHERE v.id IN ${db(visitIds)} AND l.status = 'active' AND l.item_id = ${cfg.passItem.id}
      ORDER BY l.posted_at, l.id`;
    for (const r of sold) of(Number(r.visitId)).manual.push({ at: new Date(r.postedAt) });
  }
  return out;
}
