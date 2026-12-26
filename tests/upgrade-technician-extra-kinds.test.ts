// 迁移 996–997（技师板块第 4 批：多工种与总排位，docs/TECH_1216.md，JF1）升级：
//   · 旧技师的兼做工种都是空数组，约束 VALIDATE 过；
//   · 排位不迁数据：升级前后每位技师的 queue_key 一样，按新算法（总队里会这个工种的人依次数）算出的各工种排位与升级前按工种分开数的一样，
//     几个工种交错的总排位就是各自的回队时刻（queue_key）先后，同一刻按技师编号；
//   · 兼做含主工种、空串、超过 8 个都被库里的约束拦住。

import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/server/auth/password';
import { migrate } from '../src/server/migrate';
import { rankQueue } from '../src/shared/technicians';
import { migrationsFrom, PASSWORD, schemaBefore, upgradeSql } from './helpers';

const sql = upgradeSql();

interface Row {
  id: number;
  kind: string;
  queueKey: string;
}
/** 升级前的算法：按主工种分开数（clockroom.ts 8.1.38 的 queuePositions） */
function oldPositions(rows: Row[]) {
  const seen = new Map<string, number>();
  const out = new Map<number, number>();
  for (const r of rows) {
    const n = (seen.get(r.kind) ?? 0) + 1;
    seen.set(r.kind, n);
    out.set(r.id, n);
  }
  return out;
}
const ordered = <T extends Row>(rows: T[]): T[] => [...rows].sort((a, b) => Date.parse(a.queueKey) - Date.parse(b.queueKey) || a.id - b.id);

describe('迁移 996–997 · 技师兼做工种', () => {
  it('旧库升级：兼做都空、约束生效；排位不变，各工种排位与升级前一样', async () => {
    await schemaBefore(sql, '996_technician_extra_kinds.sql');
    const hash = await hashPassword(PASSWORD);
    const [owner] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('owner', '店主', 'owner', ${hash}) RETURNING id`;
    const kinds = ['足浴', '按摩', '足浴', '', '按摩', '足浴'];
    const ids: number[] = [];
    for (const [i, kind] of kinds.entries()) {
      const [t] = await sql<{ id: number }[]>`
        INSERT INTO technicians (tech_no, name, gender, grade, created_by, kind) VALUES (${`U${i + 1}`}, ${`升级技师${i + 1}`}, 'female', 'professional', ${owner!.id}, ${kind}) RETURNING id`;
      ids.push(Number(t!.id));
    }
    // 交错的回队时刻；两位同一刻（按技师编号排）
    const keys = ['2026-12-16T02:00:05Z', '2026-12-16T02:00:01Z', '2026-12-16T02:00:03Z', '2026-12-16T02:00:02Z', '2026-12-16T02:00:03Z', '2026-12-16T02:00:00Z'];
    for (const [i, id] of ids.entries()) {
      await sql`INSERT INTO technician_status (technician_id, business_date, state, queue_key) VALUES (${id}, '2026-12-16', 'on', ${keys[i]!})`;
    }
    const before = ordered(await sql<Row[]>`SELECT t.id::int AS id, t.kind, s.queue_key::text AS queue_key FROM technicians t JOIN technician_status s ON s.technician_id = t.id`);
    const oldPos = oldPositions(before);

    expect(await migrate(sql)).toEqual(migrationsFrom('996_technician_extra_kinds.sql'));

    const after = ordered(
      await sql<(Row & { extraKinds: string[] })[]>`
        SELECT t.id::int AS id, t.kind, t.extra_kinds, s.queue_key::text AS queue_key FROM technicians t JOIN technician_status s ON s.technician_id = t.id`,
    );
    expect(after.map((r) => r.extraKinds)).toEqual(after.map(() => []));
    expect(after.map((r) => [r.id, r.queueKey])).toEqual(before.map((r) => [r.id, r.queueKey]));
    const ranks = rankQueue(
      after.map((r) => r.id),
      (id) => [after.find((r) => r.id === id)!.kind],
    );
    for (const r of after) {
      expect(ranks.get(r.id)!.byKind[r.kind], `技师 ${r.id}`).toBe(oldPos.get(r.id));
    }
    // 总排位 = 回队时刻先后（同一刻按技师编号）：06(00) 02(01) 04(02) 03(03) 05(03) 01(05)
    expect(after.map((r) => ids.indexOf(r.id) + 1)).toEqual([6, 2, 4, 3, 5, 1]);

    const [c] = await sql<{ convalidated: boolean }[]>`SELECT convalidated FROM pg_constraint WHERE conname = 'technicians_extra_kinds_check'`;
    expect(c!.convalidated).toBe(true);
    await expect(sql`UPDATE technicians SET extra_kinds = '{足浴}' WHERE id = ${ids[0]!}`).rejects.toThrow(/technicians_extra_kinds_check/);
    await expect(sql`UPDATE technicians SET extra_kinds = '{""}' WHERE id = ${ids[0]!}`).rejects.toThrow(/technicians_extra_kinds_check/);
    await expect(sql`UPDATE technicians SET extra_kinds = '{a,b,c,d,e,f,g,h,i}' WHERE id = ${ids[0]!}`).rejects.toThrow(/technicians_extra_kinds_check/);
    await sql`UPDATE technicians SET extra_kinds = '{按摩,SPA}' WHERE id = ${ids[0]!}`;
  });
});
