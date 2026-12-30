// 菜品 SKU 表第 3 批 3d（SM11，店主 2026-12-15「只留标准价」；SM28「更新版本就换」）：迁移 918 在有数据的库上升级——
//   · 菜只留一档价：有标准价的留标准价；没有的留最便宜的一档（同价按标准、专业、优选的先后），改记成「标准」；
//   · 本店价跟着只留那一档；删掉的每一档先写改价记录，每道受影响的菜写一条审计，菜品管理顶上列一次（点「知道了」清掉）；
//   · 按摩这类要技师的项目、只有一档标准价的菜、账单明细（已挂的「水煮鱼（优选）」）一行不动；前台「买角」对到菜的档位改成标准；
//   · 回滚脚本把删掉的档按改价记录放回去，再升级一次结果一样；再跑一次迁移什么都不做。
// 固定数字：水煮鱼 标准 38 / 优选 58 → 38；果盘 专业 52 / 优选 48 → 48；同价菜 专业 30 / 优选 30 → 30（留专业）；单档优选 20 → 20；
//   乙店本店价：水煮鱼 标准 40 / 优选 60 → 40，果盘 专业 55 / 优选 50 → 50。

import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/server/app';
import { hashPassword } from '../src/server/auth/password';
import { loadConfig } from '../src/server/config';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import type { DishesBoard } from '../src/shared/dishes';
import { api, login, oldSchema, PASSWORD, schemaWhere, TEST_DB } from './helpers';

const FILE = '918_dish_one_price.sql';
const DOWN = new URL('../docs/rollback/918_dish_one_price.down.sql', import.meta.url);
let sql: Sql;
let app: FastifyInstance | undefined;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await app?.close();
  await sql.end({ timeout: 5 });
});

interface Fixture {
  owner: number;
  store2: number;
  fish: number;
  fruit: number;
  even: number;
  single: number;
  tea: number;
  foot: number;
  line: number;
}

