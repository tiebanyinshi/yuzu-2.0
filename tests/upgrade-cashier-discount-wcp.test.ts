// 迁移 1169、1170（收银台优惠权限重构，docs/CASHIER_DISCOUNT_WCP.md）：
//   · coupon_templates、benefits 新增 stackable boolean NOT NULL DEFAULT false（老数据默认不同享）；
//   · bill_line_discounts_tier_check 与 visit_ticket_adjustments_tier_check 增量 OR 追加 WCP 四层级键
//     （staff / dept_lead / gmo / president），保留历史键（cashier / duty / lead / owner / auto）兼容存量行；
//   · 回滚脚本（先 1170、再 1169）可无错回滚并再次升级校验通过。
// 全部是合成数据。

import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaWhere, upgradeSql } from './helpers';

const FILES = ['1169_cashier_discount_wcp.sql', '1170_cashier_discount_wcp_validate.sql'];
const ROLLBACK = new URL('../docs/rollback/', import.meta.url);
const sql = upgradeSql();

const constraintOf = async (table: string, name: string) =>
  (
    await sql<{ expression: string; validated: boolean }[]>`
      SELECT pg_get_expr(conbin, conrelid) AS expression, convalidated AS validated FROM pg_constraint
      WHERE conrelid = ${table}::regclass AND conname = ${name}`
  )[0]!;

describe('迁移 1169、1170 · 收银台 WCP 四层级与券/会员折扣同享开关', () => {
  // 拦的缺陷：重建 tier CHECK 丢失历史键、老券/老权益 stackable 默认值不是 false、回滚后无法再次升级
  it('旧库升级：存量券模板与权益默认 stackable=false，新旧 tier 键都写得进且约束校验通过；回滚后可再升级回来', async () => {
    await schemaWhere(sql, (f) => !FILES.includes(f));
    const [staff] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_wcp1169', '店主', 'owner', 'x') RETURNING id`;
    // 升级前已有的券模板与会员权益
    const [tpl] = await sql<{ id: number }[]>`
      INSERT INTO coupon_templates (name, kind, face_value, threshold, scope, validity, valid_days, created_by)
      VALUES ('升级前老券', 'cash', 1000, 0, 'all', 'days', 30, ${staff!.id}) RETURNING id`;
    const [ben] = await sql<{ id: number }[]>`
      INSERT INTO benefits (code, name, category, start_grade, start_tier, quantity, discount_target)
      VALUES ('UPG-1169', '升级前折扣权益', 'discount', 1, 0, 90, 'bill') RETURNING id`;
    expect((await constraintOf('bill_line_discounts', 'bill_line_discounts_tier_check')).expression).not.toContain('dept_lead');
    expect((await constraintOf('visit_ticket_adjustments', 'visit_ticket_adjustments_tier_check')).expression).not.toContain('dept_lead');

    expect(await migrate(sql)).toEqual(FILES);
    // 存量行自动补齐 stackable = false
    const [tplAfter] = await sql<{ stackable: boolean }[]>`SELECT stackable FROM coupon_templates WHERE id = ${tpl!.id}`;
    const [benAfter] = await sql<{ stackable: boolean }[]>`SELECT stackable FROM benefits WHERE id = ${ben!.id}`;
    expect(tplAfter!.stackable).toBe(false);
    expect(benAfter!.stackable).toBe(false);

    // 两条 CHECK 约束保留历史键且包含新四层级，均已 VALIDATE
    const ldCheck = await constraintOf('bill_line_discounts', 'bill_line_discounts_tier_check');
    const tkCheck = await constraintOf('visit_ticket_adjustments', 'visit_ticket_adjustments_tier_check');
    expect(ldCheck.validated).toBe(true);
    expect(ldCheck.expression).toContain('dept_lead');
    expect(ldCheck.expression).toContain('duty');
    expect(tkCheck.validated).toBe(true);
    expect(tkCheck.expression).toContain('dept_lead');
    expect(tkCheck.expression).toContain('duty');

    // 回滚（先 1170、再 1169）
    for (const m of ['1170_cashier_discount_wcp_validate', '1169_cashier_discount_wcp']) {
      await sql.unsafe(await readFile(new URL(`${m}.down.sql`, ROLLBACK), 'utf8'));
    }
    expect(await sql`SELECT version FROM schema_migrations WHERE version IN ${sql(FILES)}`).toEqual([]);
    expect(await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'coupon_templates' AND column_name = 'stackable'`).toEqual([]);
    expect(await sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'benefits' AND column_name = 'stackable'`).toEqual([]);

    // 再升级回来：校验照常通过
    expect(await migrate(sql)).toEqual(FILES);
    expect((await constraintOf('bill_line_discounts', 'bill_line_discounts_tier_check')).validated).toBe(true);
    expect((await constraintOf('visit_ticket_adjustments', 'visit_ticket_adjustments_tier_check')).validated).toBe(true);
  });
});
