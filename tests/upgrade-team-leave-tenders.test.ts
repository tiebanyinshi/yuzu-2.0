// 迁移 1137、1138（团员结账收会员卡、团购券、挂账、港元，店主 2026-12-18 CX100）升级与回滚：
//   · 升级前就押着的预付、开着的应收、登记着的团购券：新列都是空或默认值，约束全部校验过，照旧能退、能作废、能撤；
//   · 约束：照原方式转记只许会员卡、挂账的「预付当前消费」；挂账一定写协议单位；港元五列一起有、只有现金能有、折合不少于收款加找零；
//   · 新列写了就不能改；团购券离场时抵了多少只许在登记着时写一次；
//   · 迁移原文再跑一遍不报错、不多改；回滚（先 1138 再 1137）把列、约束、保护函数退回去，再升级照样能跑；
//   · 有照原方式转记、港元、团购券离场抵扣、挂账说明的数据时回滚中止，什么都不动。
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate, splitSimpleStatements } from '../src/server/migrate';
import { schemaWhere, TEST_DB } from './helpers';

const UP = '1137_team_leave_tenders.sql';
const VALIDATE = '1138_team_leave_tenders_validate.sql';
// 之后靠这一对的列放宽押金约束的迁移（1141、1142 团员结账收会员卡，CX103）：照真实的先后跟在后面升、倒着回滚
const LATER = ['1141_team_leave_wallet_carry.sql', '1142_team_leave_wallet_carry_validate.sql'];
let sql: Sql;