/** 918 之前的库（除了 918 别的迁移都执行过，和要升级的门店一样）：几道几档价的菜、一道一档的菜、一个按摩项目、乙店的本店价、买角代号、一行已挂的「水煮鱼（优选）」 */
async function oldStore(): Promise<Fixture> {
  sql = await oldSchema(sql, FILE, (s) => schemaWhere(s, (f) => f !== FILE));
  const [owner] = await sql<{ id: number }[]>`
    INSERT INTO staff (username, display_name, role, password_hash, must_change_password) VALUES ('owner', '老店主', 'owner', ${await hashPassword(PASSWORD)}, false) RETURNING id`;
  await sql`INSERT INTO staff (username, display_name, role, password_hash, must_change_password) VALUES ('clerk', '前台', 'clerk', ${await hashPassword(PASSWORD)}, false)`;
  const [hot] = await sql<{ id: number }[]>`INSERT INTO kitchen_stations (name, created_by) VALUES ('热菜', ${owner!.id}) RETURNING id`;
  const item = async (name: string, category: string, prices: [string, number][], opts: { tech?: boolean } = {}) => {
    const [row] = opts.tech
      ? await sql<{ id: number }[]>`INSERT INTO service_items (name, category, price, technician_required) VALUES (${name}, ${category}, ${prices[0]![1]}, true) RETURNING id`
      : await sql<{ id: number }[]>`
          INSERT INTO service_items (name, category, price, station_id, dining_outlet, dining_group)
          VALUES (${name}, ${category}, ${prices[0]![1]}, ${hot!.id}, 'restaurant', '餐饮') RETURNING id`;
    for (const [tier, price] of prices) await sql`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${row!.id}, ${tier}, ${price})`;
    return row!.id;
  };
  const fish = await item('水煮鱼', '餐饮', [
    ['standard', 3800],
    ['premium', 5800],
  ]);
  const fruit = await item('果盘', '餐饮', [
    ['professional', 5200],
    ['premium', 4800],
  ]);
  const even = await item('同价菜', '餐饮', [
    ['professional', 3000],
    ['premium', 3000],
  ]);
  const single = await item('单档优选', '餐饮', [['premium', 2000]]);
  const tea = await item('柠檬茶', '饮品', [['standard', 1500]]);
  const foot = await item(
    '足疗',
    '足疗',
    [
      ['standard', 19800],
      ['premium', 25800],
    ],
    { tech: true },
  );
  const [store2] = await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('U918', '乙店', 1) RETURNING id`;
  for (const [it, tier, price] of [
    [fish, 'standard', 4000],
    [fish, 'premium', 6000],
    [fruit, 'professional', 5500],
    [fruit, 'premium', 5000],
    [foot, 'premium', 26800],
  ] as const) {
    await sql`INSERT INTO service_item_store_prices (store_id, item_id, tier, price, updated_by) VALUES (${store2!.id}, ${it}, ${tier}, ${price}, ${owner!.id})`;
  }
  const codes = [
    { code: '1', itemId: fish, tier: 'premium' },
    { code: '2', itemId: foot, tier: 'premium' },
    { code: '3', itemId: tea, tier: 'standard' },
  ];
  await sql`INSERT INTO settings (key, value) VALUES ('frontdesk_rules', ${sql.json({ buyCodes: codes } as never)})
    ON CONFLICT (key) DO UPDATE SET value = jsonb_set(settings.value, '{buyCodes}', EXCLUDED.value -> 'buyCodes')`;
  await sql`INSERT INTO store_settings (store_id, key, value) VALUES (${store2!.id}, 'frontdesk_rules', ${sql.json({ buyCodes: [{ code: '7', itemId: fruit, tier: 'professional' }] } as never)})`;
  // 已挂的一行「水煮鱼（优选）」：账上照当时的名字、价钱、档位
  const [tag] = await sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone) VALUES ('U918', 'male') RETURNING id`;
  const [bill] = await sql<{ id: number }[]>`INSERT INTO bills (bill_no, kind, business_date, amount_cents, line_count) VALUES ('ZD-918', 'visit', CURRENT_DATE, 5800, 1) RETURNING id`;
  await sql`
    INSERT INTO visits (visit_no, bill_id, tag_id, zone, business_date, checked_in_at, checked_in_by, checkin_key)
    VALUES ('LF-918', ${bill!.id}, ${tag!.id}, 'male', CURRENT_DATE, now(), ${owner!.id}, ${randomUUID()})`;
  const [line] = await sql<{ id: number }[]>`
    INSERT INTO bill_lines (bill_id, source, item_id, tier, name, unit_price, quantity, amount, post_key, business_date, posted_by, posted_at)
    VALUES (${bill!.id}, 'dining', ${fish}, 'premium', '水煮鱼（优选）', 5800, 1, 5800, ${randomUUID()}, CURRENT_DATE, ${owner!.id}, now()) RETURNING id`;
  return { owner: owner!.id, store2: store2!.id, fish, fruit, even, single, tea, foot, line: line!.id };
}

const prices = async () =>
  (await sql<{ itemId: number; tier: string; price: number }[]>`SELECT item_id, tier, price FROM service_item_prices ORDER BY item_id, tier`).map((p) => `${p.itemId}|${p.tier}|${p.price}`);
const storePrices = async () =>
  (await sql<{ itemId: number; tier: string; price: number }[]>`SELECT item_id, tier, price FROM service_item_store_prices ORDER BY item_id, tier`).map((p) => `${p.itemId}|${p.tier}|${p.price}`);
const defaults = async () => (await sql<{ id: number; price: number }[]>`SELECT id, price FROM service_items ORDER BY id`).map((r) => `${r.id}|${r.price}`);
const buyCodes = async (f: Fixture) => {
  const [base] = await sql<{ value: { buyCodes: { code: string; tier: string }[] } }[]>`SELECT value FROM settings WHERE key = 'frontdesk_rules'`;
  const [store] = await sql<{ value: { buyCodes: { code: string; tier: string }[] } }[]>`SELECT value FROM store_settings WHERE store_id = ${f.store2} AND key = 'frontdesk_rules'`;
  return [...base!.value.buyCodes, ...store!.value.buyCodes].map((c) => `${c.code}:${c.tier}`);
};

