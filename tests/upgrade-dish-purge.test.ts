// 迁移 763（店主 2026-12-16 LS17：「已删除的菜」在系统层面全部清掉，只这一次）升级：
//   · 升级时已经删除了的菜记上「已清理」、每道一条审计；在卖的、下架没删的、不是菜的不动；
//   · 清理了的不能恢复、不能再上架（数据库的 CHECK）；以后删的菜照旧能删、能恢复。
// 拦的是：升级以后「已删除的菜」里还列着这批旧菜，或误清了没删的菜，或清掉的菜又被恢复回来。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { schemaBefore, upgradeSql } from './helpers';

const FILE = '763_dish_purge.sql';
const sql = upgradeSql();

describe('迁移 763 · 一次清掉「已删除的菜」', () => {
  it('删除了的菜记已清理、写审计；别的不动；清了的不能恢复、上架；以后删的照旧能恢复', async () => {
    await schemaBefore(sql, FILE);
    const [boss] = await sql<{ id: number }[]>`INSERT INTO staff (username, display_name, role, password_hash) VALUES ('u_boss', '店总', 'store_manager', 'x') RETURNING id`;
    const [station] = await sql<{ id: number }[]>`INSERT INTO kitchen_stations (name) VALUES ('合成热菜') RETURNING id`;
    const item = async (name: string, opts: { on?: boolean; deleted?: boolean; dish?: boolean } = {}) => {
      const deleted = opts.deleted ?? false;
      const [r] = await sql<{ id: number }[]>`
        INSERT INTO service_items (name, category, price, active, station_id, dish_deleted_at, dish_deleted_by)
        VALUES (${name}, '餐饮', 2800, ${opts.on ?? false}, ${opts.dish === false ? null : station!.id}, ${deleted ? new Date() : null}, ${deleted ? boss!.id : null})
        RETURNING id`;
      return Number(r!.id);
    };
    const gone1 = await item('试录的旧菜', { deleted: true });
    const gone2 = await item('陈皮雪梨露（8115单品）', { deleted: true });
    const selling = await item('在卖的白粥', { on: true });
    const off = await item('下架没删的菜');
    const notDish = await item('删掉的消费项目', { deleted: true, dish: false });

    await migrate(sql);

    const purged = async () => (await sql<{ id: number }[]>`SELECT id FROM service_items WHERE dish_purged_at IS NOT NULL ORDER BY id`).map((r) => Number(r.id));
    expect(await purged()).toEqual([gone1, gone2]);
    const [rest] = await sql<{ selling: boolean; off: boolean; notDish: boolean }[]>`
      SELECT (SELECT active FROM service_items WHERE id = ${selling}) AS selling,
             (SELECT active FROM service_items WHERE id = ${off}) AS off,
             (SELECT dish_deleted_at IS NOT NULL FROM service_items WHERE id = ${notDish}) AS not_dish`;
    expect(rest).toEqual({ selling: true, off: false, notDish: true });
    const audits = await sql<{ targetId: string; detail: { name: string } }[]>`SELECT target_id, detail FROM audit_logs WHERE action = 'dishes_purged' ORDER BY id`;
    expect(audits.map((a) => [a.targetId, a.detail.name])).toEqual([
      [String(gone1), '试录的旧菜'],
      [String(gone2), '陈皮雪梨露（8115单品）'],
    ]);

    // 清了的：恢复、上架都被拦
    await expect(sql`UPDATE service_items SET dish_deleted_at = NULL, dish_deleted_by = NULL WHERE id = ${gone1}`).rejects.toMatchObject({
      code: '23514',
      constraint_name: 'service_items_dish_purged_off',
    });
    await expect(sql`UPDATE service_items SET active = true WHERE id = ${gone2}`).rejects.toMatchObject({ code: '23514' });

    // 以后删的菜照旧能删、能恢复（不会被记成已清理）
    await sql`UPDATE service_items SET dish_deleted_at = now(), dish_deleted_by = ${boss!.id} WHERE id = ${off}`;
    await sql`UPDATE service_items SET dish_deleted_at = NULL, dish_deleted_by = NULL WHERE id = ${off}`;
    expect(await purged()).toEqual([gone1, gone2]);

    // 再跑一次迁移不重复清、不重复记
    await migrate(sql);
    expect((await sql`SELECT 1 FROM audit_logs WHERE action = 'dishes_purged'`).length).toBe(2);
  });
});