const fileOf = (dir: string, f: string) => readFile(new URL(`${dir}/${f}`, import.meta.url), 'utf8');
/** 脚本自带 BEGIN / COMMIT（在 psql 里跑到一半报错整份不算）：用例里放进一个事务，效果一样 */
const rollback = async (f: string) => {
  const text = (await fileOf('../docs/rollback', f.replace('.sql', '.down.sql'))).replace(/^(BEGIN|COMMIT);$/gm, '');
  await sql.begin((tx) => tx.unsafe(text));
};
/** 这一对迁移加的列、约束、索引与三个保护函数的原文（比回滚前后用） */
const shape = async () => {
  const cols = await sql<{ c: string }[]>`
    SELECT table_name || '.' || column_name AS c FROM information_schema.columns
    WHERE table_schema = 'public' AND (table_name, column_name) IN (('tag_deposits', 'carried'), ('tag_deposits', 'ar_account_id'), ('tag_deposits', 'fx_currency'), ('tag_deposits', 'fx_tendered'),
      ('tag_deposits', 'fx_rate_ppm'), ('tag_deposits', 'fx_worth'), ('tag_deposits', 'fx_change'), ('ar_charges', 'note'), ('visit_group_buys', 'leave_cents')) ORDER BY 1`;
  const cons = await sql<{ c: string; ok: boolean }[]>`
    SELECT conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS c, convalidated AS ok FROM pg_constraint
    WHERE conrelid IN ('tag_deposits'::regclass, 'ar_charges'::regclass, 'visit_group_buys'::regclass) ORDER BY 1`;
  const idx = await sql<{ c: string }[]>`SELECT indexname AS c FROM pg_indexes WHERE tablename IN ('tag_deposits', 'ar_charges', 'visit_group_buys') ORDER BY 1`;
  const fns = await sql<{ c: string }[]>`
    SELECT p.prosrc AS c FROM pg_proc p WHERE p.proname IN ('yuzu_tag_deposit_guard', 'yuzu_ar_charge_guard', 'yuzu_group_buy_hold_guard') ORDER BY p.proname`;
  return { cols: cols.map((r) => r.c), cons: cons.map((r) => r.c), loose: cons.filter((r) => !r.ok).map((r) => r.c), idx: idx.map((r) => r.c), fns: fns.map((r) => r.c.replace(/\s+/g, ' ').trim()) };
};

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 1137、1138 · 团员结账四种付款的列', () => {
  it('旧数据升级后照旧能用；约束与保护；重复执行；回滚、再升级；有数据时回滚中止', async () => {
    await schemaWhere(sql, (f) => f !== UP && f !== VALIDATE && !LATER.includes(f));
    const old = await shape();
    expect(old.cols).toEqual([]);

    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_clerk1137', '收银', 'clerk', 'x') RETURNING id`;
    const by = staff!.id;
    const [tag] = await sql<{ id: number }[]>`INSERT INTO hand_tags (code, zone, kind) VALUES ('U1137', 'male', 'normal') RETURNING id`;
    const [bill] = await sql<{ id: number }[]>`INSERT INTO bills (bill_no, kind, business_date, opened_at) VALUES ('ZD-U-1137', 'visit', current_date, now()) RETURNING id`;
    const [visit] = await sql<{ id: number }[]>`
      INSERT INTO visits (visit_no, bill_id, tag_id, zone, business_date, checked_in_at, checked_in_by, checkin_key)
      VALUES ('LF-U-1137', ${bill!.id}, ${tag!.id}, 'male', current_date, now(), ${by}, ${randomUUID()}) RETURNING id`;
    const v = visit!.id;
    const [acc] = await sql<{ id: number }[]>`INSERT INTO ar_accounts (code, name, created_by) VALUES ('U1137', '协议单位', ${by}) RETURNING id`;
    /** 一笔预付：extra 是新列（升级后才有） */
    const deposit = (no: string, extra: Record<string, unknown> = {}) =>
      sql`INSERT INTO tag_deposits ${sql({
        deposit_no: no,
        visit_id: v,
        method: 'cash',
        amount: 8800,
        reason: '预付当前消费',
        client_key: randomUUID(),
        business_date: '2026-12-24',
        staff_id: by,
        kind: 'current_bill_prepay',
        payer_note: '团员离场自付',
        ...extra,
      })}`;
    const refund = (no: string) =>
      sql`UPDATE tag_deposits SET status = 'refunded', refund_kind = 'manual', refund_business_date = '2026-12-24', refunded_at = now(), refunded_by = ${by} WHERE deposit_no = ${no}`;
    const coupon = async (codeNo: string) =>
      (
        await sql<{ id: number }[]>`
          INSERT INTO visit_group_buys (visit_id, platform, code, face_cents, client_key, business_date, created_by)
          VALUES (${v}, 'meituan', ${codeNo}, 8800, ${randomUUID()}, '2026-12-24', ${by}) RETURNING id`
      )[0]!.id;
    // 升级以前：押着的现金预付、还没回款的应收、登记着的团购券
    await deposit('YJ-U-1');
    await deposit('YJ-U-2');
    const [co] = await sql<{ id: number }[]>`
      INSERT INTO checkouts (checkout_no, client_key, total_amount, paid_amount, business_date, operator_id, created_at) VALUES ('JZ-U-1137', ${randomUUID()}, 100, 100, '2026-12-24', ${by}, now()) RETURNING id`;
    const [pay] = await sql<{ id: number }[]>`INSERT INTO checkout_payments (checkout_id, method, amount, ref, ar_account_id) VALUES (${co!.id}, 'on_account', 100, '张三', ${acc!.id}) RETURNING id`;
    const [ar] = await sql<{ id: number }[]>`
      INSERT INTO ar_charges (account_id, checkout_id, payment_id, amount_cents, business_date, signer, created_by) VALUES (${acc!.id}, ${co!.id}, ${pay!.id}, 100, '2026-12-24', '张三', ${by}) RETURNING id`;
    const gb1 = await coupon('AAAA000001');
    const gb2 = await coupon('AAAA000002');

    expect(await migrate(sql)).toEqual([UP, VALIDATE, ...LATER]);
    const up = await shape();
    expect(up.cols).toHaveLength(9);
    expect(up.loose).toEqual([]);
    expect(await sql`SELECT carried, ar_account_id, fx_currency, fx_tendered, fx_rate_ppm, fx_worth, fx_change FROM tag_deposits WHERE deposit_no = 'YJ-U-1'`).toEqual([
      { carried: false, arAccountId: null, fxCurrency: null, fxTendered: null, fxRatePpm: null, fxWorth: null, fxChange: null },
    ]);
    expect(await sql`SELECT note FROM ar_charges`).toEqual([{ note: '' }]);
    expect(await sql`SELECT leave_cents FROM visit_group_buys`).toEqual([{ leaveCents: null }, { leaveCents: null }]);
    // 旧预付照旧能退、旧券照旧能撤
    await refund('YJ-U-1');
    await sql`UPDATE visit_group_buys SET status = 'removed', removed_by = ${by}, removed_at = now(), remove_reason = '客人不用了' WHERE id = ${gb2}`;

    // 约束
    const hkd = { fx_currency: 'HKD', fx_tendered: 10000, fx_rate_ppm: 920000, fx_worth: 9200, fx_change: 400 };
    for (const [bad, name] of [
      [{ carried: true }, 'tag_deposits_carried_chk'],
      [{ carried: true, method: 'on_account', ar_account_id: acc!.id, kind: 'deposit' }, 'tag_deposits_carried_chk'],
      [{ method: 'on_account', carried: true }, 'tag_deposits_account_chk'],
      [{ method: 'on_account', ar_account_id: acc!.id }, 'tag_deposits_account_chk'],
      [{ ar_account_id: acc!.id }, 'tag_deposits_account_chk'],
      [{ ...hkd, method: 'bank_card' }, 'tag_deposits_fx_chk'],
      [{ ...hkd, fx_currency: 'USD' }, 'tag_deposits_fx_chk'],
      [{ ...hkd, fx_change: null }, 'tag_deposits_fx_chk'],
      [{ ...hkd, fx_change: 401 }, 'tag_deposits_fx_chk'],
      [{ ...hkd, fx_tendered: 0 }, 'tag_deposits_fx_chk'],
      [{ method: 'cheque' }, 'tag_deposits_method_check'],
    ] as const) {
      await expect(deposit(`YJ-BAD-${name}`, bad), JSON.stringify(bad)).rejects.toThrow(new RegExp(name));
    }
    await expect(deposit('YJ-BAD-FK', { method: 'on_account', carried: true, ar_account_id: 999999 })).rejects.toThrow(/tag_deposits_ar_account_id_fkey/);
    await expect(sql`UPDATE visit_group_buys SET leave_cents = 8801 WHERE id = ${gb1}`).rejects.toThrow(/visit_group_buys_leave_cents_chk/);
    await expect(sql`UPDATE visit_group_buys SET leave_cents = 0 WHERE id = ${gb1}`).rejects.toThrow(/visit_group_buys_leave_cents_chk/);

    // 迁移原文再跑一遍：不报错、结构一样
    await sql.unsafe(await fileOf('../src/server/migrations', UP));
    for (const s of splitSimpleStatements(await fileOf('../src/server/migrations', VALIDATE))) await sql.unsafe(s);
    expect(await shape()).toEqual(up);
    expect(await migrate(sql)).toEqual([]);

    // 没有新数据：回滚退回原样，再升级照样能跑；升级前的预付照旧能退
    for (const f of [...LATER].reverse()) await rollback(f);
    await rollback(VALIDATE);
    await rollback(UP);
    expect(await shape()).toEqual(old);
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version IN ${sql([UP, VALIDATE, ...LATER])}`).toHaveLength(0);
    await refund('YJ-U-2');
    expect(await migrate(sql)).toEqual([UP, VALIDATE, ...LATER]);
    expect(await shape()).toEqual(up);

    // 新列写了就不能改（退的那一次也不行）；不动它们照旧能退
    await deposit('YJ-HKD', hkd);
    for (const set of ['fx_change = 300', 'fx_tendered = 20000', 'round_off = 1', 'fx_currency = NULL, fx_tendered = NULL, fx_rate_ppm = NULL, fx_worth = NULL, fx_change = NULL']) {
      await expect(
        sql.unsafe(
          `UPDATE tag_deposits SET status = 'refunded', refund_kind = 'manual', refund_business_date = '2026-12-24', refunded_at = now(), refunded_by = ${by}, ${set} WHERE deposit_no = 'YJ-HKD'`,
        ),
        set,
      ).rejects.toThrow(/不能修改/);
    }
    await expect(sql`UPDATE ar_charges SET status = 'voided', voided_by = ${by}, voided_at = now(), note = '改一句' WHERE id = ${ar!.id}`).rejects.toThrow(/别的不能改/);

    // 回滚中止：港元、挂账（转记）、团购券离场抵扣、应收说明各拦一次，列都还在
    for (const f of [...LATER].reverse()) await rollback(f);
    await rollback(VALIDATE);
    const stays = async (why: RegExp) => {
      await expect(rollback(UP)).rejects.toThrow(why);
      expect((await shape()).cols).toEqual(up.cols);
      expect((await shape()).fns).toEqual(up.fns);
    };
    const drop = async (table: string, trigger: string, where: string) => {
      await sql.unsafe(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}; DELETE FROM ${table} WHERE ${where}; ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
    };
    await stays(/收港元的预付/);
    await refund('YJ-HKD');
    await stays(/收港元的预付/); // 退掉的也拦：交过班的数照着它算
    await drop('tag_deposits', 'tag_deposits_guard', "deposit_no = 'YJ-HKD'");
    await deposit('YJ-AR', { method: 'on_account', carried: true, ar_account_id: acc!.id });
    await stays(/用会员卡、挂账付的预付/);
    await drop('tag_deposits', 'tag_deposits_guard', "deposit_no = 'YJ-AR'");
    // 离场时抵了多少：登记着时写一次，之后不能改、不能清；带着它照旧能撤
    await expect(sql`UPDATE visit_group_buys SET leave_cents = 5000, status = 'removed', removed_by = ${by}, removed_at = now(), remove_reason = '一起改' WHERE id = ${gb1}`).rejects.toThrow(
      /只在离场那一刻记一次/,
    );
    await sql`UPDATE visit_group_buys SET leave_cents = 5000 WHERE id = ${gb1}`;
    await expect(sql`UPDATE visit_group_buys SET leave_cents = 6000 WHERE id = ${gb1}`).rejects.toThrow(/只在离场那一刻记一次/);
    await expect(sql`UPDATE visit_group_buys SET leave_cents = NULL WHERE id = ${gb1}`).rejects.toThrow(/只在离场那一刻记一次/);
    await sql`UPDATE visit_group_buys SET status = 'removed', removed_by = ${by}, removed_at = now(), remove_reason = '客人不用了' WHERE id = ${gb1}`;
    await stays(/用掉的团购券/);
    await drop('visit_group_buys', 'visit_group_buys_guard', `id = ${gb1}`);
    await sql`UPDATE ar_charges SET status = 'voided', voided_by = ${by}, voided_at = now() WHERE id = ${ar!.id}`;
    await rollback(UP);
    expect(await shape()).toEqual(old);
  });
});