describe('迁移 918：一道菜一个售价（SM11）', () => {
  it('只留标准价、没有的留最便宜的一档；本店价跟着；记改价记录、审计、清单；按摩、一档的菜、账单明细不动；回滚放回、再升级一样', async () => {
    const f = await oldStore();
    const before = { prices: await prices(), store: await storePrices(), defaults: await defaults() };
    const [lineBefore] = await sql`SELECT * FROM bill_lines WHERE id = ${f.line}`;

    expect(await migrate(sql)).toEqual([FILE]);

    // 全公司价：每道菜一档、记成标准
    expect(await prices()).toEqual([
      `${f.fish}|standard|3800`,
      `${f.fruit}|standard|4800`,
      `${f.even}|standard|3000`,
      `${f.single}|standard|2000`,
      `${f.tea}|standard|1500`,
      `${f.foot}|premium|25800`,
      `${f.foot}|standard|19800`,
    ]);
    // 默认价的缓存：果盘原来按专业 52，现在 48；同价菜原来就是 30
    expect(await defaults()).toEqual([`${f.fish}|3800`, `${f.fruit}|4800`, `${f.even}|3000`, `${f.single}|2000`, `${f.tea}|1500`, `${f.foot}|19800`]);
    // 本店价：水煮鱼留标准 40；果盘留优选那一档的 50、记成标准；按摩照旧
    expect(await storePrices()).toEqual([`${f.fish}|standard|4000`, `${f.fruit}|standard|5000`, `${f.foot}|premium|26800`]);
    // 账单明细一行不动
    expect(await sql`SELECT * FROM bill_lines WHERE id = ${f.line}`).toEqual([lineBefore]);

    // 改价记录：删掉的每一档一条，原来没有标准价的再记一条「新加 标准」；按摩、柠檬茶没有
    const changes = await sql<
      { itemId: number; tier: string; oldPrice: number | null; newPrice: number | null; source: string; storeId: number | null; basePrice: number | null; staffId: number | null }[]
    >`
      SELECT item_id, tier, old_price, new_price, source, store_id, base_price, staff_id FROM dish_price_changes ORDER BY id`;
    expect(changes.every((c) => c.staffId === null)).toBe(true);
    expect(changes.map((c) => `${c.itemId}|${c.tier}|${c.oldPrice}→${c.newPrice}|${c.source}|${c.storeId ?? '-'}|${c.basePrice ?? '-'}`)).toEqual([
      `${f.fish}|premium|5800→null|dishes|-|-`,
      `${f.fruit}|professional|5200→null|dishes|-|-`,
      `${f.fruit}|premium|4800→null|dishes|-|-`,
      `${f.even}|professional|3000→null|dishes|-|-`,
      `${f.even}|premium|3000→null|dishes|-|-`,
      `${f.single}|premium|2000→null|dishes|-|-`,
      `${f.fruit}|standard|null→4800|dishes|-|-`,
      `${f.even}|standard|null→3000|dishes|-|-`,
      `${f.single}|standard|null→2000|dishes|-|-`,
      `${f.fish}|premium|6000→null|store_price|${f.store2}|5800`,
      `${f.fruit}|professional|5500→null|store_price|${f.store2}|5200`,
      `${f.fruit}|premium|5000→null|store_price|${f.store2}|4800`,
      `${f.fruit}|standard|null→5000|store_price|${f.store2}|4800`,
    ]);

    // 审计：每道受影响的菜一条（柠檬茶、按摩没有）
    const audits = await sql<{ targetId: string; detail: { name: string; keptTier: string; keptPrice: number; dropped: { tier: string; price: number }[] } }[]>`
      SELECT target_id, detail FROM audit_logs WHERE action = 'dish_one_price' ORDER BY id`;
    expect(audits.map((a) => `${a.detail.name}|${a.detail.keptTier}|${a.detail.keptPrice}|${a.detail.dropped.map((d) => `${d.tier}:${d.price}`).join(',')}`)).toEqual([
      '水煮鱼|standard|3800|premium:5800',
      '果盘|premium|4800|professional:5200',
      '同价菜|professional|3000|premium:3000',
      '单档优选|premium|2000|',
    ]);
    expect(audits.map((a) => Number(a.targetId))).toEqual([f.fish, f.fruit, f.even, f.single]);
    // 买角代号：对到菜的档位改成标准；按摩、本来就是标准的不动
    expect(await buyCodes(f)).toEqual(['1:standard', '2:premium', '3:standard', '7:standard']);

    // 菜品管理顶上列一次；没有定价权限的不能点「知道了」；点了以后不再列，再点一次照样 ok、不多记审计
    app = await buildApp(sql, loadConfig({ databaseUrl: TEST_DB, env: 'test', logLevel: 'silent', integrations: { mock: true, liveConfigured: [] } }));
    const owner = await login(app, 'owner');
    const clerk = await login(app, 'clerk');
    const board = (await api(app, owner, 'GET', '/api/dining/dishes')).body as DishesBoard;
    expect(board.onePriceNotice!.items.map((i) => `${i.name}|${i.keptTier}|${i.keptPrice}|${i.dropped.length}`)).toEqual([
      '水煮鱼|standard|3800|1',
      '果盘|premium|4800|1',
      '同价菜|professional|3000|1',
      '单档优选|premium|2000|0',
    ]);
    expect(board.dishes.every((d) => d.prices.length === 1 && d.prices[0]!.tier === 'standard')).toBe(true);
    expect((await api(app, clerk, 'POST', '/api/dining/dishes/one-price-notice/ack')).status).toBe(403);
    const ack = await api(app, owner, 'POST', '/api/dining/dishes/one-price-notice/ack');
    expect(ack.status, JSON.stringify(ack.body)).toBe(200);
    expect(ack.body).toMatchObject({ ok: true, cleared: 4 });
    expect(((await api(app, owner, 'GET', '/api/dining/dishes')).body as DishesBoard).onePriceNotice).toBeNull();
    expect((await api(app, owner, 'POST', '/api/dining/dishes/one-price-notice/ack')).body).toMatchObject({ ok: true, cleared: 0 });
    expect((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'dish_one_price_notice_ack'`)[0]!.n).toBe(1);
    // 升级以后点水煮鱼：按售价收、不带档名（菜单上不带几档价）
    const menu = (await api(app, owner, 'GET', '/api/dining/menu')).body as { dishes: { name: string; price: number; prices?: unknown }[] };
    expect(menu.dishes.filter((d) => d.prices !== undefined)).toEqual([]);
    expect(menu.dishes.find((d) => d.name === '水煮鱼')!.price).toBe(3800);
    await app.close();
    app = undefined;

    // 回滚：删掉的档放回去（全公司价、本店价、默认价的缓存），再升级一次结果一样
    const after = { prices: await prices(), store: await storePrices(), defaults: await defaults() };
    const down = (await readFile(DOWN, 'utf8')).replace(/^(BEGIN|COMMIT);$/gm, '');
    await sql.begin((tx) => tx.unsafe(down));
    expect({ prices: await prices(), store: await storePrices(), defaults: await defaults() }).toEqual(before);
    expect(await sql`SELECT 1 FROM settings WHERE key = 'dish_one_price_notice'`).toEqual([]);
    expect(await migrate(sql)).toEqual([FILE]);
    expect({ prices: await prices(), store: await storePrices(), defaults: await defaults() }).toEqual(after);

    // 再跑一次什么都不做
    expect(await migrate(sql)).toEqual([]);
  });

  it('没有几档价的库：什么都不改、不写清单', async () => {
    sql = await oldSchema(sql, FILE, (s) => schemaWhere(s, (f) => f !== FILE));
    const [owner] = await sql<{ id: number }[]>`
      INSERT INTO staff (username, display_name, role, password_hash, must_change_password) VALUES ('owner', '老店主', 'owner', ${await hashPassword(PASSWORD)}, false) RETURNING id`;
    const [hot] = await sql<{ id: number }[]>`INSERT INTO kitchen_stations (name, created_by) VALUES ('热菜', ${owner!.id}) RETURNING id`;
    const [tea] = await sql<{ id: number }[]>`INSERT INTO service_items (name, category, price, station_id) VALUES ('柠檬茶', '饮品', 1500, ${hot!.id}) RETURNING id`;
    await sql`INSERT INTO service_item_prices (item_id, tier, price) VALUES (${tea!.id}, 'standard', 1500)`;
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await prices()).toEqual([`${tea!.id}|standard|1500`]);
    expect((await sql`SELECT count(*)::int AS n FROM dish_price_changes`)[0]!.n).toBe(0);
    expect((await sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'dish_one_price'`)[0]!.n).toBe(0);
    expect(await sql`SELECT 1 FROM settings WHERE key = 'dish_one_price_notice'`).toEqual([]);
  });
});
