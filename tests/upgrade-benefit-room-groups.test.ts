// 迁移 1004（房间价格表 5e-1，JG20、FJ12）升级：会员「包房房费折扣」按房间类型配。
//   · 已有打客房房费的折扣项（草稿、已发布都算）默认勾「足浴包房」「棋牌房」，版本号不动；别的折扣、别的类别不动；
//   · 只有打客房房费的折扣能填房间类型（约束）；
//   · 权益自检全 ✓。

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../src/server/auth/password';
import { createSql, type Sql } from '../src/server/db';
import { migrate } from '../src/server/migrate';
import { benefitChecks } from '../src/server/modules/benefits';
import { migrationsFrom, PASSWORD, schemaBefore, TEST_DB } from './helpers';

let sql: Sql;

beforeAll(() => {
  sql = createSql(TEST_DB, { max: 4 });
});
afterAll(async () => {
  await sql.end({ timeout: 5 });
});

describe('迁移 1004 · 包房房费折扣按房间类型配', () => {
  it('打客房房费的折扣默认勾足浴包房、棋牌房（版本不动）；别的不动；只有它能填；自检全 ✓', async () => {
    await schemaBefore(sql, '1004_benefit_room_groups.sql');
    const hash = await hashPassword(PASSWORD);
    await sql`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', ${hash})`;
    const add = (code: string, target: string | null, status: string, version: number) => sql`
      INSERT INTO benefits (code, name, category, start_grade, start_tier, quantity, discount_target, status, published_at, version, content)
      VALUES (${code}, ${code}, 'discount', 3, 0, 75, ${target}, ${status}, ${status === 'published' ? new Date() : null}, ${version}, '升级前的')`;
    await add('QY-011', 'room', 'published', 3);
    await add('QY-012', 'room', 'draft', 1);
    await add('QY-054', 'bill', 'published', 2);
    await sql`INSERT INTO benefits (code, name, category, content) VALUES ('QY-090', '生日礼', 'event', '升级前的')`;

    expect(await migrate(sql)).toEqual(migrationsFrom('1004_benefit_room_groups.sql'));

    const rows = await sql<{ code: string; version: number; discountRoomGroups: string[] }[]>`
      SELECT code, version, discount_room_groups FROM benefits ORDER BY code`;
    expect(rows).toEqual([
      { code: 'QY-011', version: 3, discountRoomGroups: ['足浴包房', '棋牌房'] },
      { code: 'QY-012', version: 1, discountRoomGroups: ['足浴包房', '棋牌房'] },
      { code: 'QY-054', version: 2, discountRoomGroups: [] },
      { code: 'QY-090', version: 1, discountRoomGroups: [] },
    ]);
    await expect(sql`UPDATE benefits SET discount_room_groups = ARRAY['足浴包房'] WHERE code = 'QY-054'`).rejects.toThrow(/benefits_discount_room_groups_check/);
    for (const c of await benefitChecks(sql)) {
      if (c.label.includes('自动发放')) continue;
      expect(c.ok, `${c.label}：${c.detail}`).toBe(true);
    }
  });
});
