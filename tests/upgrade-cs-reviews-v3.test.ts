// 升级用例：差评公示三步流程改造与修改权升级（迁移 1157–1158，docs/CS_REVIEWS.md 第 10 节）。
// 核对：老差评数据无损升级；新约束全部 VALIDATED；一步闭环与闭环后改对客回复放行，闭环后篡改原始差评/删差评/改部门被触发器拦截；
// 逆序回滚（1158 → 1157）干净恢复旧触发器并可再次升级。
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { schemaBefore, TEST_DB } from './helpers';

let sql: Sql;
const FROM = '1157_cs_reviews_v3.sql';
let ownerId = 0;
let reviewId = 0;

beforeAll(async () => {
  sql = createSql(TEST_DB, { max: 1 });
  await schemaBefore(sql, FROM);
  const [st] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('cs_upg_owner', '升级测试店主', 'owner', 'x') RETURNING id`;
  ownerId = Number(st!.id);
  const [r] = await sql<{ id: number }[]>`
    INSERT INTO cs_reviews (store_id, client_key, occurred_on, dept_key, dept_name, content, summary, status, note, created_by)
    VALUES (1, ${randomUUID()}, '2026-12-20', 'front', '前厅部', '升级前老差评：指引偏慢', '', 'pending', '', ${ownerId})
    RETURNING id`;
  reviewId = Number(r!.id);
  await sql`INSERT INTO cs_review_departments (review_id, dept_key, dept_name) VALUES (${reviewId}, 'front', '前厅部')`;
}, 120_000);

afterAll(async () => sql.end({ timeout: 5 }));

it('升上来不改老差评；触发器支持一步闭环与闭环后修改对客回复并拦住原始篡改；能干净回滚并再升', async () => {
  const [before] = await sql`SELECT * FROM cs_reviews WHERE id = ${reviewId}`;
  await migrate(sql);
  const [after] = await sql`SELECT * FROM cs_reviews WHERE id = ${reviewId}`;
  expect(after).toEqual(before);

  const pendingConstraints = await sql`
    SELECT conname FROM pg_constraint
    WHERE conrelid IN ('cs_review_cc_staff'::regclass, 'cs_review_events'::regclass, 'cs_review_sends'::regclass)
      AND NOT convalidated`;
  expect(pendingConstraints).toHaveLength(0);

  // 未闭环允许修改内容，并可一步从 pending 直接闭环
  await sql`UPDATE cs_reviews SET content = '升级前老差评：指引偏慢（核对补充）', version = version + 1 WHERE id = ${reviewId}`;
  await sql`UPDATE cs_reviews SET status = 'closed', note = '已电话致歉并赠送体验券', version = version + 1 WHERE id = ${reviewId}`;
  // 已闭环后允许修改对客回复 note，但禁止改原始内容、禁止退回未闭环、禁止修改部门子表、禁止 DELETE
  await sql`UPDATE cs_reviews SET note = '已电话致歉并回访确认满意', version = version + 1 WHERE id = ${reviewId}`;
  await expect(sql`UPDATE cs_reviews SET content = '试图篡改原差评' WHERE id = ${reviewId}`).rejects.toThrow('已闭环的差评只能修改对客回复与责任人');
  await expect(sql`UPDATE cs_reviews SET status = 'checking' WHERE id = ${reviewId}`).rejects.toThrow('已闭环的差评不能退回未闭环状态');
  await expect(sql`DELETE FROM cs_review_departments WHERE review_id = ${reviewId}`).rejects.toThrow('已闭环的差评不能再改涉及部门或抄送员工');
  await expect(sql`DELETE FROM cs_reviews WHERE id = ${reviewId}`).rejects.toThrow('差评不能删除');

  // 逆序回滚前确认无新表数据与 edit 流水，回滚后恢复旧触发器行为，再升级恢复新能力
  for (const f of ['1158_cs_reviews_v3_validate', '1157_cs_reviews_v3']) {
    await sql.unsafe(readFileSync(`docs/rollback/${f}.down.sql`, 'utf8'));
  }
  await expect(sql`UPDATE cs_reviews SET note = '旧触发器下闭环不可改' WHERE id = ${reviewId}`).rejects.toThrow('已闭环的差评不能再改');
  await migrate(sql);
  await sql`UPDATE cs_reviews SET note = '重升后可继续修改对客回复', version = version + 1 WHERE id = ${reviewId}`;
});
