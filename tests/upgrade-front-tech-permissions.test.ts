// 迁移 1188（店主 2026-12-30：前厅部技师权限收紧）升级、回滚、再升级测试：
//   · 旧库补跑 1188：前厅部负责人移除 technician.dispatch / announce / board / voidLate / phone（保留 booking.technician）；
//     前厅部员工移除 technician.dispatch / announce / board 并新增 booking.technician；
//     已存在的权限不重复加、原本就不存在的权限不虚记在 removed 里；店主改过的其他权限以及其他岗位完全不动；
//   · 回滚 1188：仅撤回 1188 当次实际增删的权限，不误伤 1188 之前原本就有的权限或 1188 之后店主手工调整的权限；
//   · 再升级与第二次回滚幂等。

import { describe, expect, it } from 'vitest';
import { migrate } from '../src/server/migrate';
import { lastPositionLogId, positionLogsSince, runRollback, schemaWhere, upgradeSql } from './helpers';

const FILE = '1188_front_tech_permissions.sql';
const NOTE = '前厅部技师权限收紧：仅保留并向员工开放技师预约，移除钟房播报大屏及超时退技师与看电话（店主 2026-12-30，迁移 1188）';
const sql = upgradeSql();

const rollback = () => runRollback(sql, '1188_front_tech_permissions');
const permsOf = async (pos: string) => (await sql<{ permission: string }[]>`SELECT permission FROM position_suggestions WHERE position_key = ${pos} ORDER BY permission`).map((r) => r.permission);

describe('迁移 1188 · 前厅部技师权限收紧', () => {
  it('补跑 1188：精准增删建议权限并记录实际差异，保留店主手工调整与其他岗位；回滚、再升级、二次回滚幂等', async () => {
    await schemaWhere(sql, (f) => f !== FILE);

    // 模拟升级前店主手工改权：去掉 front.lead 的 technician.phone，给 front.staff 额外保留 ledger.readHistory
    await sql`DELETE FROM position_suggestions WHERE position_key = 'front.lead' AND permission = 'technician.phone'`;
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('front.staff', 'ledger.readHistory') ON CONFLICT DO NOTHING`;
    const wellnessBefore = await permsOf('wellness.lead');
    const entBefore = await permsOf('ent.staff');
    const log0 = await lastPositionLogId(sql);

    expect(await migrate(sql)).toEqual([FILE]);

    const leadAfter = await permsOf('front.lead');
    expect(leadAfter).toContain('booking.technician');
    expect(leadAfter).toContain('frontdesk.operate');
    for (const p of ['technician.dispatch', 'technician.announce', 'technician.board', 'technician.voidLate', 'technician.phone']) {
      expect(leadAfter, `front.lead ${p}`).not.toContain(p);
    }

    const staffAfter = await permsOf('front.staff');
    expect(staffAfter).toContain('booking.technician');
    expect(staffAfter).toContain('frontdesk.operate');
    expect(staffAfter).toContain('ledger.readHistory');
    for (const p of ['technician.dispatch', 'technician.announce', 'technician.board']) {
      expect(staffAfter, `front.staff ${p}`).not.toContain(p);
    }

    // 其他岗位完全不受影响
    expect(await permsOf('wellness.lead')).toEqual(wellnessBefore);
    expect(await permsOf('ent.staff')).toEqual(entBefore);

    // 日志只记实际增删项：front.lead 升级前已无 technician.phone，不虚记进 removed
    expect(await positionLogsSince(sql, log0)).toEqual([
      {
        key: 'front.lead',
        added: [],
        removed: ['technician.announce', 'technician.board', 'technician.dispatch', 'technician.voidLate'],
        note: NOTE,
      },
      {
        key: 'front.staff',
        added: ['booking.technician'],
        removed: ['technician.announce', 'technician.board', 'technician.dispatch'],
        note: NOTE,
      },
    ]);

    // 1188 之后店主再做手工调整：给 dining.staff 加 booking.technician，去掉 front.staff 的 guide.view
    await sql`INSERT INTO position_suggestions (position_key, permission) VALUES ('dining.staff', 'booking.technician') ON CONFLICT DO NOTHING`;
    await sql`DELETE FROM position_suggestions WHERE position_key = 'front.staff' AND permission = 'guide.view'`;

    const log1 = await lastPositionLogId(sql);
    await rollback();

    // 回滚只撤销 1188 的实际增删：front.lead 原先就没有的 technician.phone 不恢复；dining.staff 与 guide.view 手工改动保留
    expect(await sql`SELECT 1 FROM schema_migrations WHERE version = ${FILE}`).toHaveLength(0);
    const leadRb = await permsOf('front.lead');
    expect(leadRb).toEqual(expect.arrayContaining(['booking.technician', 'technician.dispatch', 'technician.announce', 'technician.board', 'technician.voidLate']));
    expect(leadRb).not.toContain('technician.phone');

    const staffRb = await permsOf('front.staff');
    expect(staffRb).toEqual(expect.arrayContaining(['technician.dispatch', 'technician.announce', 'technician.board', 'ledger.readHistory']));
    expect(staffRb).not.toContain('booking.technician');
    expect(staffRb).not.toContain('guide.view');
    expect(await permsOf('dining.staff')).toContain('booking.technician');

    expect(await positionLogsSince(sql, log1)).toEqual([
      {
        key: 'front.lead',
        added: ['technician.announce', 'technician.board', 'technician.dispatch', 'technician.voidLate'],
        removed: [],
        note: '回滚迁移 1188',
      },
      {
        key: 'front.staff',
        added: ['technician.announce', 'technician.board', 'technician.dispatch'],
        removed: ['booking.technician'],
        note: '回滚迁移 1188',
      },
    ]);

    // 再升级：按同样规则准确生效
    const log2 = await lastPositionLogId(sql);
    expect(await migrate(sql)).toEqual([FILE]);
    expect(await permsOf('front.staff')).toContain('booking.technician');
    expect(await permsOf('front.staff')).not.toContain('technician.dispatch');
    expect(await permsOf('front.lead')).not.toContain('technician.voidLate');
    expect((await positionLogsSince(sql, log2)).map((l) => [l.key, l.added, l.removed])).toEqual([
      ['front.lead', [], ['technician.announce', 'technician.board', 'technician.dispatch', 'technician.voidLate']],
      ['front.staff', ['booking.technician'], ['technician.announce', 'technician.board', 'technician.dispatch']],
    ]);

    // 第二次回滚：结果与第一次回滚一致
    await rollback();
    expect(await permsOf('front.lead')).toEqual(leadRb);
    expect(await permsOf('front.staff')).toEqual(staffRb);
  });
});
